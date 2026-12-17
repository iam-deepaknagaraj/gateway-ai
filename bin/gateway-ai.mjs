#!/usr/bin/env node
/**
 * The `gateway-ai` command of the npm package:  npm install -g gateway-ai, then gateway-ai
 * Data lives in ~/.gateway-ai (or GATEWAY_HOME), so updating or removing the package leaves it alone.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { printBanner, printReady } from "./banner.mjs";

const HELP = `Gateway: your API keys, subscriptions and free tiers behind one OpenAI-compatible endpoint.

Usage
  gateway-ai                 start the server and open it in your browser
  gateway-ai stop            stop a running server
  gateway-ai reset           delete all saved data and start again from scratch (asks first)

Options
  -p, --port <number>        port to listen on (default 3000)
      --no-open              don't open the browser
  -y, --yes                  with reset: don't ask for confirmation
  -v, --version              print the version
  -h, --help                 show this help

Data is kept in ~/.gateway-ai (change with GATEWAY_HOME). Settings can go in ~/.gateway-ai/.env
https://gateway-ai.pages.dev`;

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

if (Number(process.versions.node.split(".")[0]) < 22) fail(`Gateway needs Node 22 or newer; this is ${process.version}. Get it from https://nodejs.org`);

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: { port: { type: "string", short: "p" }, "no-open": { type: "boolean" }, yes: { type: "boolean", short: "y" }, version: { type: "boolean", short: "v" }, help: { type: "boolean", short: "h" } },
  });
} catch (e) {
  fail(`${e.message}\n\n${HELP}`);
}
const { values, positionals } = args;
const command = positionals[0] ?? "start";

if (values.help) {
  console.log(HELP);
  process.exit(0);
}
const version = () => JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
if (values.version) {
  console.log(version());
  process.exit(0);
}
if (!["start", "stop", "reset"].includes(command)) fail(`Unknown command: ${command}\n\n${HELP}`);

const home = resolve(process.env.GATEWAY_HOME ?? join(homedir(), ".gateway-ai"));
mkdirSync(join(home, "data"), { recursive: true });
process.chdir(home); // the server keeps everything under ./data and reads ./.env

const pidFile = join(home, "data", "server.pid");
const runningPid = () => {
  try {
    const pid = Number(readFileSync(pidFile, "utf8"));
    process.kill(pid, 0); // throws when there is no such process
    return pid;
  } catch {
    return null;
  }
};

if (command === "stop") {
  if (!runningPid()) {
    console.log("Gateway is not running.");
    process.exit(0);
  }
  // asking through a file lets the server close its database first, on every system
  writeFileSync(join(home, "data", "stop"), "");
  for (let i = 0; i < 20 && runningPid(); i++) await new Promise((r) => setTimeout(r, 500));
  if (runningPid()) fail("Gateway did not stop. Close the terminal it is running in.");
  console.log("Gateway stopped.");
  process.exit(0);
}

if (command === "reset") {
  if (runningPid()) fail("Gateway is running. Stop it first:  gateway-ai stop");
  const dataDir = join(home, "data");
  const size = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((sum, f) => sum + (f.isDirectory() ? size(join(dir, f.name)) : statSync(join(dir, f.name)).size), 0);
  const mb = existsSync(dataDir) ? (size(dataDir) / 1048576).toFixed(1) : "0.0";
  console.log(`This permanently deletes everything Gateway has saved on this computer (${mb} MB):
  ${dataDir}

  providers, accounts and their keys, routes, gateway keys, users and sign-ins,
  request logs, backups and the encryption key.

Your settings file (${join(home, ".env")}) is kept. This cannot be undone.
`);
  if (!values.yes) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    // Ctrl+C or a closed input counts as "no"
    const answer = await new Promise((done) => {
      rl.once("close", () => done(""));
      rl.question('Are you sure? Type "yes" to delete everything: ').then(done);
    });
    rl.close();
    if (answer.trim().toLowerCase() !== "yes") {
      console.log("Cancelled. Nothing was deleted.");
      process.exit(0);
    }
  }
  rmSync(dataDir, { recursive: true, force: true });
  console.log("Done. All data is deleted. The next  gateway-ai  starts fresh and asks you to create an admin account.");
  process.exit(0);
}

let envFile = null;
try {
  process.loadEnvFile(); // here as well as in the server, so PORT from .env is known below
  envFile = join(home, ".env");
} catch {
  /* no .env file */
}
if (values.port) process.env.PORT = values.port;
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`Not a port number: ${process.env.PORT}`);
const url = `http://localhost:${port}`;

// Whatever answers on the port, as an object: Gateway's own health report, or {} for another program
// (a web app answers with HTML, which is not JSON). null means nothing answered.
const health = () =>
  fetch(`${url}/health`, { signal: AbortSignal.timeout(1500) })
    .then((r) => r.json().catch(() => ({})))
    .catch(() => null);

// True when something already listens on the port, whatever address it uses and even if it does not speak HTTP.
const answers = (p) =>
  new Promise((done) => {
    const socket = connect({ port: p, host: "localhost", timeout: 800 });
    socket.once("connect", () => socket.destroy(done(true)));
    socket.once("timeout", () => socket.destroy(done(false)));
    socket.once("error", () => done(false));
  });
const canBind = (p) =>
  new Promise((done) => {
    const probe = createServer();
    probe.once("error", () => done(false));
    probe.once("listening", () => probe.close(() => done(true)));
    probe.listen(p, process.env.HOST ?? "127.0.0.1");
  });
const taken = async (p) => (await answers(p)) || !(await canBind(p));
const nextFree = async (p) => {
  for (let q = p + 1; q < Math.min(p + 50, 65536); q++) if (!(await taken(q))) return q;
  return p + 1;
};
const open = () => {
  if (values["no-open"]) return;
  const [cmd, cmdArgs] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : [process.platform === "darwin" ? "open" : "xdg-open", [url]];
  spawn(cmd, cmdArgs, { detached: true, stdio: "ignore" })
    .on("error", () => {})
    .unref();
};

// A second server on the same data would damage the database.
const other = await health();
if (runningPid()) {
  if (other?.name !== "ai-routes") fail(`Gateway is already running on this data folder (process ${runningPid()}). Stop it first: gateway-ai stop`);
  console.log(`Gateway is already running at ${url}`);
  open();
  process.exit(0);
}
if (other || (await taken(port))) {
  const free = await nextFree(port);
  fail(`Port ${port} is already used by another program on this computer.\nStart Gateway on a free port instead:  gateway-ai --port ${free}`);
}

writeFileSync(pidFile, String(process.pid));
process.on("exit", () => rmSync(pidFile, { force: true }));

const began = Date.now();
printBanner({ version: version(), envFile, home, host: process.env.HOST ?? "127.0.0.1" });
process.env.GATEWAY_CLI = "1"; // the server leaves the addresses to us
await import("../api/dist/index.js");
for (let i = 0; i < 180; i++) {
  if ((await health())?.ok) {
    printReady({ url, seconds: (Date.now() - began) / 1000 });
    open();
    break;
  }
  await new Promise((r) => setTimeout(r, 500));
}
