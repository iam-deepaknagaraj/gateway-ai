import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { db } from "../../db/client.js";
import { rateLimitCooldowns } from "../../db/schema.js";
import { nextDailyReset, type DayStyle } from "./ledger.js";
import { targetKey, type Target } from "./leases.js";

/**
 * Cooldowns: when a model on a key fails, it rests. Each rest has a source, because the source decides what may end it early:
 *   heuristic     our own guess (a short transient, the ladder, a failed key check): the probe may end it early
 *   authoritative the provider said so (Retry-After, a daily quota reset): leave it
 *   credit        out of credit (402): checking the key proves nothing about a top-up
 *   tier          the model is not on this plan (403): the key is fine, the model stays gated
 */
export type CooldownSource = "heuristic" | "authoritative" | "credit" | "tier";
export type CooldownReason = "transient" | "daily" | "server" | "auth" | "credit" | "tier" | "suspended" | "empty";

/** The model name under which a rest on a whole key (bad key, no credit, suspended account) is stored. */
export const WHOLE_KEY = "*";
export const LADDER_MS = [2 * 60_000, 10 * 60_000, 60 * 60_000, 24 * 3600_000] as const;
export const TRANSIENT_MS = 90_000;
export const AUTH_MS = 5 * 60_000;
export const UNKNOWN_LIMIT_MAX_MS = 10 * 60_000;
export const LOCAL_MS = 5_000;
export const DAY_MS = 24 * 3600_000;

export type CooldownInput = {
  reason: CooldownReason;
  now?: number;
  retryAfterMs?: number | null;
  /** Earlier ladder steps taken for this model on this key in the last 24 hours. */
  hits?: number;
  /** For "transient": the daily counters still have room, so this is only a burst. */
  countersHealthy?: boolean;
  /** Neither a daily request nor a daily token limit is known for this model. */
  unknownDailyLimit?: boolean;
  /** Rate-limit answers (429) seen for this model on this key in the last hour, this one included. */
  recent429s?: number;
  /** The endpoint is on this machine or the local network. */
  local?: boolean;
  dayStyle?: DayStyle;
};
export type CooldownDecision = { durationMs: number; source: CooldownSource; ladderStep: boolean };

const ladder = (hits: number) => LADDER_MS[Math.min(Math.max(hits, 0), LADDER_MS.length - 1)]!;

/** A provider's own wait wins when it is longer than ours (and is then a fact); everything shorter is our guess. */
function withRetryAfter(ours: number, retryAfterMs: number | null | undefined, source: CooldownSource, ladderStep: boolean): CooldownDecision {
  if (retryAfterMs != null && retryAfterMs > ours) return { durationMs: Math.min(retryAfterMs, DAY_MS), source: "authoritative", ladderStep };
  return { durationMs: ours, source, ladderStep };
}

/** Pure: how long to rest, why, and whether it counts as a step up the ladder. */
export function cooldownDecision(i: CooldownInput): CooldownDecision {
  const now = i.now ?? Date.now();
  const hits = i.hits ?? 0;
  if (i.local) return { durationMs: LOCAL_MS, source: "heuristic", ladderStep: false }; // a machine on this network is back in seconds
  switch (i.reason) {
    case "credit":
      return { durationMs: DAY_MS, source: "credit", ladderStep: false };
    case "tier":
      return { durationMs: DAY_MS, source: "tier", ladderStep: false };
    case "suspended":
      return { durationMs: DAY_MS, source: "authoritative", ladderStep: false };
    case "auth":
      return { durationMs: AUTH_MS, source: "heuristic", ladderStep: false };
    case "daily": {
      // the provider said today's allowance is gone: until it resets, or its own (longer) wait
      const untilReset = Math.max(0, nextDailyReset(now, i.dayStyle ?? "utc") - now);
      const wait = i.dayStyle === "pacific" ? Math.max(untilReset, i.retryAfterMs ?? 0) : (i.retryAfterMs ?? untilReset);
      return { durationMs: Math.min(Math.max(wait, 1000), DAY_MS), source: "authoritative", ladderStep: true };
    }
    case "transient": {
      if (i.countersHealthy) return withRetryAfter(TRANSIENT_MS, i.retryAfterMs, "heuristic", false); // a burst, not an exhausted day
      if (i.unknownDailyLimit) {
        // no daily limit known: two 429s within the hour look like a spent day, but never rest more than 10 minutes on a guess
        const guess = (i.recent429s ?? 0) >= 2 ? Math.min(ladder(hits), UNKNOWN_LIMIT_MAX_MS) : TRANSIENT_MS;
        return withRetryAfter(guess, i.retryAfterMs, "heuristic", (i.recent429s ?? 0) >= 2);
      }
      return withRetryAfter(ladder(hits), i.retryAfterMs, "heuristic", true);
    }
    case "server":
    case "empty":
      return withRetryAfter(hits > 0 ? ladder(hits - 1) : TRANSIENT_MS, i.retryAfterMs, "heuristic", true);
  }
}

