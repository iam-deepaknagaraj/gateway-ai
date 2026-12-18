import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db/client.js";
import { accountModels, accounts, providers as providersTable, routeTargets } from "../db/schema.js";
import { accessAllows } from "../providers/types.js";
import { checkState, checkAccount } from "./model-check.js";
import { applyRanking } from "./ranking.js";
import { NON_CHAT, strength } from "./route-planner.js";

/**
 * Keeps the gateway's model list current: tests models that have never been tested (so new ones can join the ranking) and
 * then re-applies the ranking to the "auto" route. What is ranked and how is in ranking.ts.
 */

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

/** One pass: test the free models that are new, then put the ranking into the auto route. Overlapping calls are ignored. */
export async function autoRoutesTick(limit = 10) {
  if (autoStatus.busy || checkState.running) return false;
  autoStatus.busy = true;
  try {
    await testNewModels("free", limit);
    // a failure here must never stop the pass
    await applyRanking().catch((e) => console.warn("ranking failed:", e instanceof Error ? e.message : e));
    return true;
  } finally {
    autoStatus.busy = false;
    autoStatus.step = "";
  }
}

/** "Test now": forget the rate-limit waits and run a bigger pass in the background. Returns false if one is already running. */
export function testNow() {
  if (autoStatus.busy || checkState.running) return false;
  retryAfter.clear();
  void autoRoutesTick(40).catch((e) => console.warn("testing failed:", e instanceof Error ? e.message : e));
  return true;
}

let newest: number | null = null; // its models are tested before anyone else's

/** Test and route a newly added account straight away, without making the request wait for it. */
export function kickAutoRoutes(accountId: number) {
  if (process.env.AUTO_ROUTES_ON_ADD === "0") return;
  newest = accountId;
  const fail = (e: unknown) => console.warn("automatic routes failed:", e instanceof Error ? e.message : e);
  const run = async (tries: number): Promise<void> => {
    const ran = await autoRoutesTick();
    // another pass or a model check was in the way: try again shortly
    if (!ran && tries > 0 && (autoStatus.busy || checkState.running)) setTimeout(() => void run(tries - 1).catch(fail), 10_000).unref();
  };
  void run(30).catch(fail);
}
