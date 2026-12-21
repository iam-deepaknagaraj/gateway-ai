/**
 * Scoring for the "bandit" routing engine. Everything here is a pure function: no database, no clock, no randomness unless it is
 * handed in, so every formula can be tested exactly.
 *
 *   base      = w_rel * reliability + w_speed * speed + w_intel * intelligence      (weights sum to 1)
 *   effective = base * headroomFactor * rateLimitFactor                               (each factor between its floor and 1)
 */
export type Rng = () => number;
export type Tier = "Frontier" | "Large" | "Medium" | "Small" | null | undefined;
export type Weights = { rel: number; speed: number; intel: number };
export type StrategyName = "balanced" | "smartest" | "fastest" | "reliable" | "custom" | "priority" | "decision";

/** A small seedable random source (mulberry32), so a test can fix the "dice". */
export function seeded(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (n: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));

/* ───────── reliability: Thompson sampling over a Beta posterior ───────── */

/** Half-life of 2 days: a result from today counts fully, from two days ago half, and so on. The window is 7 days. */
export const DECAY_HALF_LIFE_DAYS = 2;
export const STATS_WINDOW_DAYS = 7;
export const decayWeight = (ageDays: number) => (ageDays < 0 ? 1 : 0.5 ** (ageDays / DECAY_HALF_LIFE_DAYS));

export type Posterior = { alpha: number; beta: number };
/** A uniform prior (one pretend success, one pretend failure) so a model nobody has tried is neither trusted nor written off. */
export const reliabilityPosterior = (successes: number, failures: number): Posterior => ({ alpha: Math.max(0, successes) + 1, beta: Math.max(0, failures) + 1 });
/** What a dashboard shows: the mean of the posterior. */
export const expectedReliability = (p: Posterior) => p.alpha / (p.alpha + p.beta);

