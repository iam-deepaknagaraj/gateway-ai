import { aggregateModel, type KeyStats } from "./stats.js";
import {
  STRATEGY_WEIGHTS,
  combineScore,
  combinedHeadroom,
  expectedReliability,
  headroomFactor,
  intelligenceComposite,
  intelligenceScore,
  normalizeWeights,
  peakAdjustedWeights,
  rateLimitFactor,
  rateWindowHeadroomFactor,
  reliabilityPosterior,
  sampleBeta,
  speedScore,
  type Rng,
  type StrategyName,
  type Tier,
  type Weights,
} from "./scoring.js";

/**
 * Ordering for the bandit engine. The input is one row per (model, key); the output is the same rows in the order to try them:
 * models by score, and inside a model its keys by the chosen key selection.
 */
export type KeySelection = "auto" | "least-remaining" | "round-robin";
export type Entry = {
  id: string; // anything unique; handed back untouched
  providerId: number;
  model: string;
  accountId: number;
  position: number; // the user's own order (route target position, or the manual order)
  tier?: Tier;
  rank?: number | null;
  stats?: KeyStats | null; // this key's record for this model
  monthlyRemaining?: number | null; // 0..1 share of the monthly token budget left; null = unknown
  windowUsed?: number | null; // 0..1 of the tightest rate window; null = no limits
  penalty?: number; // 0..10, already decayed
  matchTier?: number; // a higher value is tried first whatever the score (exact matches inside a unified group)
  sharedPool?: boolean; // every key of this provider reports the same figure ("::account" pools)
  override?: number; // 0..2 multiplier on the final score
};
export type OrderOptions = {
  strategy: StrategyName;
  weights?: Weights; // for "custom"
  decisionPreset?: "balanced" | "smartest" | "fastest" | "reliable"; // for "decision"
  keySelection?: KeySelection;
  rng?: Rng;
  peak?: boolean;
  degraded?: boolean; // no exploring and no dice: stick to the scored order
  explore?: boolean; // give models with almost no history a 10 % chance to be tried first
  rampStart?: number;
  floor?: number;
  cursor?: number; // round-robin position
};
export type EntryScore = { providerId: number; model: string; score: number; reliability: number; speed: number; intelligence: number; headroom: number; rateLimit: number; samples: number };

const presetFor = (o: OrderOptions): Weights => {
  if (o.strategy === "custom") return o.weights ? normalizeWeights(o.weights) : STRATEGY_WEIGHTS.balanced;
  if (o.strategy === "decision") return STRATEGY_WEIGHTS[o.decisionPreset ?? "balanced"];
  if (o.strategy === "priority") return STRATEGY_WEIGHTS.balanced;
  return STRATEGY_WEIGHTS[o.strategy];
};
const effectiveStrategy = (o: OrderOptions): StrategyName => (o.strategy === "decision" ? (o.decisionPreset ?? "balanced") : o.strategy);

/** The score of each model (all of its keys together). */
export function scoreModels(entries: Entry[], o: OrderOptions): Map<string, EntryScore & { keys: Entry[] }> {
  const rng = o.rng ?? Math.random;
  const w = peakAdjustedWeights(presetFor(o), effectiveStrategy(o), !!o.peak);
  const groups = new Map<string, Entry[]>();
  for (const e of entries) groups.set(`${e.providerId}\u0000${e.model.toLowerCase()}`, [...(groups.get(`${e.providerId}\u0000${e.model.toLowerCase()}`) ?? []), e]);
  const composites = [...groups.values()].map((g) => intelligenceComposite(g[0]!.tier, g[0]!.rank));
  const out = new Map<string, EntryScore & { keys: Entry[] }>();
  let i = 0;
  for (const [id, keys] of groups) {
    const agg = aggregateModel(keys.map((k) => k.stats).filter((s): s is KeyStats => !!s));
    const post = reliabilityPosterior(agg.successes, agg.failures);
    const reliability = o.degraded ? expectedReliability(post) : sampleBeta(post.alpha, post.beta, rng);
    const speed = speedScore(agg.samples ? { tokPerSec: agg.tokPerSec, ttfbMs: agg.ttfbMs } : null);
    const intelligence = intelligenceScore(composites[i++]!, composites);
    // a model is as open as its most open key
    let headroom = 0;
    let rate = 0;
    for (const k of keys) {
      const h = combinedHeadroom(headroomFactor(k.monthlyRemaining, o.rampStart, o.floor), rateWindowHeadroomFactor(k.windowUsed, o.rampStart, o.floor));
      headroom = Math.max(headroom, h);
      rate = Math.max(rate, rateLimitFactor(k.penalty ?? 0));
    }
    const mult = Math.max(...keys.map((k) => k.override ?? 1));
    const score = combineScore(w, { reliability, speed, intelligence, headroom, rateLimit: rate }) * mult;
    out.set(id, { providerId: keys[0]!.providerId, model: keys[0]!.model, score, reliability, speed, intelligence, headroom, rateLimit: rate, samples: agg.samples, keys });
  }
  return out;
}

