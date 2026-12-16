#!/usr/bin/env node
/**
 * Build the npm package into release/:  node scripts/pack.mjs
 * Then try it (npm install -g ./release/gateway-ai-<version>.tgz) or publish it (npm publish ./release).
 * The package's dependencies are read from api/package.json, so there is one list to maintain.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "release");
const REPO = "iam-deepaknagaraj/gateway-ai";

function run(folder, command) {
  console.log(`\n${folder}: ${command}`);
  const done = spawnSync(command, { cwd: join(root, folder), stdio: "inherit", shell: true });
  if (done.status !== 0) process.exit(done.status ?? 1);
}

for (const folder of ["ui", "api"]) {
  if (!existsSync(join(root, folder, "node_modules"))) run(folder, "npm ci");
  run(folder, "npm run build");
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out);
for (const path of ["bin", "api/dist", "api/drizzle", "ui/dist", "LICENSE"]) cpSync(join(root, path), join(out, path), { recursive: true });

const api = JSON.parse(readFileSync(join(root, "api/package.json"), "utf8"));
writeFileSync(
  join(out, "package.json"),
  JSON.stringify(
    {
      name: "gateway-ai",
      version: api.version,
      description: "Your API keys, subscriptions and free tiers behind one OpenAI-compatible endpoint, with automatic fallback and a web interface.",
      keywords: ["ai", "llm", "gateway", "router", "openai", "anthropic", "gemini", "ollama", "proxy", "fallback", "free-tier", "claude-code"],
      homepage: "https://gateway-ai.pages.dev/",
      repository: { type: "git", url: `git+https://github.com/${REPO}.git` },
      bugs: { url: `https://github.com/${REPO}/issues` },
      license: "MIT",
      author: "Deepak Nagaraj",
      type: "module",
      bin: { "gateway-ai": "bin/gateway-ai.mjs" },
      files: ["bin", "api", "ui"],
      engines: { node: ">=22" },
      dependencies: api.dependencies,
      publishConfig: { access: "public" },
    },
    null,
    2,
  ) + "\n",
);

// npm shows the README away from the repository: point its files and pictures back at GitHub
const readme = readFileSync(join(root, "README.md"), "utf8")
  .replace(/(src|srcset)="(?!https?:)([^"]+)"/g, `$1="https://raw.githubusercontent.com/${REPO}/main/$2"`)
  .replace(/href="(?!https?:|#|mailto:)([^"]+)"/g, `href="https://github.com/${REPO}/blob/main/$1"`)
  .replace(/!\[([^\]]*)\]\((?!https?:)([^)]+)\)/g, `![$1](https://raw.githubusercontent.com/${REPO}/main/$2)`)
  .replace(/\]\((?!https?:|#|mailto:)([^)]+)\)/g, `](https://github.com/${REPO}/blob/main/$1)`);
writeFileSync(join(out, "README.md"), readme);

run("release", "npm pack --loglevel=warn");
console.log(`\nPackage ready: release/gateway-ai-${api.version}.tgz`);