function normal(rng: Rng): number {
  const u = Math.max(rng(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}
/** Gamma(shape, 1) by Marsaglia and Tsang. Shapes below 1 are boosted, then scaled back. */
function gamma(shape: number, rng: Rng): number {
  if (shape < 1) return gamma(shape + 1, rng) * Math.max(rng(), 1e-12) ** (1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number;
    let v: number;
    do {
      x = normal(rng);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rng();
    if (u < 1 - 0.0331 * x ** 4 || Math.log(Math.max(u, 1e-12)) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}
/** A draw from Beta(alpha, beta): what routing uses, so a good model is picked most of the time and an unproven one now and then. */
export function sampleBeta(alpha: number, beta: number, rng: Rng = Math.random): number {
  const x = gamma(Math.max(alpha, 1e-6), rng);
  const y = gamma(Math.max(beta, 1e-6), rng);
  return x + y === 0 ? 0.5 : x / (x + y);
}

/* ───────── speed ───────── */

export const NO_SPEED_DATA = 0.6;
/** Tokens per second and time to first token, blended 60/40. Either may be missing; with neither, a neutral 0.6. */
export function speedScore(s: { tokPerSec?: number | null; ttfbMs?: number | null } | null | undefined): number {
  const tps = s?.tokPerSec;
  const ttfb = s?.ttfbMs;
  const t = tps == null || !(tps >= 0) ? null : 1 - Math.exp(-tps / 60);
  const f = ttfb == null || !(ttfb >= 0) ? null : clamp(1 - (ttfb - 300) / (5000 - 300)); // 300 ms = 1, 5 s = 0
  if (t == null && f == null) return NO_SPEED_DATA;
  if (t == null) return f!;
  if (f == null) return t;
  return 0.6 * t + 0.4 * f;
}

/* ───────── intelligence: tier first, then rank inside it ───────── */

const TIER_VALUE: Record<string, number> = { Frontier: 4, Large: 3, Medium: 2, Small: 1 };
export const tierValue = (t: Tier) => (t ? (TIER_VALUE[t] ?? 0) : 0);
/** A tier always beats a better rank in a lower tier: a thousand points per tier against at most about 31 x sqrt(rank). */
export const intelligenceComposite = (tier: Tier, rank: number | null | undefined) => tierValue(tier) * 1000 - Math.sqrt(Math.max(1, rank ?? 50)) * 31;
/** Min-max over the chain, so the best model scores 1 and the weakest 0. A chain of one (or all equal) is neutral. */
export function intelligenceScore(composite: number, all: number[]): number {
  if (all.length < 2) return 0.5;
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  return hi === lo ? 0.5 : (composite - lo) / (hi - lo);
}

/* ───────── guardrails: multiplicative, they dim a model but never reorder good ones ───────── */

export const RAMP_START = 0.2;
export const HEADROOM_FLOOR = 0.1;
/** 1 while at least `rampStart` of the allowance is left, then falling in a straight line to `floor` at nothing left. */
export function headroomFactor(remaining: number | null | undefined, rampStart = RAMP_START, floor = HEADROOM_FLOOR): number {
  if (remaining == null || !Number.isFinite(remaining)) return 1; // unknown budget: no opinion
  if (remaining >= rampStart) return 1;
  return floor + (1 - floor) * (Math.max(0, remaining) / rampStart);
}
/** The same ramp on how much of the tightest rate window is still free. null = no limits declared. */
export const rateWindowHeadroomFactor = (usedFraction: number | null | undefined, rampStart = RAMP_START, floor = HEADROOM_FLOOR) =>
  usedFraction == null ? 1 : headroomFactor(1 - clamp(usedFraction), rampStart, floor);
/** Remaining share of a monthly budget, or null when there is no known budget. */
export const monthlyRemaining = (used: number, budget: number | null | undefined) => (budget && budget > 0 ? 1 - used / budget : null);
/** The binding one of the two. */
export const combinedHeadroom = (monthly: number, window: number) => Math.min(monthly, window);

/** A penalty from 0 to 10 (raised by rate-limit answers, one point back every 2 minutes) dims a model by up to 60 %. */
export const PENALTY_RECOVERY_MS = 120_000;
export const rateLimitFactor = (penalty: number) => 1 - (clamp(penalty, 0, 10) / 10) * 0.6;
export const decayedPenalty = (raw: number, lastAt: number, now: number) => Math.max(0, raw - Math.floor(Math.max(0, now - lastAt) / PENALTY_RECOVERY_MS));

/* ───────── strategies ───────── */

export const STRATEGY_WEIGHTS: Record<"balanced" | "smartest" | "fastest" | "reliable", Weights> = {
  balanced: { rel: 0.5, speed: 0.25, intel: 0.25 },
  smartest: { rel: 0.35, speed: 0.1, intel: 0.55 },
  fastest: { rel: 0.35, speed: 0.55, intel: 0.1 },
  reliable: { rel: 0.7, speed: 0.15, intel: 0.15 },
};
/** Percent weights (any three non-negative numbers) turned into fractions that sum to 1. All zero = balanced. */
export function normalizeWeights(w: { reliability?: number; speed?: number; intelligence?: number } | Weights): Weights {
  const r = "rel" in w ? w.rel : (w.reliability ?? 0);
  const i = "intel" in w ? w.intel : (w.intelligence ?? 0);
  const sp = w.speed ?? 0;
  const sum = Math.max(0, r) + Math.max(0, sp) + Math.max(0, i);
  return sum <= 0 ? STRATEGY_WEIGHTS.balanced : { rel: Math.max(0, r) / sum, speed: Math.max(0, sp) / sum, intel: Math.max(0, i) / sum };
}

/** Busy hours (opt-in): speed numbers are noisy when everyone is online, so 60 % of the speed weight moves to reliability. Balanced and smartest only. */
export function peakAdjustedWeights(w: Weights, strategy: StrategyName, peak: boolean): Weights {
  if (!peak || (strategy !== "balanced" && strategy !== "smartest")) return w;
  const moved = w.speed * 0.6;
  return { rel: w.rel + moved, speed: w.speed - moved, intel: w.intel };
}
export type PeakSettings = { enabled: boolean; startHour: number; endHour: number; timezone: string };
/** Is `now` inside the window? The window may wrap midnight (18 to 6). */
export function isPeakHours(p: PeakSettings, now = Date.now()): boolean {
  if (!p.enabled) return false;
  let hour: number;
  try {
    hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: p.timezone, hourCycle: "h23", hour: "numeric" }).format(new Date(now)));
  } catch {
    return false;
  }
  return p.startHour === p.endHour ? false : p.startHour < p.endHour ? hour >= p.startHour && hour < p.endHour : hour >= p.startHour || hour < p.endHour;
}

export type ScoreParts = { reliability: number; speed: number; intelligence: number; headroom: number; rateLimit: number };
export const baseScore = (w: Weights, p: Pick<ScoreParts, "reliability" | "speed" | "intelligence">) => w.rel * p.reliability + w.speed * p.speed + w.intel * p.intelligence;
export const combineScore = (w: Weights, p: ScoreParts) => baseScore(w, p) * clamp(p.headroom, 0, 1) * clamp(p.rateLimit, 0, 1);

/** `MODEL_ROUTING_OVERRIDES`: a multiplier from 0 (never) to 2 (strongly preferred) on the final score, keyed "provider/model". */
export function parseRoutingOverrides(raw: string | undefined): Map<string, number> {
  const out = new Map<string, number>();
  if (!raw) return out;
  try {
    for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, unknown>)) if (typeof v === "number" && Number.isFinite(v)) out.set(k.toLowerCase(), clamp(v, 0, 2));
  } catch {
    /* a bad value is ignored */
  }
  return out;
}