/** Order a model's keys. */
export function orderKeys(keys: Entry[], o: OrderOptions): Entry[] {
  if (keys.length < 2) return keys;
  const mode = o.keySelection ?? "auto";
  const rng = o.rng ?? Math.random;
  const rotate = () => {
    const sorted = [...keys].sort((a, b) => a.accountId - b.accountId);
    const at = (o.cursor ?? 0) % sorted.length;
    return [...sorted.slice(at), ...sorted.slice(0, at)];
  };
  if (mode === "round-robin") return rotate();
  if (mode === "least-remaining") {
    const room = (k: Entry) => (k.sharedPool ? 0.5 : (combinedHeadroom(k.monthlyRemaining ?? 0.5, k.windowUsed == null ? 1 : 1 - k.windowUsed)));
    return [...keys].sort((a, b) => room(b) - room(a) || a.accountId - b.accountId);
  }
  // auto: a Thompson draw per key, 75 % reliability and 25 % speed; with no record on any key, simply take turns
  if (!keys.some((k) => k.stats && k.stats.samples > 0)) return rotate();
  const score = (k: Entry) => {
    const s = k.stats;
    const post = reliabilityPosterior(s?.successes ?? 0, (s?.failures ?? 0) + (s?.keyFailures ?? 0)); // a key that is refused counts against the key
    const rel = o.degraded ? expectedReliability(post) : sampleBeta(post.alpha, post.beta, rng);
    return 0.75 * rel + 0.25 * speedScore(s && s.samples ? { tokPerSec: s.tokPerSec, ttfbMs: s.ttfbMs } : null);
  };
  return keys.map((k) => ({ k, s: score(k) })).sort((a, b) => b.s - a.s || a.k.accountId - b.k.accountId).map((x) => x.k);
}

/** Models best first, each followed by its keys in order. `match_tier` is the outer sort key; ties fall back to the user's order. */
export function orderBandit(entries: Entry[], o: OrderOptions): { ordered: Entry[]; scores: EntryScore[] } {
  if (!entries.length) return { ordered: [], scores: [] };
  const scored = scoreModels(entries, o);
  let models = [...scored.values()];
  const pos = (m: { keys: Entry[] }) => Math.min(...m.keys.map((k) => k.position));
  const tier = (m: { keys: Entry[] }) => Math.max(...m.keys.map((k) => k.matchTier ?? 0));
  if (o.strategy === "priority") models.sort((a, b) => tier(b) - tier(a) || pos(a) - pos(b) || b.rateLimit - a.rateLimit);
  else models.sort((a, b) => tier(b) - tier(a) || b.score - a.score || pos(a) - pos(b));
  // exploring: a model with almost no history gets a 10 % chance of going first
  if (o.explore && !o.degraded && models.length > 1 && (o.rng ?? Math.random)() < 0.1) {
    const fresh = models.filter((m) => m.samples < 3 && tier(m) === tier(models[0]!));
    if (fresh.length) {
      const pick = fresh[Math.floor((o.rng ?? Math.random)() * fresh.length)]!;
      models = [pick, ...models.filter((m) => m !== pick)];
    }
  }
  const ordered = models.flatMap((m) => orderKeys(m.keys, o));
  return { ordered, scores: models.map(({ keys: _k, ...s }) => s) };
}
