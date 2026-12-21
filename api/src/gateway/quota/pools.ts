import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "../../db/client.js";
import { rateLimitUsage } from "../../db/schema.js";
import { utcMidnight } from "./ledger.js";
import { accountLeaseTotals } from "./leases.js";

/**
 * Provider-wide pools: some providers enforce one allowance across the whole account, whatever model is used. The pool is
 * counted by adding up the per-model windows of one key. No cap is built in unless the provider's own page states it
 * (rule R4); every cap can be set, changed or disabled (0) from the environment:
 *   PROVIDER_DAILY_REQUEST_CAP_<PLATFORM>   requests since UTC midnight
 *   PROVIDER_DAILY_TOKEN_CAP_<PLATFORM>     tokens since UTC midnight
 *   PROVIDER_MINUTE_REQUEST_CAP_<PLATFORM>  requests in the last 60 seconds
 *   CLOUDFLARE_DAILY_NEURON_CAP             Workers AI neurons since UTC midnight
 */
export type PoolKind = "dailyRequests" | "dailyTokens" | "minuteRequests" | "dailyNeurons";
export type PoolCap = { kind: PoolKind; cap: number; source: string };

/** Read from the providers' own pages on 2026-12-18. */
export const OPENROUTER_FREE_DAILY = 50; // :free models, fewer than $10 of credits bought
export const OPENROUTER_CREDITS_DAILY = 1000; // :free models, $10 or more bought
export const CLOUDFLARE_PUBLISHED_NEURONS = 10_000; // free allocation per account per day
export const CLOUDFLARE_NEURON_MARGIN_CAP = 9_000; // we stop at 90% so a rough estimate cannot overshoot the real limit

const envName = (platform: string) => platform.toUpperCase().replace(/[^A-Z0-9]/g, "_");
/** undefined = not set, 0 = turned off, N = cap. A value that is not a non-negative number counts as not set. */
function envNumber(name: string, env: NodeJS.ProcessEnv): number | undefined {
  const v = env[name];
  if (v == null || v.trim() === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
}

/** Caps that apply to a provider (by its preset id). `openrouterCredits` says whether $10+ of credits were bought. */
export function poolCapsFor(platform: string | null | undefined, opts: { openrouterCredits?: boolean; env?: NodeJS.ProcessEnv } = {}): PoolCap[] {
  if (!platform) return [];
  const env = opts.env ?? process.env;
  const n = envName(platform);
  const out: PoolCap[] = [];
  const add = (kind: PoolKind, builtIn: number | null, envKey: string, source: string) => {
    const e = envNumber(envKey, env);
    const cap = e !== undefined ? e : builtIn;
    if (cap && cap > 0) out.push({ kind, cap, source: e !== undefined ? `set by ${envKey}` : source });
  };
  add("dailyRequests", platform === "openrouter" ? (opts.openrouterCredits ? OPENROUTER_CREDITS_DAILY : OPENROUTER_FREE_DAILY) : null, `PROVIDER_DAILY_REQUEST_CAP_${n}`, "https://openrouter.ai/docs/api-reference/limits");
  add("dailyTokens", null, `PROVIDER_DAILY_TOKEN_CAP_${n}`, "");
  add("minuteRequests", null, `PROVIDER_MINUTE_REQUEST_CAP_${n}`, "");
  if (platform === "cloudflare") add("dailyNeurons", CLOUDFLARE_NEURON_MARGIN_CAP, "CLOUDFLARE_DAILY_NEURON_CAP", "https://developers.cloudflare.com/workers-ai/platform/pricing/");
  return out;
}

export type PoolVerdict = { ok: true } | { ok: false; kind: PoolKind; used: number; cap: number };

/** What one key of a provider has used from each pool right now. */
export async function poolUsage(providerId: number, accountId: number, now = Date.now()): Promise<Record<PoolKind, number>> {
  const dayStart = new Date(utcMidnight(now)).toISOString();
  const minStart = new Date(now - 60_000).toISOString();
  const [r] = await db
    .select({
      dailyRequests: sql<number>`count(*) filter (where ${rateLimitUsage.kind} = 'request' and ${rateLimitUsage.createdAt} >= ${dayStart}::timestamp)::int`,
      minuteRequests: sql<number>`count(*) filter (where ${rateLimitUsage.kind} = 'request' and ${rateLimitUsage.createdAt} >= ${minStart}::timestamp)::int`,
      dailyTokens: sql<number>`coalesce(sum(${rateLimitUsage.tokens}) filter (where ${rateLimitUsage.kind} = 'tokens' and ${rateLimitUsage.createdAt} >= ${dayStart}::timestamp), 0)::float8`,
      dailyNeurons: sql<number>`coalesce(sum(${rateLimitUsage.tokens}) filter (where ${rateLimitUsage.kind} = 'neurons' and ${rateLimitUsage.createdAt} >= ${dayStart}::timestamp), 0)::float8`,
    })
    .from(rateLimitUsage)
    .where(and(eq(rateLimitUsage.providerId, providerId), eq(rateLimitUsage.accountId, accountId), gte(rateLimitUsage.createdAt, sql`${dayStart}::timestamp`)));
  const base = r ?? { dailyRequests: 0, minuteRequests: 0, dailyTokens: 0, dailyNeurons: 0 };
  const fly = accountLeaseTotals(providerId, accountId); // requests in flight belong to this minute and today
  return { dailyRequests: base.dailyRequests + fly.requests, minuteRequests: base.minuteRequests + fly.requests, dailyTokens: base.dailyTokens + fly.tokens, dailyNeurons: base.dailyNeurons };
}

/** Is there room in every pool that applies to this provider? `estTokens` is what the request is expected to add to a token pool. */
export async function canUsePool(providerId: number, accountId: number, caps: PoolCap[], estTokens = 0, now = Date.now()): Promise<PoolVerdict> {
  if (!caps.length) return { ok: true };
  const used = await poolUsage(providerId, accountId, now);
  for (const c of caps) {
    const over = c.kind === "dailyTokens" ? used[c.kind] + estTokens > c.cap : used[c.kind] >= c.cap; // requests and neurons: stop once the cap is reached
    if (over) return { ok: false, kind: c.kind, used: used[c.kind], cap: c.cap };
  }
  return { ok: true };
}

/** Record neurons spent (Cloudflare). Whoever calls this supplies the figure; no per-model price is guessed here. */
export async function recordNeurons(providerId: number, model: string, accountId: number, neurons: number, now = Date.now()): Promise<void> {
  if (!(neurons > 0)) return;
  await db.insert(rateLimitUsage).values({ providerId, model, accountId, kind: "neurons", tokens: Math.round(neurons), createdAt: new Date(now) }).catch(() => undefined);
}
