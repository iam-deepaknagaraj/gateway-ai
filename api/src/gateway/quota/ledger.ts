import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "../../db/client.js";
import { rateLimitUsage } from "../../db/schema.js";
import { leaseTotals, targetKey, type Target } from "./leases.js";

/**
 * The quota ledger: four windows per (provider, model, key). RPM and TPM look back 60 seconds; RPD and TPD look back 24 hours,
 * except where a provider resets at a fixed time (Google: midnight Pacific). Every request and token count is one row in
 * `rate_limit_usage`. If the database write fails the event is kept in memory instead, so a database hiccup never lets a key
 * run past its limits (memory is pruned as it grows, so a long outage cannot fill it).
 */
export type Limits = { rpm?: number | null; rpd?: number | null; tpm?: number | null; tpd?: number | null };
/** How the daily windows are measured: sliding 24 hours, since the last UTC midnight, or since midnight in Pacific time. */
export type DayStyle = "rolling" | "utc" | "pacific";
export type Window = "rpm" | "rpd" | "tpm" | "tpd";
export type Verdict = { ok: true } | { ok: false; window: Window; used: number; limit: number };
export type Counts = { rpm: number; rpd: number; tpm: number; tpd: number };

const MIN_MS = 60_000;
const DAY_MS = 86_400_000;

export const utcMidnight = (now: number) => now - (now % DAY_MS);

/** The most recent midnight in America/Los_Angeles, as a time. (Off by an hour on the two days a year the clocks change.) */
export function pacificMidnight(now: number): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(now));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return now - ((get("hour") * 60 + get("minute")) * 60 + get("second")) * 1000 - (now % 1000);
}
/** The next reset of a daily window, as a time. */
export const nextDailyReset = (now: number, style: DayStyle): number => (style === "pacific" ? pacificMidnight(now) + DAY_MS : style === "utc" ? utcMidnight(now) + DAY_MS : now + DAY_MS);
export const dayWindowStart = (now: number, style: DayStyle): number => (style === "pacific" ? pacificMidnight(now) : style === "utc" ? utcMidnight(now) : now - DAY_MS);

/** Providers whose daily limits reset at a fixed clock time rather than sliding. */
export const dayStyleFor = (platform?: string | null): DayStyle => (platform === "google" || platform === "gemini" ? "pacific" : "rolling");

/* ───────── memory fallback ───────── */

type Ev = { at: number; kind: "request" | "tokens"; tokens: number };
const mem = new Map<string, Ev[]>();
const MEM_MAX = 5000;
function remember(t: Target, ev: Ev) {
  const k = targetKey(t);
  const list = (mem.get(k) ?? []).filter((e) => ev.at - e.at < DAY_MS);
  list.push(ev);
  mem.set(k, list.length > MEM_MAX ? list.slice(-MEM_MAX) : list);
}
export const resetLedgerMemory = () => mem.clear();
export const memoryEventCount = () => [...mem.values()].reduce((n, l) => n + l.length, 0);

/* ───────── recording ───────── */

async function write(t: Target, kind: "request" | "tokens", tokens: number, now: number) {
  try {
    await db.insert(rateLimitUsage).values({ providerId: t.providerId, model: t.model, accountId: t.accountId, kind, tokens, createdAt: new Date(now) });
  } catch {
    remember(t, { at: now, kind, tokens });
  }
  invalidateWindowUsage();
}
export const recordRequest = (t: Target, now = Date.now()) => write(t, "request", 0, now);
export const recordTokens = (t: Target, tokens: number, now = Date.now()) => (tokens > 0 ? write(t, "tokens", Math.round(tokens), now) : Promise.resolve());

/* ───────── reading ───────── */

