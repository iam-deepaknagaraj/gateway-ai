#!/usr/bin/env node
/**
 * One command to run ai-routes:  node start.mjs      (Windows: or double-click start.cmd)
 *
 * Installs what is missing, builds what changed, starts the server and opens it in your browser.
 * Press Ctrl+C to stop. Add --no-open to leave the browser alone.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const windows = process.platform === "win32";
const url = `http://localhost:${process.env.PORT ?? 3000}`;
const open = () => {
  if (process.argv.includes("--no-open")) return;
  const [cmd, args] = windows ? ["cmd", ["/c", "start", "", url]] : [process.platform === "darwin" ? "open" : "xdg-open", [url]];
  spawn(cmd, args, { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
};
const up = () => fetch(`${url}/health`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);

if (Number(process.versions.node.split(".")[0]) < 22) {
  console.error(`ai-routes needs Node 22 or newer; this is ${process.version}. Get it from https://nodejs.org`);
  process.exit(1);
}

// A second server on the same data folder would damage the database, so a running one is only opened.
if (await up()) {
  console.log(`ai-routes is already running at ${url}`);
  open();
  process.exit(0);
}

/** When anything under these files or folders was last changed. */
function newest(path) {
  if (!existsSync(path)) return 0;
  const info = statSync(path);
  return info.isDirectory() ? Math.max(0, ...readdirSync(path).map((name) => newest(join(path, name)))) : info.mtimeMs;
}

function npm(folder, args) {
  console.log(`\n${folder}: npm ${args.join(" ")}`);
  const done = spawnSync(`npm ${args.join(" ")}`, { cwd: join(root, folder), stdio: "inherit", shell: true });
  if (done.status !== 0) process.exit(done.status ?? 1);
}

// the ui first: the server serves its built files
for (const [folder, output, inputs] of [
  ["ui", "dist/index.html", ["src", "public", "index.html", "package.json", "vite.config.ts"]],
  ["api", "dist/index.js", ["src", "package.json"]],
]) {
  const here = (path) => join(root, folder, path);
  if (!existsSync(here("node_modules"))) npm(folder, ["ci"]);
  if (newest(here(output)) < Math.max(...inputs.map((i) => newest(here(i))))) npm(folder, ["run", "build"]);
}

const server = spawn(process.execPath, ["dist/index.js"], { cwd: join(root, "api"), stdio: "inherit" });
server.on("exit", (code) => process.exit(code ?? 0));
// Ctrl+C reaches the server too, and it closes the database itself: wait for it. (Killing it on Windows would not let it.)
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(signal, () => void (windows || server.kill(signal)));

for (let i = 0; i < 90; i++) {
  if (await up()) {
    console.log(`\nai-routes is ready: ${url}   (Ctrl+C to stop)`);
    open();
    break;
  }
  await new Promise((r) => setTimeout(r, 1000));
}
