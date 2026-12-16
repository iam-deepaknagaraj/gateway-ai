// Project rule: form controls must come from shadcn/ui (src/components/ui), never raw HTML elements.
// Usage: npm run lint
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"

const RAW = "input|select|textarea|form|button|label|option|optgroup|datalist|fieldset|legend"
const re = new RegExp(`<(${RAW})(?=[\\s/>])`, "g")
const root = "src"
const allowed = join("src", "components", "ui") + sep

function* walk(dir) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) yield* walk(p)
    else if (/\.(tsx|jsx)$/.test(p)) yield p
  }
}

let bad = 0
for (const file of walk(root)) {
  if (file.startsWith(allowed)) continue
  readFileSync(file, "utf8").split("\n").forEach((line, i) => {
    for (const m of line.matchAll(re)) {
      bad++
      console.error(`${relative(".", file)}:${i + 1}: raw <${m[1]}> is not allowed; use the shadcn/ui component`)
    }
  })
}
if (bad) {
  console.error(`\n${bad} raw form element(s) found.`)
  process.exit(1)
}
console.log("OK: no raw HTML form elements outside src/components/ui")