/** The four counters for one model on one key right now. Events kept in memory (after a failed write) are added in. */
export async function usageCounts(t: Target, now = Date.now(), style: DayStyle = "rolling"): Promise<Counts> {
  const minStart = new Date(now - MIN_MS);
  const dayStart = new Date(dayWindowStart(now, style));
  const from = new Date(Math.min(minStart.getTime(), dayStart.getTime()));
  const c: Counts = { rpm: 0, rpd: 0, tpm: 0, tpd: 0 };
  try {
    const [r] = await db
      .select({
        rpm: sql<number>`count(*) filter (where ${rateLimitUsage.kind} = 'request' and ${rateLimitUsage.createdAt} >= ${minStart.toISOString()}::timestamp)::int`,
        rpd: sql<number>`count(*) filter (where ${rateLimitUsage.kind} = 'request' and ${rateLimitUsage.createdAt} >= ${dayStart.toISOString()}::timestamp)::int`,
        tpm: sql<number>`coalesce(sum(${rateLimitUsage.tokens}) filter (where ${rateLimitUsage.kind} = 'tokens' and ${rateLimitUsage.createdAt} >= ${minStart.toISOString()}::timestamp), 0)::float8`,
        tpd: sql<number>`coalesce(sum(${rateLimitUsage.tokens}) filter (where ${rateLimitUsage.kind} = 'tokens' and ${rateLimitUsage.createdAt} >= ${dayStart.toISOString()}::timestamp), 0)::float8`,
      })
      .from(rateLimitUsage)
      .where(and(eq(rateLimitUsage.providerId, t.providerId), eq(rateLimitUsage.model, t.model), eq(rateLimitUsage.accountId, t.accountId), gte(rateLimitUsage.createdAt, from)));
    if (r) Object.assign(c, { rpm: r.rpm, rpd: r.rpd, tpm: r.tpm, tpd: r.tpd });
  } catch {
    /* the database is unreachable: memory alone speaks */
  }
  for (const e of mem.get(targetKey(t)) ?? []) {
    const inMin = now - e.at < MIN_MS;
    const inDay = e.at >= dayStart.getTime();
    if (e.kind === "request") (inMin && c.rpm++, inDay && c.rpd++);
    else (inMin && (c.tpm += e.tokens), inDay && (c.tpd += e.tokens));
  }
  return c;
}

/**
 * Pre-check for a request: would one more request overshoot the per-minute or per-day request limit? Requests already in
 * flight (leases) count, so ten callers arriving together cannot all pass a limit of five.
 */
export async function canMakeRequest(t: Target, limits: Limits, opts: { now?: number; style?: DayStyle } = {}): Promise<Verdict> {
  if (!limits.rpm && !limits.rpd) return { ok: true };
  const c = await usageCounts(t, opts.now, opts.style);
  const inflight = leaseTotals(t).requests;
  if (limits.rpm && c.rpm + inflight >= limits.rpm) return { ok: false, window: "rpm", used: c.rpm + inflight, limit: limits.rpm };
  if (limits.rpd && c.rpd + inflight >= limits.rpd) return { ok: false, window: "rpd", used: c.rpd + inflight, limit: limits.rpd };
  return { ok: true };
}

/** Pre-check for the tokens a request is expected to use (input plus the reply it asks for), with leases counted. */
export async function canUseTokens(t: Target, estimatedTokens: number, limits: Limits, opts: { now?: number; style?: DayStyle } = {}): Promise<Verdict> {
  if (!limits.tpm && !limits.tpd) return { ok: true };
  const c = await usageCounts(t, opts.now, opts.style);
  const inflight = leaseTotals(t).tokens;
  if (limits.tpm && c.tpm + inflight + estimatedTokens > limits.tpm) return { ok: false, window: "tpm", used: c.tpm + inflight, limit: limits.tpm };
  if (limits.tpd && c.tpd + inflight + estimatedTokens > limits.tpd) return { ok: false, window: "tpd", used: c.tpd + inflight, limit: limits.tpd };
  return { ok: true };
}

/* ───────── graded signal for the router (T3.7) ───────── */

const SNAPSHOT_TTL_MS = 5000;
type Snap = { at: number; rows: Map<string, { rpm: number; rpd: number; tpm: number; tpd: number; rpdP: number; tpdP: number }> };
let snap: Snap | null = null;
export const invalidateWindowUsage = () => void (snap = null);

