import { eq, gte, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { accountModels, accounts, appSettings, providers, routes, usageLogs } from "../db/schema.js";
import { accessAllows } from "../providers/types.js";
import { replaceTargets } from "./auto-routes.js";
import { NICHE, NON_CHAT, spread, strength } from "./route-planner.js";
import { catalogKey, loadCatalog, platformOf, type CatalogInfo } from "./catalog.js";
import { getRoutingSettings } from "../lib/routing-settings.js";
import { getCatalogQuirks } from "../providers/catalog-file.js";

/**
 * One ranked list of every model the gateway can use, ordered by a single strategy. The "auto" model follows that order:
 * a route called auto is kept in step with the list (unless you made a route of that name yourself).
 */
export const RANK_STRATEGIES = ["balanced", "smartest", "fastest", "reliable", "custom", "manual"] as const;
export type RankStrategy = (typeof RANK_STRATEGIES)[number];
const KEY = "rank-strategy";
const MAX_IN_ROUTE = 30;
const DAYS = 7;

export async function getRankStrategy(): Promise<RankStrategy> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, KEY));
  return RANK_STRATEGIES.includes(row?.value as RankStrategy) ? (row!.value as RankStrategy) : "balanced";
}
export async function setRankStrategy(s: RankStrategy) {
  await db.insert(appSettings).values({ key: KEY, value: s }).onConflictDoUpdate({ target: appSettings.key, set: { value: s } });
}

export interface RankedModel {
  providerId: number;
  providerName: string;
  model: string;
  /** The name to send in requests: Provider/model. */
  name: string;
  free: boolean;
  enabled: boolean;
  status: "ok" | "untested";
  /** 0-100 each. */
  intelligence: number;
  speed: number;
  reliability: number;
  score: number;
  rank: number;
  contextWindow: number | null;
  /** Best guesses from the model's name; the provider does not say. */
  vision: boolean;
  tools: boolean;
  /** Requests per minute the key allows, when known. */
  rpm: number | null;
  /** What the catalog knows about this model (rank, tier, limits, monthly budget), when it has a row. */
  catalog?: CatalogInfo | null;
  /** Advisories from the catalog about this model or its provider (for example "needs paid billing"). */
  notes?: string[];
}

const VISION = /vision|\bvl\b|-vl\b|llava|pixtral|gemini|gpt-4o|gpt-4\.1|gpt-5|llama-?4|gemma-?[34]|omni|claude|molmo|\bvlm\b/i;
const NO_TOOLS = /guard|aya|gemma-?[12]\b|\b[1-9]b\b|instant/i;

/** Fewer tested models than this and untested ones are added behind them. */
const MIN_TESTED = 5;

const WEIGHTS: Record<RankStrategy, [number, number, number]> = {
  // intelligence, speed, reliability
  balanced: [0.4, 0.25, 0.35],
  smartest: [0.75, 0.05, 0.2],
  fastest: [0.1, 0.75, 0.15],
  reliable: [0.1, 0.1, 0.8],
  custom: [0.25, 0.25, 0.5], // replaced by the weights from the routing settings (see weightsFor)
  manual: [0.4, 0.25, 0.35], // the order is yours; the scores are still shown
};
/** Percentages (reliability, speed, intelligence) as the [intelligence, speed, reliability] fractions this file uses. A bad set falls back to the default. */
export function customWeights(w: { reliability: number; speed: number; intelligence: number }): [number, number, number] {
  const sum = w.reliability + w.speed + w.intelligence;
  return sum > 0 && [w.reliability, w.speed, w.intelligence].every((x) => Number.isFinite(x) && x >= 0) ? [w.intelligence / sum, w.speed / sum, w.reliability / sum] : [0.25, 0.25, 0.5];
}
const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

/** How strong the model is, 0-100, from its name (size, family, version). */
export const intelligenceOf = (model: string) => clamp(((strength(model) - 40) / 80) * 100);
/** A plain size label for a model, from its intelligence score. */
export const tierOf = (model: string) => {
  const n = intelligenceOf(model);
  return n < 30 ? "Small" : n < 50 ? "Medium" : n < 70 ? "Large" : "Frontier";
};
/** How quickly it answered: 100 when instant, about 50 at three seconds, nothing known = middle. */
export const speedOf = (ms: number | null) => (ms == null ? 50 : clamp(100 * Math.exp(-ms / 4300)));
/** What share of real requests worked (when there are enough of them), otherwise what its last test said. */
export const reliabilityOf = (ok: number, total: number, tested: boolean) => (total >= 5 ? clamp((ok / total) * 100) : tested ? 85 : 55);

