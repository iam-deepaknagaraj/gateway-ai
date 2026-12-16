/** How each model has done lately, from the request log: how often it answered, and how long that took. */
import { and, gte, inArray, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { usageLogs } from "../db/schema.js";

export type Record_ = { total: number; ok: number; avgMs: number | null };

/** A timeout (504) counts towards the average time too: waiting for nothing is the slowest answer there is.
 * Keyed by "accountId:model". Old trouble drops out after a few hours, so a model gets another chance. */
export async function modelRecords(accountIds?: number[], hours = 6) {
  const out = new Map<string, Record_>();
  if (accountIds && !accountIds.length) return out;
  // a 400 or 413 is usually about the request (malformed, too long), and 499 is the caller leaving: not the model's record
  const counted = sql`${usageLogs.status} not in (400, 413, 499)`;
  const rows = await db
    .select({
      accountId: usageLogs.accountId,
      model: usageLogs.upstreamModel,
      total: sql<number>`count(*)::int`,
      ok: sql<number>`count(*) filter (where ${usageLogs.status} < 300)::int`,
      avgMs: sql<number | null>`avg(${usageLogs.latencyMs}) filter (where ${usageLogs.status} < 300 or ${usageLogs.status} = 504)::float`,
    })
    .from(usageLogs)
    .where(and(gte(usageLogs.ts, sql.raw(`now() - interval '${Math.trunc(hours)} hours'`)), counted, accountIds ? inArray(usageLogs.accountId, accountIds) : undefined))
    .groupBy(usageLogs.accountId, usageLogs.upstreamModel);
  for (const r of rows) if (r.accountId != null && r.model) out.set(`${r.accountId}:${r.model}`, { total: r.total, ok: r.ok, avgMs: r.avgMs });
  return out;
}