async function snapshot(now: number): Promise<Snap["rows"] | null> {
  if (snap && now - snap.at < SNAPSHOT_TTL_MS && now >= snap.at) return snap.rows;
  const minStart = new Date(now - MIN_MS).toISOString();
  const dayStart = new Date(now - DAY_MS).toISOString();
  const pacStart = new Date(pacificMidnight(now)).toISOString();
  const rows = new Map<string, Snap["rows"] extends Map<string, infer V> ? V : never>();
  try {
    const res = await db
      .select({
        providerId: rateLimitUsage.providerId,
        model: rateLimitUsage.model,
        accountId: rateLimitUsage.accountId,
        rpm: sql<number>`count(*) filter (where ${rateLimitUsage.kind} = 'request' and ${rateLimitUsage.createdAt} >= ${minStart}::timestamp)::int`,
        rpd: sql<number>`count(*) filter (where ${rateLimitUsage.kind} = 'request')::int`,
        rpdP: sql<number>`count(*) filter (where ${rateLimitUsage.kind} = 'request' and ${rateLimitUsage.createdAt} >= ${pacStart}::timestamp)::int`,
        tpm: sql<number>`coalesce(sum(${rateLimitUsage.tokens}) filter (where ${rateLimitUsage.kind} = 'tokens' and ${rateLimitUsage.createdAt} >= ${minStart}::timestamp), 0)::float8`,
        tpd: sql<number>`coalesce(sum(${rateLimitUsage.tokens}) filter (where ${rateLimitUsage.kind} = 'tokens'), 0)::float8`,
        tpdP: sql<number>`coalesce(sum(${rateLimitUsage.tokens}) filter (where ${rateLimitUsage.kind} = 'tokens' and ${rateLimitUsage.createdAt} >= ${pacStart}::timestamp), 0)::float8`,
      })
      .from(rateLimitUsage)
      .where(gte(rateLimitUsage.createdAt, sql`${dayStart}::timestamp`))
      .groupBy(rateLimitUsage.providerId, rateLimitUsage.model, rateLimitUsage.accountId);
    for (const r of res) rows.set(targetKey(r), r);
  } catch {
    return null;
  }
  snap = { at: now, rows };
  return rows;
}

/**
 * How much of its tightest window this model has already used on its best key, from 0 to 1 (1 = at a limit). A key metered
 * on several windows takes the worst of them. Keys are compared and the one with the most room speaks (the one the router
 * would use next). Returns null when no limit is declared, there is no key to measure, or the database is unreachable.
 * Reads a snapshot at most 5 seconds old; the hard gates above always read live counts.
 */
export async function windowUsedFraction(providerId: number, model: string, accountIds: number[], limits: Limits, opts: { now?: number; style?: DayStyle } = {}): Promise<number | null> {
  if (!limits.rpm && !limits.rpd && !limits.tpm && !limits.tpd) return null;
  if (!accountIds.length) return null;
  const now = opts.now ?? Date.now();
  const rows = await snapshot(now);
  if (!rows) return null;
  const pac = opts.style === "pacific";
  let best: number | null = null;
  for (const accountId of accountIds) {
    const r = rows.get(targetKey({ providerId, model, accountId })) ?? { rpm: 0, rpd: 0, tpm: 0, tpd: 0, rpdP: 0, tpdP: 0 };
    const shares = [
      limits.rpm ? r.rpm / limits.rpm : null,
      limits.rpd ? (pac ? r.rpdP : r.rpd) / limits.rpd : null,
      limits.tpm ? r.tpm / limits.tpm : null,
      limits.tpd ? (pac ? r.tpdP : r.tpd) / limits.tpd : null,
    ].filter((x): x is number => x != null);
    const worst = Math.min(1, Math.max(...shares));
    if (best == null || worst < best) best = worst;
  }
  return best;
}

export type WindowShares = { rpm: number | null; rpd: number | null; tpm: number | null; tpd: number | null; used: number | null };

/**
 * Per-window use for one model, from 0 to 1, on the key with the most room (the one the router would use next). A window with
 * no declared limit is null. `used` is the tightest of them. Reads the same 5-second snapshot as windowUsedFraction.
 */
export async function windowShares(providerId: number, model: string, accountIds: number[], limits: Limits, opts: { now?: number; style?: DayStyle } = {}): Promise<WindowShares> {
  const none: WindowShares = { rpm: null, rpd: null, tpm: null, tpd: null, used: null };
  if ((!limits.rpm && !limits.rpd && !limits.tpm && !limits.tpd) || !accountIds.length) return none;
  const rows = await snapshot(opts.now ?? Date.now());
  if (!rows) return none;
  const pac = opts.style === "pacific";
  const share = (used: number, limit?: number | null) => (limit ? Math.min(1, used / limit) : null);
  let best: WindowShares | null = null;
  for (const accountId of accountIds) {
    const r = rows.get(targetKey({ providerId, model, accountId })) ?? { rpm: 0, rpd: 0, tpm: 0, tpd: 0, rpdP: 0, tpdP: 0 };
    const s = { rpm: share(r.rpm, limits.rpm), rpd: share(pac ? r.rpdP : r.rpd, limits.rpd), tpm: share(r.tpm, limits.tpm), tpd: share(pac ? r.tpdP : r.tpd, limits.tpd) };
    const worst = Math.max(...[s.rpm, s.rpd, s.tpm, s.tpd].filter((x): x is number => x != null));
    if (!best || worst < (best.used ?? 1)) best = { ...s, used: worst };
  }
  return best ?? none;
}
