// Redesign safety net: a page address that exists today must keep working. Routes may be added, never removed.
// Usage: node scripts/check-routes.mjs           (checks src/router.tsx against scripts/routes.snapshot.txt)
//        node scripts/check-routes.mjs --update  (adds new routes to the snapshot; it never drops one)
import { readFileSync, writeFileSync } from "node:fs"

const source = readFileSync("src/router.tsx", "utf8")
const snapshotFile = "scripts/routes.snapshot.txt"
const current = [...source.matchAll(/\b(?:page|moved)\(\s*"([^"]+)"/g)].map((m) => m[1])
const saved = readFileSync(snapshotFile, "utf8").split(/\r?\n/).filter(Boolean)

const removed = saved.filter((p) => !current.includes(p))
const added = current.filter((p) => !saved.includes(p))

if (removed.length) {
  console.error(`Routes removed from src/router.tsx (keep them, or redirect them with moved()):\n  ${removed.join("\n  ")}`)
  process.exit(1)
}
if (added.length && process.argv.includes("--update")) {
  writeFileSync(snapshotFile, [...saved, ...added].sort().join("\n") + "\n")
  console.log(`Snapshot updated with: ${added.join(", ")}`)
} else if (added.length) {
  console.log(`New routes (run with --update to add them to the snapshot): ${added.join(", ")}`)
}
console.log(`OK: ${saved.length} routes kept`)
