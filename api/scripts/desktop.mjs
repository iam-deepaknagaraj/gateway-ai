#!/usr/bin/env node
/**
 * Opens ai-routes like a desktop app: starts the server if nothing is answering, then opens the dashboard in its own window.
 *
 *   node desktop.mjs              start and open
 *   node desktop.mjs --shortcut   (Windows) put an "ai-routes" shortcut on your Desktop that does the same
 *
 * Needs the built files: npm run build in api/ and in ui/.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, openSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const api = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const url = `http://localhost:${process.env.PORT ?? 3000}`;
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

if (process.argv.includes("--shortcut")) {
  if (process.platform !== "win32") fail("The shortcut is for Windows. Elsewhere, open the dashboard in Chrome or Edge and choose Install.");
  const q = (s) => `'${s.replaceAll("'", "''")}'`;
  const script = `$l = Join-Path ([Environment]::GetFolderPath('Desktop')) 'ai-routes.lnk'; $s = (New-Object -ComObject WScript.Shell).CreateShortcut($l); $s.TargetPath = ${q(process.execPath)}; $s.Arguments = ${q(`"${fileURLToPath(import.meta.url)}"`)}; $s.WorkingDirectory = ${q(api)}; $s.WindowStyle = 7; $s.Save(); $l`;
  console.log(`Created ${execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8" }).trim()}`);
  process.exit(0);
}

const up = () => fetch(`${url}/health`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);

// Only start a server when none answers: two of them on the same data folder would damage the database.
if (!(await up())) {
  if (!existsSync(join(api, "dist", "index.js"))) fail("Build first: npm run build in api/ and in ui/.");
  const log = openSync(join(api, "data", "server.log"), "a");
  spawn(process.execPath, ["dist/index.js"], { cwd: api, detached: true, stdio: ["ignore", log, log], windowsHide: true }).unref();
  for (let i = 0; i < 60 && !(await up()); i++) await new Promise((r) => setTimeout(r, 1000));
  if (!(await up())) fail(`The server did not start. See ${join(api, "data", "server.log")}`);
}

// Edge and Chrome can show a page as an app window; anything else opens in the default browser.
const browsers = process.platform === "win32" ? [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].flatMap((dir) => (dir ? [join(dir, "Microsoft", "Edge", "Application", "msedge.exe"), join(dir, "Google", "Chrome", "Application", "chrome.exe")] : [])) : [];
const browser = browsers.find((p) => existsSync(p));
if (browser) spawn(browser, [`--app=${url}`], { detached: true, stdio: "ignore" }).unref();
else if (process.platform === "win32") spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
else spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
