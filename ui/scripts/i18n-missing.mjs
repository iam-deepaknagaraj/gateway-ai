// Lists interface text that has no translation yet:  npm run i18n:missing   (add --all to print every text)
import { transformSync } from "@babel/core";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const plugin = createRequire(import.meta.url)("../i18n-plugin.cjs");
const found = new Set();
const walk = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : /\.tsx?$/.test(f) ? [join(dir, f)] : []));
for (const file of walk(join(root, "src"))) {
  transformSync(readFileSync(file, "utf8"), { filename: file, babelrc: false, configFile: false, parserOpts: { plugins: ["jsx", "typescript"] }, plugins: [[plugin, { found: (k) => found.add(k) }]] });
}
const have = readFileSync(join(root, "src/i18n/strings.ts"), "utf8");
const missing = [...found].filter((k) => !have.includes(`${JSON.stringify(k)}: [`));
if (process.argv.includes("--all")) console.log([...found].join("\n"));
else console.log(missing.join("\n"));
console.error(`${found.size - missing.length} of ${found.size} texts are translated`);
