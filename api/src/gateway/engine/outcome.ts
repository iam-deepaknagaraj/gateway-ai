import { serverLog } from "../../lib/server-log.js";
import { classifyFailure, type Classification, type Failure } from "../quota/classify.js";
import { applyFailureCooldown, clearLadder, setCooldown, WHOLE_KEY, type CooldownDecision } from "../quota/cooldowns.js";
import { dayStyleFor, recordRequest, recordTokens, usageCounts, type Limits } from "../quota/ledger.js";
import { learnLimitFromError } from "../quota/learn.js";
import type { Target } from "../quota/leases.js";
import { decayedPenalty } from "./scoring.js";

/**
 * What the bandit engine does after each attempt: write it in the ledger, rest the model or the key when it failed, dim a model that
 * keeps hitting limits, learn the limit a provider names, and bench a model that fails on several keys in a row.
 */
const HOUR = 3_600_000;

/* ───────── rate-limit penalty, per model on a key (in memory; it heals by itself) ───────── */

const penalties = new Map<string, { value: number; at: number }>();
const pk = (accountId: number, model: string) => `${accountId}:${model.toLowerCase()}`;
export function addPenalty(accountId: number, model: string, points: number, now = Date.now()) {
  const cur = penaltyOf(accountId, model, now);
  penalties.set(pk(accountId, model), { value: Math.min(10, cur + points), at: now });
}
export function penaltyOf(accountId: number, model: string, now = Date.now()): number {
  const p = penalties.get(pk(accountId, model));
  return p ? decayedPenalty(p.value, p.at, now) : 0;
}

/* ───────── benching a model that fails on several keys ───────── */

export const BENCH_FAILURES = 3;
export const BENCH_WINDOW_MS = 15 * 60_000;
export const BENCH_MS = 10 * 60_000;
const modelFails = new Map<string, { at: number; accountId: number }[]>();
const empties = new Map<string, number>();
const rate429s = new Map<string, number[]>();
export const EMPTY_STREAK = 3;
export const resetOutcomeMemory = () => (penalties.clear(), modelFails.clear(), empties.clear(), rate429s.clear());

/** Three retryable failures on a model within 15 minutes bench it on all its keys for 10 minutes (our guess, so the probe may end it early). */
export async function noteModelFailure(providerId: number, model: string, accountId: number, allAccountIds: number[], now = Date.now()): Promise<boolean> {
  const k = `${providerId}:${model.toLowerCase()}`;
  const list = (modelFails.get(k) ?? []).filter((x) => now - x.at < BENCH_WINDOW_MS);
  list.push({ at: now, accountId });
  modelFails.set(k, list);
  if (list.length < BENCH_FAILURES) return false;
  modelFails.delete(k);
  await Promise.all(allAccountIds.map((id) => setCooldown({ providerId, model, accountId: id }, BENCH_MS, "heuristic", now)));
  return true;
}

export type AttemptTarget = Target & { platform: string | null; local?: boolean; limits: Limits; allAccountIds: number[] };

/** An answer came back: it counts in the ledger and clears the model's strikes on that key. */
export async function recordSuccess(t: AttemptTarget, tokens: { in?: number | null; out?: number | null }, now = Date.now()): Promise<void> {
  await recordRequest(t, now);
  await recordTokens(t, (tokens.in ?? 0) + (tokens.out ?? 0), now);
  clearLadder(t);
  empties.delete(pk(t.accountId, t.model));
  modelFails.delete(`${t.providerId}:${t.model.toLowerCase()}`);
}

export type FailureResult = { classification: Classification; decision: CooldownDecision | null; benched: boolean; learned: { column: string; limit: number } | null };

/**
 * A failed attempt. `otherKeysLeft` says whether another usable key of the same model remains: a bad key is not a bad model, so the
 * model's record is only dented when there is nothing else to blame.
 */
export async function recordFailure(t: AttemptTarget, f: Failure & { retryAfterMs?: number | null }, opts: { otherKeysLeft: boolean; now?: number }): Promise<FailureResult> {
  const now = opts.now ?? Date.now();
  const key = pk(t.accountId, t.model);
  await recordRequest(t, now); // a refused request still used a request
  let c = classifyFailure(f);

  if (f.status === "empty") {
    // an empty answer is forgiven until it keeps happening on the same model and key
    const n = (empties.get(key) ?? 0) + 1;
    empties.set(key, n);
    if (n < EMPTY_STREAK) return { classification: c, decision: null, benched: false, learned: null };
    empties.delete(key);
    c = { ...c, cooldown: "empty", penalty: 1 };
  }

  let decision: CooldownDecision | null = null;
  if (c.cooldown) {
    const whole = c.skip === "key-all-models";
    const target = whole ? { ...t, model: WHOLE_KEY } : t;
    let healthy = true;
    if (c.cooldown === "transient") {
      const counts = await usageCounts(t, now);
      healthy = !(t.limits.rpd && counts.rpd >= t.limits.rpd) && !(t.limits.tpd && counts.tpd >= t.limits.tpd);
      const hist = (rate429s.get(key) ?? []).filter((x) => now - x < HOUR);
      hist.push(now);
      rate429s.set(key, hist);
    }
    decision = await applyFailureCooldown(target, {
      reason: c.cooldown,
      now,
      retryAfterMs: f.retryAfterMs ?? null,
      countersHealthy: healthy,
      unknownDailyLimit: !t.limits.rpd && !t.limits.tpd,
      recent429s: (rate429s.get(key) ?? []).length,
      local: !!t.local,
      dayStyle: dayStyleFor(t.platform) === "pacific" ? "pacific" : "utc",
    });
  }
  if (decision && !t.local) void serverLog({ level: "warn", source: "router", event: "resting", providerId: t.providerId, model: t.model, message: `${t.model} rested ${Math.round(decision.durationMs / 1000)}s (${c.cooldown}, HTTP ${String(f.status)}, ${decision.source})` });
  if (c.penalty && !opts.otherKeysLeft) addPenalty(t.accountId, t.model, c.penalty, now);

  let benched = false;
  const modelFacing = c.cooldown === "transient" || c.cooldown === "server" || c.cooldown === "daily" || c.cooldown === "empty";
  if (modelFacing && !t.local) benched = await noteModelFailure(t.providerId, t.model, t.accountId, t.allAccountIds, now);

  let learned: FailureResult["learned"] = null;
  if (c.learn && t.platform && f.body) learned = await learnLimitFromError(t.platform, t.model, f.body).catch(() => null);
  return { classification: c, decision, benched, learned };
}

/** "Is this base URL a machine on this network?" (A local model server is back in seconds, so it rests only briefly.) */
export function isLocalEndpoint(baseUrl: string): boolean {
  try {
    const h = new URL(baseUrl).hostname.replace(/^\[|\]$/g, "");
    return h === "localhost" || h.endsWith(".local") || h === "::1" || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h);
  } catch {
    return false;
  }
}
