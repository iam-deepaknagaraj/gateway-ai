import { createHash } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "../db/client.js";
import { accountModels, accounts, appSettings, providers as providersTable, routes, routeTargets } from "../db/schema.js";
import { accessAllows } from "../providers/types.js";
import { checkAccount, checkState } from "./model-check.js";
import { applyRanking } from "./ranking.js";
import { CATEGORIES, NON_CHAT, candidatePool, strength, suggestRoutes } from "./route-planner.js";

/**
 * "Automatic routes": keeps one route per chosen use case built from the models that passed a test, and rebuilds them when
 * that set of models changes (new models, failed checks, accounts added or switched off...). Only routes it created
 * (routes.auto) are ever changed; a route you make or edit yourself is yours.
 */
export interface AutoConfig {
  enabled: boolean;
  mode: "ai" | "heuristic";
  categories: string[];
  per: number;
  strategy: string;
  testNew: "off" | "free" | "all"; // test models that have never been tested, so new ones can join the routes
}
export interface AutoState {
  signature: string;
  builtAt: string | null;
  note: string | null;
  created: string[];
  updated: string[];
  removed: string[];
  kept: string[]; // aliases left alone because they are your own routes
  eligible: number;
}

const DEFAULT_CONFIG: AutoConfig = { enabled: true, mode: "ai", categories: ["best", "coding", "reasoning", "chat", "fast"], per: 5, strategy: "adaptive", testNew: "free" };
// Bump when the way routes are chosen changes, so existing automatic routes are rebuilt once.
const RULES = 6;
const EMPTY_STATE: AutoState = { signature: "", builtAt: null, note: null, created: [], updated: [], removed: [], kept: [], eligible: 0 };

async function read<T>(key: string, fallback: T): Promise<T> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, key));
  if (!row) return fallback;
  try {
    return { ...fallback, ...JSON.parse(row.value) };
  } catch {
    return fallback;
  }
}
async function write(key: string, v: unknown) {
  const value = JSON.stringify(v);
  await db.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
}
export const getAutoConfig = () => read("auto-routes", DEFAULT_CONFIG);
export const setAutoConfig = (c: AutoConfig) => write("auto-routes", c);
export const getAutoState = () => read("auto-routes-state", EMPTY_STATE);

export const autoStatus = { busy: false, step: "" };

// Rate-limited models are left untested and not asked again for a while, so automatic testing never eats a free quota.
const RETRY_LIMITED_MS = 6 * 3600_000;
const retryAfter = new Map<string, number>(); // "accountId:model" -> time

/**
 * Test up to `limit` models that are switched on but have never been tested (a small batch per pass, on purpose).
 * A rate-limit answer is not a verdict: the model stays untested and is tried again hours later.
 */
export async function testNewModels(scope: "free" | "all", limit = 10) {
  const accs = (await db.select().from(accounts).where(eq(accounts.enabled, true))).sort((a, b) => Number(b.id === newest) - Number(a.id === newest));
  let tested = 0;
  for (const a of accs) {
    if (tested >= limit) break;
    const rows = await db.select().from(accountModels).where(and(eq(accountModels.accountId, a.id), eq(accountModels.enabled, true), eq(accountModels.available, true), isNull(accountModels.testStatus)));
    const list = rows
      .filter((r) => {
        const free = r.free ?? a.planKind === "free";
        return !NON_CHAT.test(r.model) && accessAllows(a.modelAccess, free) && (scope === "all" || free) && (retryAfter.get(`${a.id}:${r.model}`) ?? 0) <= Date.now();
      })
      .sort((a, b) => strength(b.model) - strength(a.model)) // the ones most worth having in a route first
      .slice(0, limit - tested)
      .map((r) => r.model);
    if (!list.length) continue;
    autoStatus.step = `Testing ${list.length} new models on ${a.label}`;
    await checkAccount(a.id, { models: list, apply: false });
    tested += list.length;
    // apply verdicts for this batch only: failures switch off, rate limits stay "untested"
    for (const r of await db.select().from(accountModels).where(eq(accountModels.accountId, a.id))) {
      if (!list.includes(r.model) || r.testStatus !== "fail") continue;
      const limited = /rate.?limit|429|too many requests|quota/i.test(r.testError ?? "");
      if (limited) retryAfter.set(`${a.id}:${r.model}`, Date.now() + RETRY_LIMITED_MS);
      await db.update(accountModels).set(limited ? { testStatus: null, testError: null } : { enabled: false, autoDisabled: true }).where(eq(accountModels.id, r.id));
    }
  }
  return tested;
}

/**
 * Swap a route's models. Ranking can take a while (an AI call), and a provider may be deleted meanwhile, so the targets are
 * checked against the providers that exist right now. Returns how many were saved; 0 leaves the route as it was.
 */
