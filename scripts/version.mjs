/**
 * The one version number of Gateway.
 *
 *   node scripts/version.mjs          check that every place says the same version
 *   node scripts/version.mjs 1.1.0    set it everywhere and start its section in CHANGELOG.md
 *
 * api/package.json is the source. The server reads it from there, and the interface is built with
 * the number in ui/package.json, the landing page (../gateway-landing) with the one in its own package.json.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(root, file), "utf8");
const write = (file, text) => writeFileSync(join(root, file), text);
const BADGE = /(badge\/version-)([0-9]+\.[0-9]+\.[0-9]+)(-)/;
// the landing page is its own project next to this folder: setting a version by hand includes it when it is there,
// but releases made on GitHub can't reach it, so checking does not look at it
const DIRS = ["api", "ui", ...(process.argv[2] && existsSync(join(root, "../gateway-landing/package.json")) ? ["../gateway-landing"] : [])];
const PACKAGES = DIRS.flatMap((dir) => [`${dir}/package.json`, `${dir}/package-lock.json`]);

const next = process.argv[2];
if (next) {
  if (!/^\d+\.\d+\.\d+$/.test(next)) {
    console.error(`"${next}" is not a version like 1.2.3`);
    process.exit(1);
  }
  for (const file of PACKAGES) {
    const json = JSON.parse(read(file));
    json.version = next;
    if (json.packages?.[""]) json.packages[""].version = next;
    write(file, `${JSON.stringify(json, null, 2)}\n`);
  }
  write("README.md", read("README.md").replace(BADGE, `$1${next}$3`));
  const log = read("CHANGELOG.md");
  if (!log.includes(`## ${next} `)) write("CHANGELOG.md", log.replace("\n## ", `\n## ${next} (${new Date().toISOString().slice(0, 10)})\n\n- \n\n## `));
}

const found = [
  ...PACKAGES.map((file) => [file, JSON.parse(read(file)).version]),
  ["README.md badge", read("README.md").match(BADGE)?.[2]],
  ["CHANGELOG.md newest entry", read("CHANGELOG.md").match(/^## (\d+\.\d+\.\d+)/m)?.[1]],
];
const version = found[0][1];
const wrong = found.filter(([, v]) => v !== version);
if (wrong.length) {
  console.error(`The version is ${version} (api/package.json), but:`);
  for (const [where, v] of wrong) console.error(`  ${where}: ${v ?? "missing"}`);
  process.exit(1);
}
console.log(next ? `Version set to ${version}. Describe the changes in CHANGELOG.md, then rebuild.` : `Version ${version} everywhere.`);