/* ───────── the ladder's memory (rolling 24 hours, per model and key) ───────── */

const hitLog = new Map<string, number[]>();
/** Ladder steps already taken in the last 24 hours. */
export function ladderHits(t: Target, now = Date.now()): number {
  const k = targetKey(t);
  const list = (hitLog.get(k) ?? []).filter((x) => now - x < DAY_MS);
  hitLog.set(k, list);
  return list.length;
}
export const recordLadderStep = (t: Target, now = Date.now()) => void hitLog.set(targetKey(t), [...(hitLog.get(targetKey(t)) ?? []).filter((x) => now - x < DAY_MS), now]);
/** A success wipes the model's record on that key. */
export const clearLadder = (t: Target) => void hitLog.delete(targetKey(t));
export const resetCooldownMemory = () => (hitLog.clear(), memCool.clear());

/* ───────── storing cooldowns ───────── */

type Mem = { expiresAt: number; setAt: number; source: CooldownSource };
const memCool = new Map<string, Mem>();

/** Rest a model on a key. Never shortens a rest that is already longer. */
export async function setCooldown(t: Target, durationMs: number, source: CooldownSource, now = Date.now()): Promise<void> {
  const expiresAt = now + Math.max(0, durationMs);
  const prev = memCool.get(targetKey(t));
  if (!prev || prev.expiresAt < expiresAt) memCool.set(targetKey(t), { expiresAt, setAt: now, source });
  try {
    await db
      .insert(rateLimitCooldowns)
      .values({ providerId: t.providerId, model: t.model, accountId: t.accountId, expiresAt: new Date(expiresAt), setAt: new Date(now), source })
      .onConflictDoUpdate({
        target: [rateLimitCooldowns.providerId, rateLimitCooldowns.model, rateLimitCooldowns.accountId],
        set: { expiresAt: new Date(expiresAt), setAt: new Date(now), source },
        setWhere: sql`${rateLimitCooldowns.expiresAt} < ${new Date(expiresAt).toISOString()}::timestamp`,
      });
  } catch {
    /* kept in memory */
  }
}

/** Decide and store in one step: reads the ladder, applies the decision, and records a ladder step when it was one. */
export async function applyFailureCooldown(t: Target, input: Omit<CooldownInput, "hits">): Promise<CooldownDecision> {
  const now = input.now ?? Date.now();
  const d = cooldownDecision({ ...input, hits: ladderHits(t, now), now });
  if (d.ladderStep) recordLadderStep(t, now);
  await setCooldown(t, d.durationMs, d.source, now);
  return d;
}

