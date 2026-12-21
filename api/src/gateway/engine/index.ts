import { eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import { modelMonthlyUsage } from "../../db/schema.js";
import { effectiveMonthlyBudget, parseBudget } from "../../lib/budget.js";
import { getRoutingEngine } from "../../lib/app-settings.js";
import { getRoutingSettings } from "../../lib/routing-settings.js";
import { catalogKey, loadCatalog, platformOf, type CatalogInfo } from "../catalog.js";
import { tierOf } from "../ranking.js";
import type { Candidate } from "../router.js";
import { cooldownExpiry } from "../quota/cooldowns.js";
import { canMakeRequest, canUseTokens, dayStyleFor, windowUsedFraction, type Limits } from "../quota/ledger.js";
import { canUseConcurrency } from "../quota/leases.js";
import { canUsePool, poolCapsFor } from "../quota/pools.js";
import { decidePreset } from "./chain.js";
import { isDegraded } from "./degraded.js";
import { penaltyOf } from "./outcome.js";
import { orderBandit, type Entry, type EntryScore } from "./order.js";
import { isPeakHours, monthlyRemaining, parseRoutingOverrides, type StrategyName } from "./scoring.js";
import { loadStats, statsKey } from "./stats.js";
import type { Diagnostic } from "./loop.js";

/** Is the bandit engine selected? Read on every request, so the switch in Settings takes effect at once. */
export const banditActive = async () => (await getRoutingEngine()) === "bandit";

/** The classic route strategies, as the bandit engine understands them. Anything it has no equivalent for becomes "balanced". */
export function strategyFor(routeStrategy: string): StrategyName {
  switch (routeStrategy) {
    case "priority":
      return "priority";
    case "fastest":
      return "fastest";
    case "balanced":
    case "smartest":
    case "reliable":
    case "custom":
    case "decision":
      return routeStrategy;
    default:
      return "balanced";
  }
}

export type PlanResult = { ok: true; candidates: Candidate[]; scores: EntryScore[]; degraded: boolean } | { ok: false; diagnostics: Diagnostic[]; retryInMs?: number };

const limitsOf = (c: Candidate, cat: CatalogInfo | undefined): Limits => {
  const min = (a: number | null | undefined, b: number | null | undefined) => (a && b ? Math.min(a, b) : (a ?? b ?? null));
  return { rpm: min(c.account.rpm, cat?.rpm), rpd: min(c.account.rpd, cat?.rpd), tpm: cat?.tpm ?? null, tpd: min(c.account.tpd, cat?.tpd) };
};

/**
 * Takes the candidates the classic gates have already let through, applies the quota engine's own gates (cooldowns, windows, pools,
 * concurrency), and orders what is left by score. If every candidate is blocked it says why, so the caller can answer 429 with a
 * precise message.
 */
export async function planWithBandit(cands: Candidate[], o: { strategy: StrategyName; request: { tokens: number; tools: boolean; vision?: boolean; task?: string; decision?: "smartest" | "fastest" | "balanced" | "reliable" }; matchTier?: number; cursor?: number; now?: number }): Promise<PlanResult> {
  const now = o.now ?? Date.now();
  const [settings, catalog] = await Promise.all([getRoutingSettings(), loadCatalog().catch(() => new Map<string, CatalogInfo>())]);
  const fastest = o.strategy === "fastest" || (o.strategy === "decision" && o.request.decision === "fastest");
  const stats = await loadStats({ task: settings.learnByTask ? o.request.task : undefined, feedback: settings.learnFromRatings, tail: settings.avoidSlowTail && fastest }).catch(() => new Map());
  const month = new Date(now).toISOString().slice(0, 7);
  const used = new Map((await db.select().from(modelMonthlyUsage).where(eq(modelMonthlyUsage.month, month)).catch(() => [])).map((r) => [`${r.providerId}:${r.model.toLowerCase()}`, r.tokens]));
  const keysOf = new Map<number, Set<number>>(); // usable keys per provider
  for (const c of cands) keysOf.set(c.provider.id, (keysOf.get(c.provider.id) ?? new Set()).add(c.accountId));
  const overrides = parseRoutingOverrides(process.env.MODEL_ROUTING_OVERRIDES);
  const typedBudget = new Map<number, number>(); // providerId -> sum of the budgets typed on its usable keys
  const seenKey = new Set<number>();
  for (const c of cands) {
    if (seenKey.has(c.accountId)) continue;
    seenKey.add(c.accountId);
    const n = parseBudget(c.account.monthlyTokenBudget);
    if (n > 0) typedBudget.set(c.provider.id, (typedBudget.get(c.provider.id) ?? 0) + n);
  }

  const diagnostics: Diagnostic[] = [];
  const waits: number[] = [];
  const entries: Entry[] = [];
  const byId = new Map<string, Candidate>();
  for (const c of cands) {
    const platform = platformOf(c.provider);
    const cat = platform ? catalog.get(catalogKey(platform, c.upstreamModel)) : undefined;
    const target = { providerId: c.provider.id, model: c.upstreamModel, accountId: c.accountId };
    const who = { provider: c.provider.name, model: c.upstreamModel };
    const block = async (reason: Diagnostic["reason"], until?: number) => {
      diagnostics.push({ ...who, reason, retryInMs: until ? Math.max(0, until - now) : undefined });
      if (until) waits.push(until - now);
    };
    const rest = await cooldownExpiry(target, now);
    if (rest) {
      await block("cooldown", rest.expiresAt);
      continue;
    }
    const limits = limitsOf(c, cat);
    const style = dayStyleFor(platform);
    const reqOk = await canMakeRequest(target, limits, { now, style });
    if (!reqOk.ok) {
      await block(reqOk.window as "rpm" | "rpd");
      continue;
    }
    const tokOk = await canUseTokens(target, o.request.tokens, limits, { now, style });
    if (!tokOk.ok) {
      await block(tokOk.window as "tpm" | "tpd");
      continue;
    }
    const caps = poolCapsFor(platform);
    if (caps.length && !(await canUsePool(c.provider.id, c.accountId, caps, o.request.tokens, now)).ok) {
      await block("provider_cap");
      continue;
    }
    if (!canUseConcurrency(c.provider.id, c.accountId, platform)) {
      await block("other");
      continue;
    }
    const id = `${c.accountId}:${c.upstreamModel}`;
    byId.set(id, c);
    const typed = typedBudget.get(c.provider.id) ?? 0; // a monthly budget typed on the keys of this provider wins over the published one
    const budget = typed > 0 ? typed : effectiveMonthlyBudget({ monthlyTokenBudget: cat?.monthlyTokenBudget, tpd: cat?.tpd }) * (keysOf.get(c.provider.id)?.size || 1);
    entries.push({
      id,
      providerId: c.provider.id,
      model: c.upstreamModel,
      accountId: c.accountId,
      position: c.position,
      tier: (cat?.sizeLabel as Entry["tier"]) ?? tierOf(c.upstreamModel),
      rank: cat?.intelligenceRank ?? null,
      stats: stats.get(statsKey(c.accountId, c.upstreamModel)) ?? null,
      monthlyRemaining: budget > 0 ? monthlyRemaining(used.get(`${c.provider.id}:${c.upstreamModel.toLowerCase()}`) ?? 0, budget) : null,
      windowUsed: await windowUsedFraction(c.provider.id, c.upstreamModel, [c.accountId], limits, { now, style }),
      penalty: penaltyOf(c.accountId, c.upstreamModel, now),
      matchTier: o.matchTier,
      sharedPool: caps.length > 0,
      override: overrides.get(`${c.provider.name}/${c.upstreamModel}`.toLowerCase()) ?? overrides.get(c.upstreamModel.toLowerCase()),
    });
  }
  if (!entries.length) return { ok: false, diagnostics, retryInMs: waits.length ? Math.min(...waits.filter((w) => w > 0)) : undefined };

  const degraded = isDegraded();
  const { ordered, scores } = orderBandit(entries, {
    strategy: o.strategy,
    weights: settings.customWeights ? { rel: settings.customWeights.reliability / 100, speed: settings.customWeights.speed / 100, intel: settings.customWeights.intelligence / 100 } : undefined,
    decisionPreset: o.request.decision ?? decidePreset(o.request),
    keySelection: settings.keySelection,
    peak: isPeakHours(settings.peakHours, now),
    degraded,
    explore: settings.exploreEnabled,
    rampStart: settings.headroomRampStart,
    floor: settings.headroomFloor,
    cursor: o.cursor,
  });
  return { ok: true, candidates: ordered.map((e) => byId.get(e.id)!), scores, degraded };
}
