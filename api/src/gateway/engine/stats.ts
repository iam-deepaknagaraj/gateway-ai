import { and, eq, gte, isNotNull, sql } from "drizzle-orm";
import { db } from "../../db/client.js";
import { usageLogs } from "../../db/schema.js";
import { STATS_WINDOW_DAYS } from "./scoring.js";

/**
 * What the last 7 days of real requests say about each model on each key. Recent results count more (weight 0.5 ^ (age in days / 2)).
 *   successes / failures  decayed counts. A failure is a rate limit (429), a timeout (408/504) or a server error (5xx).
 *   keyFailures           401, 402 and 403 count against the key only, never against the model.
 *   timeouts              a timeout is a failure for reliability and also feeds speed (as time spent with no tokens, capped at 120 s).
 */
export type KeyStats = {
  accountId: number;
  model: string;
  successes: number;
  failures: number;
  keyFailures: number;
  samples: number; // raw number of requests, undecayed
  tokPerSec: number | null;
  ttfbMs: number | null;
};

export const TIMEOUT_CAP_MS = 120_000;
export const statsKey = (accountId: number, model: string) => `${accountId}:${model.toLowerCase()}`;

export type StatsOptions = { task?: string; feedback?: boolean; tail?: boolean };
/** A kind of task needs this many requests on a model before its own record is used instead of the overall one. */
export const TASK_MIN_SAMPLES = 5;

export async function loadStats(o: StatsOptions = {}): Promise<Map<string, KeyStats>> {
  const all = await statsOf(o);
  if (!o.task) return all;
  for (const [key, s] of await statsOf(o, o.task)) if (s.samples >= TASK_MIN_SAMPLES) all.set(key, s);
  return all;
}

async function statsOf(o: StatsOptions, task?: string): Promise<Map<string, KeyStats>> {
  // with feedback on, an answer that was rated down or had to be redone counts against the model, and a thumbs up counts twice
  const bad = o.feedback ? sql`(${usageLogs.status} = 200 and (${usageLogs.rating} = -1 or ${usageLogs.redone}))` : sql`false`;
  const liked = o.feedback ? sql`(${usageLogs.status} = 200 and ${usageLogs.rating} = 1)` : sql`false`;
  const w = sql`power(0.5, extract(epoch from (now() - ${usageLogs.ts})) / 86400.0 / 2.0)`;
  const failing = sql`(${usageLogs.status} = 429 or ${usageLogs.status} = 408 or ${usageLogs.status} >= 500)`;
  const out = new Map<string, KeyStats>();
  const rows = await db
    .select({
      accountId: usageLogs.accountId,
      model: usageLogs.upstreamModel,
      successes: sql<number>`(coalesce(sum(${w}) filter (where ${usageLogs.status} = 200 and not coalesce(${bad}, false)), 0) + coalesce(sum(${w}) filter (where ${liked}), 0))::float8`,
      failures: sql<number>`coalesce(sum(${w}) filter (where ${failing} or ${bad}), 0)::float8`,
      keyFailures: sql<number>`coalesce(sum(${w}) filter (where ${usageLogs.status} in (401, 402, 403)), 0)::float8`,
      samples: sql<number>`count(*) filter (where ${usageLogs.status} = 200 or ${failing})::int`,
      // speed: answered requests and timeouts (a timeout has no tokens, its time is capped)
      tokens: sql<number>`coalesce(sum(coalesce(${usageLogs.tokensOut}, 0)) filter (where ${usageLogs.status} = 200 or ${usageLogs.status} = 504), 0)::float8`,
      seconds: sql<number>`coalesce(sum(least(${usageLogs.latencyMs}, ${TIMEOUT_CAP_MS})) filter (where ${usageLogs.status} = 200 or ${usageLogs.status} = 504), 0)::float8 / 1000.0`,
      // usually the average wait; with `tail`, halfway between the typical and the worst-case (p95) wait
      ttfb: o.tail
        ? sql<number | null>`((percentile_cont(0.5) within group (order by ${usageLogs.ttftMs}) filter (where ${usageLogs.status} = 200)) + (percentile_cont(0.95) within group (order by ${usageLogs.ttftMs}) filter (where ${usageLogs.status} = 200))) / 2`
        : sql<number | null>`avg(${usageLogs.ttftMs}) filter (where ${usageLogs.status} = 200)::float8`,
    })
    .from(usageLogs)
    .where(and(isNotNull(usageLogs.accountId), isNotNull(usageLogs.upstreamModel), gte(usageLogs.ts, sql`now() - make_interval(days => ${STATS_WINDOW_DAYS})`), task ? eq(usageLogs.taskType, task) : undefined))
    .groupBy(usageLogs.accountId, usageLogs.upstreamModel);
  for (const r of rows) {
    if (r.accountId == null || !r.model) continue;
    out.set(statsKey(r.accountId, r.model), {
      accountId: r.accountId,
      model: r.model,
      successes: r.successes,
      failures: r.failures,
      keyFailures: r.keyFailures,
      samples: r.samples,
      tokPerSec: r.seconds > 0 && r.tokens > 0 ? r.tokens / r.seconds : r.seconds > 0 ? 0 : null,
      ttfbMs: r.ttfb,
    });
  }
  return out;
}

/** One model across all its keys: counts add up (key-only failures are left out), speed is averaged by samples. */
export function aggregateModel(rows: KeyStats[]): { successes: number; failures: number; samples: number; tokPerSec: number | null; ttfbMs: number | null } {
  let successes = 0;
  let failures = 0;
  let samples = 0;
  let tps = 0;
  let tpsN = 0;
  let ttfb = 0;
  let ttfbN = 0;
  for (const r of rows) {
    successes += r.successes;
    failures += r.failures;
    samples += r.samples;
    if (r.tokPerSec != null) (tps += r.tokPerSec * r.samples, (tpsN += r.samples));
    if (r.ttfbMs != null) (ttfb += r.ttfbMs * r.samples, (ttfbN += r.samples));
  }
  return { successes, failures, samples, tokPerSec: tpsN ? tps / tpsN : null, ttfbMs: ttfbN ? ttfb / ttfbN : null };
}