/** When is this model on this key free again? null when it is not resting. */
export async function cooldownExpiry(t: Target, now = Date.now()): Promise<{ expiresAt: number; source: CooldownSource } | null> {
  let best: { expiresAt: number; source: CooldownSource } | null = null;
  try {
    // a rest on the key as a whole is stored under the model "*" and applies to every model on it
    const [r] = await db
      .select()
      .from(rateLimitCooldowns)
      .where(and(eq(rateLimitCooldowns.providerId, t.providerId), inArray(rateLimitCooldowns.model, [t.model, WHOLE_KEY]), eq(rateLimitCooldowns.accountId, t.accountId), gt(rateLimitCooldowns.expiresAt, new Date(now))))
      .orderBy(desc(rateLimitCooldowns.expiresAt))
      .limit(1);
    if (r) best = { expiresAt: r.expiresAt.getTime(), source: r.source as CooldownSource };
  } catch {
    /* fall through to memory */
  }
  for (const m of [memCool.get(targetKey(t)), memCool.get(targetKey({ ...t, model: WHOLE_KEY }))])
    if (m && m.expiresAt > now && (!best || m.expiresAt > best.expiresAt)) best = { expiresAt: m.expiresAt, source: m.source };
  return best;
}
export const isOnCooldown = async (t: Target, now = Date.now()) => (await cooldownExpiry(t, now)) != null;

/** The soonest a resting model comes back (for a Retry-After header), among the targets given. */
export async function soonestCooldownExpiry(targets: Target[], now = Date.now()): Promise<number | null> {
  let soonest: number | null = null;
  for (const t of targets) {
    const e = await cooldownExpiry(t, now);
    if (e && (soonest == null || e.expiresAt < soonest)) soonest = e.expiresAt;
  }
  return soonest;
}

export type CooldownRow = { providerId: number; model: string; accountId: number; setAt: number; expiresAt: number };

/** Cooldowns the probe may end early: our own guesses, still running. */
export async function getProbeableCooldowns(now = Date.now()): Promise<CooldownRow[]> {
  const rows = await db.select().from(rateLimitCooldowns).where(and(eq(rateLimitCooldowns.source, "heuristic"), gt(rateLimitCooldowns.expiresAt, new Date(now))));
  return rows.map((r) => ({ providerId: r.providerId, model: r.model, accountId: r.accountId, setAt: r.setAt.getTime(), expiresAt: r.expiresAt.getTime() }));
}

/** End a rest early (keeps the ladder's record, so a repeat offender still climbs). Only heuristic rests may be ended this way. */
export async function clearCooldownEarly(t: Target): Promise<boolean> {
  memCool.delete(targetKey(t));
  const r = await db
    .delete(rateLimitCooldowns)
    .where(and(eq(rateLimitCooldowns.providerId, t.providerId), eq(rateLimitCooldowns.model, t.model), eq(rateLimitCooldowns.accountId, t.accountId), eq(rateLimitCooldowns.source, "heuristic")))
    .returning({ id: rateLimitCooldowns.id });
  return r.length > 0;
}

/** Every heuristic cooldown on a key, across models, ended at once (a key that answers is healthy for all its models). */
export async function clearHeuristicCooldownsForKey(providerId: number, accountId: number): Promise<number> {
  for (const [k, v] of memCool) if (k.startsWith(`${providerId}\u0000`) && k.endsWith(`\u0000${accountId}`) && v.source === "heuristic") memCool.delete(k);
  const r = await db
    .delete(rateLimitCooldowns)
    .where(and(eq(rateLimitCooldowns.providerId, providerId), eq(rateLimitCooldowns.accountId, accountId), eq(rateLimitCooldowns.source, "heuristic")))
    .returning({ id: rateLimitCooldowns.id });
  return r.length;
}

/** For the Models page: every rest still running, with its reason. */
export async function activeCooldowns(now = Date.now()) {
  const rows = await db.select().from(rateLimitCooldowns).where(gt(rateLimitCooldowns.expiresAt, new Date(now)));
  return rows.map((r) => ({ providerId: r.providerId, model: r.model, accountId: r.accountId, source: r.source as CooldownSource, expiresAt: r.expiresAt.getTime(), setAt: r.setAt.getTime() }));
}