export async function replaceTargets(routeId: number, targets: { providerId: number; model: string }[]): Promise<number> {
  const live = new Set((await db.select({ id: providersTable.id }).from(providersTable)).map((p) => p.id));
  const valid = targets.filter((t) => live.has(t.providerId));
  if (!valid.length) return 0; // never empty a working route
  await db.delete(routeTargets).where(eq(routeTargets.routeId, routeId));
  await db.insert(routeTargets).values(valid.map((t, i) => ({ routeId, providerId: t.providerId, upstreamModel: t.model, accountId: null, position: i })));
  return valid.length;
}

/** Rebuild the automatic routes if the tested models (or the settings) changed since last time, or when forced. */
export async function rebuildAutoRoutes(force = false): Promise<AutoState> {
  const cfg = await getAutoConfig();
  const state = await getAutoState();
  const pool = await candidatePool();
  const signature = createHash("sha1").update(JSON.stringify([RULES, pool.map((c) => c.key).sort(), cfg.mode, cfg.categories, cfg.per, cfg.strategy])).digest("hex");
  if (!force && signature === state.signature) return state;

  const next: AutoState = { ...EMPTY_STATE, signature, builtAt: new Date().toISOString(), eligible: pool.length };
  if (!pool.length) {
    // Nothing tested: keep whatever exists, and look again when that changes.
    next.note = "No tested models yet. Run “Sync & check models” on the Accounts page.";
    await write("auto-routes-state", next);
    return next;
  }
  autoStatus.step = cfg.mode === "ai" ? "Asking the AI to rank your models" : "Ranking your models";
  const suggestion = await suggestRoutes({ mode: cfg.mode, categories: cfg.categories, custom: [], per: cfg.per, tiers: ["all"], safetyNet: true });
  next.note = suggestion.note;

  const all = await db.select().from(routes);
  for (const cat of suggestion.categories) {
    if (!cat.targets.length) continue; // never empty a working route
    const existing = all.find((r) => r.alias === cat.alias);
    if (!existing) {
      const [row] = await db.insert(routes).values({ alias: cat.alias, strategy: cfg.strategy, auto: true }).returning();
      if (await replaceTargets(row.id, cat.targets)) next.created.push(cat.alias);
      else await db.delete(routes).where(eq(routes.id, row.id)); // every model it needed is gone: do not leave an empty route
    } else if (!existing.auto) {
      if (!next.kept.includes(cat.alias)) next.kept.push(cat.alias);
    } else {
      const now = await db.select().from(routeTargets).where(eq(routeTargets.routeId, existing.id)).orderBy(asc(routeTargets.position));
      const same = existing.strategy === cfg.strategy && now.length === cat.targets.length && now.every((t, i) => t.providerId === cat.targets[i].providerId && t.upstreamModel === cat.targets[i].model);
      if (same) continue;
      if (!(await replaceTargets(existing.id, cat.targets))) continue;
      await db.update(routes).set({ strategy: cfg.strategy }).where(eq(routes.id, existing.id));
      next.updated.push(cat.alias);
    }
  }
  // Use cases that were unticked lose their automatic route (never your own).
  const wanted = new Set(CATEGORIES.filter((c) => cfg.categories.includes(c.id)).map((c) => c.alias));
  for (const r of all.filter((r) => r.auto && r.alias !== "auto" && !wanted.has(r.alias))) {
    await db.delete(routes).where(eq(routes.id, r.id));
    next.removed.push(r.alias);
  }
  await write("auto-routes-state", next);
  return next;
}

export interface RerouteResult {
  alias: string;
  changed: boolean;
  added: string[];
  removed: string[];
  note: string;
}

const label = (t: { providerId: number; model: string }, names: Map<number, string>) => `${names.get(t.providerId) ?? "provider"}/${t.model}`;

/**
 * Re-rank one route on demand, whoever made it (clicking the button is the consent).
 * - A route named after a use case (best, coding, reasoning...) is rebuilt from today's tested models, like the automatic ones.
 * - Any other route keeps its own models: they are put in order of strength, and ones that no longer work are dropped.
 */
