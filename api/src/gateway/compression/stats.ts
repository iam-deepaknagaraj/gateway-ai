import type { EngineReport } from "./pipeline.js";

/** Counts, timings and estimated savings only. A request body is never kept. Reset when the server restarts. */
type Row = { runs: number; savedTokens: number; discarded: number; ms: number };
const rows = new Map<string, Row>();
let requests = 0;
let since = Date.now();

export function recordRun(reports: EngineReport[]) {
  requests++;
  for (const r of reports) {
    const row = rows.get(r.engine) ?? { runs: 0, savedTokens: 0, discarded: 0, ms: 0 };
    row.runs++;
    row.savedTokens += r.savedTokens;
    row.ms += r.ms;
    if (r.discarded) row.discarded++;
    rows.set(r.engine, row);
  }
}
export function compressionStats() {
  const engines = Object.fromEntries([...rows].map(([k, v]) => [k, { ...v, avgMs: v.runs ? Math.round((v.ms / v.runs) * 100) / 100 : 0 }]));
  return { since: new Date(since).toISOString(), requests, savedTokens: [...rows.values()].reduce((n, r) => n + r.savedTokens, 0), engines };
}
export function resetCompressionStats() {
  rows.clear();
  requests = 0;
  since = Date.now();
}
