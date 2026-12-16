#!/usr/bin/env node
/**
 * Prepare the next release (used by .github/workflows/release.yml):
 *
 *   node scripts/release.mjs [version] [--notes <file>]
 *
 * Without a version: the one in api/package.json if npm doesn't have it yet, otherwise the next patch number.
 * It sets that number everywhere, writes the changelog section from the commit messages, and prints the version.
 */
import { execFileSync, execSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sh = (command) => execSync(command, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const args = process.argv.slice(2);
const notesAt = args.indexOf("--notes");
const notesFile = notesAt < 0 ? null : args.splice(notesAt, 2)[1];

const parts = (v) => v.split(".").map(Number);
const newer = (a, b) => parts(a).reduce((done, n, i) => done || n - parts(b)[i], 0) > 0;

function nextVersion() {
  const current = JSON.parse(readFileSync(join(root, "api/package.json"), "utf8")).version;
  const published = [JSON.parse(sh("npm view gateway-ai versions --json --prefer-online"))].flat().filter((v) => /^\d+\.\d+\.\d+$/.test(v));
  if (!published.includes(current)) return current;
  let [major, minor, patch] = parts(published.reduce((top, v) => (newer(v, top) ? v : top), current));
  return `${major}.${minor}.${patch + 1}`;
}

/** What was committed since the last release, one line each. */
function changes() {
  let range = "-n 10";
  try {
    range = `${sh("git describe --tags --abbrev=0 --match v*")}..HEAD`;
  } catch {
    /* no release yet */
  }
  const lines = sh(`git log --no-merges --format=%s ${range}`)
    .split("\n")
    .filter((s) => s && !/^Release \d/.test(s));
  return lines.length ? lines.map((s) => `- ${s}`).join("\n") : "- Maintenance release.";
}

const version = args[0] ?? nextVersion();
const list = changes();
execFileSync(process.execPath, [join(root, "scripts/version.mjs"), version], { stdio: ["ignore", "ignore", "inherit"] });

// fill in the section version.mjs started; one already written by hand is left as it is
const file = join(root, "CHANGELOG.md");
const log = readFileSync(file, "utf8");
const at = log.indexOf(`## ${version} (`); // plain text search: the version may come from the command line
const section = log.slice(at).replace(/^([^\n]*\n\r?\n)- (\r?\n)/, (_, start, end) => `${start}${list}${end}`);
if (at >= 0) writeFileSync(file, log.slice(0, at) + section);

if (notesFile)
  writeFileSync(
    notesFile,
    `${list}\n\n### Install or update\n\n\`\`\`bash\nnpm install -g gateway-ai@${version}\ngateway-ai\n\`\`\`\n\nContainer: \`ghcr.io/iam-deepaknagaraj/gateway-ai:${version}\`\n`,
  );
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
console.log(version);