export async function rerouteRoute(routeId: number): Promise<RerouteResult | null> {
  const [route] = await db.select().from(routes).where(eq(routes.id, routeId));
  if (!route) return null;
  const names = new Map((await db.select().from(providersTable)).map((p) => [p.id, p.name]));
  const now = await db.select().from(routeTargets).where(eq(routeTargets.routeId, routeId)).orderBy(asc(routeTargets.position));
  const cat = CATEGORIES.find((c) => c.alias === route.alias);
  const cfg = await getAutoConfig();
  let next: { providerId: number; model: string }[];
  let note: string;
  if (cat) {
    const pool = await candidatePool();
    if (!pool.length) return { alias: route.alias, changed: false, added: [], removed: [], note: "No tested models yet. Run “Sync & check models” on the Accounts page first." };
    const suggestion = await suggestRoutes({ mode: cfg.mode, categories: [cat.id], custom: [], per: cfg.per, tiers: ["all"], safetyNet: true });
    next = suggestion.categories[0]?.targets ?? [];
    note = suggestion.note ?? "Rebuilt from your tested models.";
  } else {
    const working = new Set((await candidatePool({ testedOnly: false })).map((c) => c.key));
    next = now.filter((t) => working.has(`${t.providerId}:${t.upstreamModel}`)).map((t) => ({ providerId: t.providerId, model: t.upstreamModel })).sort((a, b) => strength(b.model) - strength(a.model));
    note = "Kept your models, put the strongest first and dropped any that no longer work.";
  }
  if (!next.length) return { alias: route.alias, changed: false, added: [], removed: [], note: "Nothing suitable was found, so the route was left as it is." };
  const before = new Map(now.map((t) => [`${t.providerId}:${t.upstreamModel}`, t]));
  const after = new Map(next.map((t) => [`${t.providerId}:${t.model}`, t]));
  const added = next.filter((t) => !before.has(`${t.providerId}:${t.model}`)).map((t) => label(t, names));
  const removed = now.filter((t) => !after.has(`${t.providerId}:${t.upstreamModel}`)).map((t) => label({ providerId: t.providerId, model: t.upstreamModel }, names));
  const same = now.length === next.length && now.every((t, i) => t.providerId === next[i].providerId && t.upstreamModel === next[i].model);
  if (same) return { alias: route.alias, changed: false, added: [], removed: [], note: "Already the best order. Nothing to change." };
  if (!(await replaceTargets(routeId, next))) return { alias: route.alias, changed: false, added: [], removed: [], note: "Those models are no longer available, so the route was left as it is." };
  return { alias: route.alias, changed: true, added, removed, note };
}

/** Re-rank every route: the automatic ones in one pass (one AI ranking), your own one by one. */
export async function rerouteAll(): Promise<RerouteResult[]> {
  const before = await db.select().from(routes);
  const mine = before.filter((r) => !r.auto);
  const out: RerouteResult[] = [];
  const stateBefore = await getAutoState();
  const state = await rebuildAutoRoutes(true);
  for (const alias of [...state.created, ...state.updated]) out.push({ alias, changed: true, added: [], removed: [], note: stateBefore.builtAt ? "Rebuilt from your tested models." : "Created." });
  for (const r of mine) {
    const res = await rerouteRoute(r.id);
    if (res) out.push(res);
  }
  return out;
}

const MIN_GAP_MS = 5 * 60_000; // an AI ranking costs tokens: not more often than this on its own

/** One pass: test what is new, then rebuild if the models changed. Safe to call at any time; overlapping calls are ignored. */
export async function autoRoutesTick(force = false, noWait = false) {
  if (autoStatus.busy) return false;
  const cfg = await getAutoConfig();
  if (!cfg.enabled || checkState.running) return false;
  autoStatus.busy = true;
  try {
    if (cfg.testNew !== "off") await testNewModels(cfg.testNew);
    const { builtAt: last, eligible } = await getAutoState();
    // no waiting while there are still no routes to speak of
    if (force || noWait || !last || !eligible || Date.now() - new Date(last).getTime() >= MIN_GAP_MS) await rebuildAutoRoutes(force);
    // the "auto" model follows the ranked list; a failure here must never stop the pass
    await applyRanking().catch((e) => console.warn("ranking failed:", e instanceof Error ? e.message : e));
    return true;
  } finally {
    autoStatus.busy = false;
    autoStatus.step = "";
  }
}

let newest: number | null = null; // its models are tested before anyone else's

/** Test and route a newly added account straight away, without making the request wait for it. */
export function kickAutoRoutes(accountId: number) {
  if (process.env.AUTO_ROUTES_ON_ADD === "0") return;
  newest = accountId;
  const fail = (e: unknown) => console.warn("automatic routes failed:", e instanceof Error ? e.message : e);
  const run = async (tries: number): Promise<void> => {
    const ran = await autoRoutesTick(false, true); // rebuilds only if the set of working models changed
    // another pass or a model check was in the way: try again shortly
    if (!ran && tries > 0 && (autoStatus.busy || checkState.running)) setTimeout(() => void run(tries - 1).catch(fail), 10_000).unref();
  };
  void run(30).catch(fail);
}