/** Order by score for a strategy; ties go to the tested model, then the name. Pure, so it can be tested. */
export function rankBy<T extends { score: number; status: "ok" | "untested"; name: string }>(list: T[]): T[] {
  return [...list].sort((a, b) => b.score - a.score || Number(b.status === "ok") - Number(a.status === "ok") || a.name.localeCompare(b.name));
}

/* ───────── Manual order: the list you arrange by dragging ───────── */
const ORDER_KEY = "manual-order";
const idOf = (m: { providerId: number; model: string }) => `${m.providerId}:${m.model}`;
export async function getManualOrder(): Promise<string[]> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, ORDER_KEY));
  try {
    const v = JSON.parse(row?.value ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
/** Models you placed come first, in your order; the rest follow by score. Pure, so it can be tested. */
export function applyManualOrder<T extends { providerId: number; model: string }>(scored: T[], order: string[]): T[] {
  const at = new Map(order.map((id, i) => [id, i]));
  const placed = scored.filter((m) => at.has(idOf(m))).sort((a, b) => at.get(idOf(a))! - at.get(idOf(b))!);
  return [...placed, ...scored.filter((m) => !at.has(idOf(m)))];
}
/**
 * Save the order you arranged (Manual strategy only) and put the switched-on, tested models into the "auto" route in that
 * order, unless you made a route of that name yourself. Returns how many models the route now holds.
 */
export async function saveManualOrder(list: { providerId: number; model: string }[]): Promise<number> {
  const ids = [...new Set(list.map(idOf))];
  await db.insert(appSettings).values({ key: ORDER_KEY, value: JSON.stringify(ids) }).onConflictDoUpdate({ target: appSettings.key, set: { value: JSON.stringify(ids) } });
  const [existing] = await db.select().from(routes).where(eq(routes.alias, "auto"));
  if (existing && !existing.auto) return 0;
  const ranked = (await rankedModels("manual")).filter((m) => m.enabled && m.status === "ok");
  if (!ranked.length) return 0;
  const route = existing ?? (await db.insert(routes).values({ alias: "auto", strategy: "priority", auto: true }).returning())[0]!;
  return replaceTargets(route.id, ranked.slice(0, MAX_IN_ROUTE).map((m) => ({ providerId: m.providerId, model: m.model })));
}

/** Every model that could serve (including the ones you switched off), scored and ranked for the strategy. */
export async function rankedModels(strategy?: RankStrategy): Promise<RankedModel[]> {
  const st = strategy ?? (await getRankStrategy());
  const since = new Date(Date.now() - DAYS * 86_400_000);
  const [accs, provs, rows, stats, catalog, quirks] = await Promise.all([
    db.select().from(accounts),
    db.select().from(providers),
    db.select().from(accountModels),
    db
      .select({ accountId: usageLogs.accountId, model: usageLogs.upstreamModel, total: sql<number>`count(*)::int`, ok: sql<number>`count(*) filter (where ${usageLogs.status} < 400)::int` })
      .from(usageLogs)
      .where(gte(usageLogs.ts, since))
      .groupBy(usageLogs.accountId, usageLogs.upstreamModel),
    loadCatalog().catch(() => new Map<string, CatalogInfo>()),
    getCatalogQuirks().catch(() => []),
  ]);
  const accById = new Map(accs.map((a) => [a.id, a]));
  const provById = new Map(provs.map((p) => [p.id, p]));
  const record = new Map<string, { ok: number; total: number }>(); // providerId:model
  for (const s of stats) {
    const a = s.accountId == null ? undefined : accById.get(s.accountId);
    if (!a || !s.model) continue;
    const k = `${a.providerId}:${s.model}`;
    const r = record.get(k) ?? { ok: 0, total: 0 };
    r.ok += s.ok;
    r.total += s.total;
    record.set(k, r);
  }

  const seen = new Map<string, Omit<RankedModel, "score" | "rank">>();
  for (const r of rows) {
    const a = accById.get(r.accountId);
    const p = a ? provById.get(a.providerId) : undefined;
    if (!a || !p || !a.enabled || !p.enabled || !r.available || r.testStatus === "fail" || NON_CHAT.test(r.model) || NICHE.test(r.model)) continue;
    const free = r.free ?? a.planKind === "free";
    if (!accessAllows(a.modelAccess, free)) continue;
    const key = `${p.id}:${r.model}`;
    const status = r.testStatus === "ok" ? "ok" : "untested";
    const rec = record.get(key);
    const prev = seen.get(key);
    // one entry per provider and model: on if any key has it on, tested if any key passed
    const entry = {
      providerId: p.id,
      providerName: p.name,
      model: r.model,
      name: `${p.name}/${r.model}`,
      free,
      enabled: r.enabled || !!prev?.enabled,
      status: status === "ok" || prev?.status === "ok" ? ("ok" as const) : ("untested" as const),
      intelligence: intelligenceOf(r.model),
      speed: speedOf(r.testMs ?? null),
      reliability: reliabilityOf(rec?.ok ?? 0, rec?.total ?? 0, status === "ok" || prev?.status === "ok"),
      contextWindow: Math.max(r.contextWindow ?? 0, prev?.contextWindow ?? 0) || null,
      vision: VISION.test(r.model),
      tools: !NO_TOOLS.test(r.model),
      rpm: Math.max(a.rpm ?? 0, prev?.rpm ?? 0) || null,
      catalog: (() => {
        const platform = platformOf(p);
        return platform ? (catalog.get(catalogKey(platform, r.model)) ?? null) : null;
      })(),
      notes: (() => {
        const platform = platformOf(p);
        return platform ? quirks.filter((q) => q.platform === platform && (!q.modelId || q.modelId.toLowerCase() === r.model.toLowerCase())).map((q) => q.note) : [];
      })(),
    };
    seen.set(key, prev ? { ...entry, speed: Math.max(prev.speed, entry.speed) } : entry);
  }
  const [wi, ws, wr] = st === "custom" ? customWeights((await getRoutingSettings()).customWeights) : WEIGHTS[st];
  const scored = [...seen.values()].map((m) => ({ ...m, score: clamp(m.intelligence * wi + m.speed * ws + m.reliability * wr), rank: 0 }));
  const ordered = st === "manual" ? applyManualOrder(rankBy(scored), await getManualOrder()) : rankBy(scored);
  return ordered.map((m, i) => ({ ...m, rank: i + 1 }));
}

/**
 * Put the best switched-on, tested models into the route called "auto", in ranked order. Never empties the route, and
 * leaves a route of that name alone when you made it yourself or the strategy is "manual".
 */
export async function applyRanking(): Promise<number> {
  const strategy = await getRankStrategy();
  if (strategy === "manual") return 0;
  const [existing] = await db.select().from(routes).where(eq(routes.alias, "auto"));
  if (existing && !existing.auto) return 0;
  const all = (await rankedModels(strategy)).filter((m) => m.enabled);
  // Tested models lead. While there are only a few, untested ones follow, so "auto" works right after a key is added
  // (a failing one just falls through to the next) and gets re-ordered once their tests finish.
  const tested = all.filter((m) => m.status === "ok");
  const ranked = tested.length >= MIN_TESTED ? tested : [...tested, ...all.filter((m) => m.status !== "ok")];
  if (!ranked.length) return 0;
  // balanced also spreads across providers, so one provider's limit cannot take the whole list down
  const order = strategy === "balanced" ? spread(ranked, MAX_IN_ROUTE) : ranked.slice(0, MAX_IN_ROUTE);
  const route = existing ?? (await db.insert(routes).values({ alias: "auto", strategy: "priority", auto: true }).returning())[0]!;
  if (route.strategy !== "priority") await db.update(routes).set({ strategy: "priority" }).where(eq(routes.id, route.id));
  return replaceTargets(route.id, order.map((m) => ({ providerId: m.providerId, model: m.model })));
}

/** Switch a model on or off for every key that has it. */
export async function setModelEnabled(providerId: number, model: string, enabled: boolean) {
  const accIds = (await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.providerId, providerId))).map((a) => a.id);
  for (const id of accIds) await db.update(accountModels).set({ enabled, autoDisabled: false }).where(sql`${accountModels.accountId} = ${id} and ${accountModels.model} = ${model}`);
}
