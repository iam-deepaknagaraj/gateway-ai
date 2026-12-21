import { modelRecords } from "./model-record.js";
import { limitsFor, shortOfTokens } from "./model-limits.js";
import { and, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { accountModels, accounts, providers, routeTargets, routes, usageLogs } from "../db/schema.js";
import { disabledModels, modelAllowed } from "./model-access.js";
import { headroomOf, orderCandidates, type Strategy } from "./strategies.js";
import { isVisionModel, monthSpend } from "./limits.js";
import { banditActive, planWithBandit, strategyFor } from "./engine/index.js";
import { resolveRoutingChain, type Chain } from "./engine/chain.js";
import { summarizeExhaustion } from "./engine/loop.js";

type Account = typeof accounts.$inferSelect;
type Provider = typeof providers.$inferSelect;

export interface Candidate {
  account: Account;
  provider: Provider;
  upstreamModel: string;
  position: number;
  planKind: string;
  accountId: number;
  used24h: number;
  avgMs: number | null;
  cost: number | null;
  contextWindow: number | null;
  recent?: { total: number; ok: number; avgMs: number | null } | null;
  headroom?: number | null;
  agent?: string | null; // coding-agent test verdict
}

export type Resolved =
  | { ok: true; candidates: Candidate[]; strategy: Strategy }
  | { ok: false; status: number; message: string; retryInMs?: number }; // retryInMs: when a resting model is back

const rrCounters = new Map<string, number>();

/** Requests per account in the last minute / day (counts every upstream attempt). */
export async function usageFor(ids: number[]) {
  const out = new Map<number, { rpm: number; rpd: number; tpd: number }>();
  if (!ids.length) return out;
  const rows = await db
    .select({
      id: usageLogs.accountId,
      rpm: sql<number>`count(*) filter (where ${usageLogs.ts} > now() - interval '1 minute')::int`,
      rpd: sql<number>`count(*)::int`,
      tpd: sql<number>`coalesce(sum(coalesce(${usageLogs.tokensIn}, 0) + coalesce(${usageLogs.tokensOut}, 0)), 0)::float8`,
    })
    .from(usageLogs)
    .where(and(inArray(usageLogs.accountId, ids), gte(usageLogs.ts, sql`now() - interval '1 day'`)))
    .groupBy(usageLogs.accountId);
  for (const r of rows) if (r.id != null) out.set(r.id, { rpm: r.rpm, rpd: r.rpd, tpd: r.tpd });
  return out;
}

/** Turn a requested model (route alias or "provider/model") into ordered, eligible candidates. */
/** Average response time of each account's successful requests over the last day. */
async function avgLatency(ids: number[]) {
  const out = new Map<number, number>();
  if (!ids.length) return out;
  const rows = await db
    .select({ id: usageLogs.accountId, ms: sql<number>`avg(${usageLogs.latencyMs})::float` })
    .from(usageLogs)
    .where(and(inArray(usageLogs.accountId, ids), eq(usageLogs.status, 200), gte(usageLogs.ts, sql`now() - interval '1 day'`)))
    .groupBy(usageLogs.accountId);
  for (const r of rows) if (r.id != null) out.set(r.id, r.ms);
  return out;
}

/** Average time until the first words of a streamed answer, per account and model, over the last six hours. */
async function avgFirstWords(ids: number[]) {
  const out = new Map<string, number>();
  if (!ids.length) return out;
  const rows = await db
    .select({ id: usageLogs.accountId, model: usageLogs.upstreamModel, ms: sql<number>`avg(${usageLogs.ttftMs})::float` })
    .from(usageLogs)
    .where(and(inArray(usageLogs.accountId, ids), eq(usageLogs.status, 200), isNotNull(usageLogs.ttftMs), gte(usageLogs.ts, sql`now() - interval '6 hours'`)))
    .groupBy(usageLogs.accountId, usageLogs.upstreamModel);
  for (const r of rows) if (r.id != null && r.model) out.set(`${r.id}:${r.model}`, r.ms);
  return out;
}

export const BORROWED = 100_000; // position of models lined up behind a route's own
/** AI Horde serves text only, whatever the model is called; OCR, translation and robotics models aren't general assistants. */
const canSee = (provider: { name: string }, model: string) => provider.name !== "AI Horde" && !/ocr|translat|robotics|transcri|embed|rerank/i.test(model) && isVisionModel(model);

/** Enabled models that can see, as extra targets: ones that passed their test first, taking one per provider in turn. */
async function visionModels(accs: (typeof accounts.$inferSelect)[], provById: Map<number, typeof providers.$inferSelect>) {
  if (!accs.length) return [];
  const rows = await db.select().from(accountModels).where(inArray(accountModels.accountId, accs.map((a) => a.id)));
  const providerOf = new Map(accs.map((a) => [a.id, a.providerId]));
  const rank = (r: (typeof rows)[number]) => (r.testStatus === "ok" ? 0 : 1);
  const turn = new Map<number, number>();
  return rows
    .filter((r) => r.enabled && r.available && r.testStatus !== "fail" && r.free !== false)
    .filter((r) => {
      const p = provById.get(providerOf.get(r.accountId)!);
      return !!p && canSee(p, r.model);
    })
    .sort((a, b) => rank(a) - rank(b) || (a.testMs ?? 1e9) - (b.testMs ?? 1e9))
    .map((r) => {
      const providerId = providerOf.get(r.accountId)!;
      const n = turn.get(providerId) ?? 0;
      turn.set(providerId, n + 1);
      return { r, providerId, n };
    })
    .sort((a, b) => a.n - b.n)
    .slice(0, 12)
    .map(({ r, providerId }, i) => ({ providerId, upstreamModel: r.model, accountId: r.accountId, position: BORROWED + i }));
}

/** " The first one is back in N minutes.", from how long each resting account still has. */
function soonest(waitsMs: number[]) {
  const waits = waitsMs.filter((ms) => ms > 0);
  return waits.length ? Math.min(...waits) : undefined;
}

function backIn(waitsMs: number[]) {
  const waits = waitsMs.filter((ms) => ms > 0);
  if (!waits.length) return "";
  const soonest = Math.ceil(Math.min(...waits) / 1000);
  return ` The first one is back in ${soonest >= 90 ? `${Math.ceil(soonest / 60)} minutes` : `${soonest} seconds`}.`;
}

/** Requests above this many tokens may use other models of yours when a route's own can't take them. */
const LARGE_REQUEST = 8000;
const NOT_CHAT = /transcri|translat|robotics|ocr|guard|embed|rerank|whisper|tts|audio|image|live/i;

/** Your other tested, free models with room for a request this size, one provider after another, quickest first. */
async function roomyModels(accs: (typeof accounts.$inferSelect)[], provById: Map<number, typeof providers.$inferSelect>, tokens: number) {
  if (!accs.length) return [];
  const rows = await db.select().from(accountModels).where(inArray(accountModels.accountId, accs.map((a) => a.id)));
  const accById = new Map(accs.map((a) => [a.id, a]));
  const turn = new Map<number, number>();
  return rows
    .filter((r) => r.enabled && r.available && r.testStatus === "ok" && (r.contextWindow ?? 0) >= tokens && !NOT_CHAT.test(r.model))
    .filter((r) => {
      const a = accById.get(r.accountId)!;
      return provById.has(a.providerId) && (r.free === true || (r.free == null && a.planKind === "free"));
    })
    .sort((a, b) => (a.testMs ?? 1e9) - (b.testMs ?? 1e9))
    .map((r) => {
      const providerId = accById.get(r.accountId)!.providerId;
      const n = turn.get(providerId) ?? 0;
      turn.set(providerId, n + 1);
      return { r, providerId, n };
    })
    .sort((a, b) => a.n - b.n)
    .slice(0, 12)
    .map(({ r, providerId }, i) => ({ providerId, upstreamModel: r.model, accountId: r.accountId, position: BORROWED + i }));
}

export async function resolve(model: string, opts: { vision?: boolean; tokens?: number; prefer?: string; tools?: boolean; peek?: boolean; task?: string; decision?: "smartest" | "fastest" | "balanced" | "reliable" } = {}): Promise<Resolved> {
  const [provs, accs, routeRows] = await Promise.all([
    db.select().from(providers).where(eq(providers.enabled, true)),
    db.select().from(accounts).where(eq(accounts.enabled, true)),
    db.select().from(routes).where(eq(routes.enabled, true)),
  ]);
  const provById = new Map(provs.map((p) => [p.id, p]));

  let strategy: Strategy = "priority";
  let targets: { providerId: number; upstreamModel: string; accountId: number | null; position: number }[];
  let rrKey = `direct:${model.toLowerCase()}`;
  const bandit = await banditActive(); // the engine chosen in Settings; "classic" (the default) never reaches the new code below
  let chain: Chain | null = null;

  const route = routeRows.find((r) => r.alias.toLowerCase() === model.toLowerCase());
  if (route) {
    strategy = route.strategy as Strategy;
    rrKey = `route:${route.id}`;
    targets = await db.select().from(routeTargets).where(eq(routeTargets.routeId, route.id)).orderBy(routeTargets.position);
    if (!targets.length) return { ok: false, status: 503, message: `Route "${route.alias}" has no targets` };
  } else if (bandit && (chain = await resolveRoutingChain(model))) {
    strategy = chain.strategy as unknown as Strategy; // shown in the plan; the bandit engine reads chain.strategy itself
    rrKey = `chain:${chain.source}:${chain.name}`;
    targets = chain.targets;
    // `auto:smart` and friends with no profile or fallback chain set: use the ranked "auto" list, ordered by that strategy
    if (!targets.length && chain.source === "fallback") {
      const auto = routeRows.find((r) => r.alias.toLowerCase() === "auto");
      if (auto) targets = await db.select().from(routeTargets).where(eq(routeTargets.routeId, auto.id)).orderBy(routeTargets.position);
    }
    if (!targets.length) return { ok: false, status: 503, message: chain.source === "group" ? `The group "${chain.name}" has no usable models` : `No models are set up for "${model}". Add some under Fallback chain or Profiles.` };
  } else {
    const slash = model.indexOf("/");
    if (slash < 1) return { ok: false, status: 400, message: 'model must be a route alias or "<provider>/<model>"' };
    const prov = provs.find((p) => p.name.toLowerCase() === model.slice(0, slash).toLowerCase());
    if (!prov) return { ok: false, status: 404, message: `Unknown provider or route "${model.slice(0, slash)}"` };
    targets = [{ providerId: prov.id, upstreamModel: model.slice(slash + 1), accountId: null, position: 0 }];
  }
  // A route may hold few or no models that can see, so for images the others you have are lined up behind its own.
  if (opts.vision && route) targets = [...targets, ...(await visionModels(accs, provById))];
  // Likewise for a large request (an agent's long conversation), which a route's few big models may not be able to take.
  else if (route && (opts.tokens ?? 0) > LARGE_REQUEST) targets = [...targets, ...(await roomyModels(accs, provById, opts.tokens!))];

  const now = Date.now();
  const raw: Omit<Candidate, "used24h" | "avgMs" | "cost" | "contextWindow" | "recent">[] = [];
  const seen = new Set<string>();
  for (const t of targets) {
    const provider = provById.get(t.providerId);
    if (!provider) continue;
    for (const account of accs) {
      if (account.providerId !== t.providerId) continue;
      if (t.accountId != null && account.id !== t.accountId) continue;
      const key = `${account.id}:${t.upstreamModel}`;
      if (seen.has(key)) continue;
      seen.add(key);
      raw.push({ account, provider, upstreamModel: t.upstreamModel, position: t.position, planKind: account.planKind, accountId: account.id });
    }
  }
  if (!raw.length) return { ok: false, status: 503, message: `No enabled account for "${model}"` };

  // Per-account "free only / paid only" setting (accounts set to "any" skip this without any network call).
  // ...and the per-model on/off switches from the account's synced model list.
  const off = await disabledModels(raw.map((c) => c.accountId));
  const switchedOn = raw.filter((c) => !off.has(`${c.accountId}:${c.upstreamModel}`));
  const allowedFlags = await Promise.all(switchedOn.map((c) => modelAllowed(c.account, c.provider, c.upstreamModel)));
  const allowed = switchedOn.filter((_, i) => allowedFlags[i]);
  if (!allowed.length) {
    const why = switchedOn.length === 0 ? "it is switched off on every matching account" : `every matching account is limited to ${raw[0].account.modelAccess} models and this one doesn't qualify`;
    return { ok: false, status: 403, message: `No account is allowed to serve "${model}": ${why}` };
  }

  const usage = await usageFor(allowed.map((r) => r.accountId));
  // Accounts with a monthly budget stop being used once this month's estimated spend reaches it.
  const spend = allowed.some((c) => c.account.monthlyBudgetUsd != null) ? await monthSpend() : new Map<number, number>();
  const withinBudget = allowed.filter((c) => c.account.monthlyBudgetUsd == null || (spend.get(c.accountId) ?? 0) < c.account.monthlyBudgetUsd);
  if (!withinBudget.length) return { ok: false, status: 429, message: `Every account for "${model}" has used its monthly budget` };
  const limits = await limitsFor([...new Set(withinBudget.map((c) => c.accountId))]);
  const restsUntil = (c: (typeof withinBudget)[number]) => Math.max(c.account.cooldownUntil?.getTime() ?? 0, limits.get(`${c.accountId}:${c.upstreamModel}`)?.cooldownUntil?.getTime() ?? 0);
  let eligible = withinBudget
    .filter((c) => restsUntil(c) <= now)
    .filter((c) => {
      const u = usage.get(c.accountId) ?? { rpm: 0, rpd: 0, tpd: 0 };
      return (c.account.rpm == null || u.rpm < c.account.rpm) && (c.account.rpd == null || u.rpd < c.account.rpd) && (c.account.tpd == null || u.tpd < c.account.tpd);
    })
    .map((c) => ({ ...c, used24h: usage.get(c.accountId)?.rpd ?? 0, avgMs: null as number | null, cost: null as number | null, contextWindow: null as number | null, recent: null as Candidate["recent"] }));
  if (!eligible.length) {
    // say when it is worth trying again
    const rests = withinBudget.map((c) => restsUntil(c) - now);
    return { ok: false, status: 429, message: `All accounts for "${model}" are cooling down or over their limits.${backIn(rests)}`, retryInMs: soonest(rests) };
  }

  // Skip models whose own token allowance can't take this request. Our size is an estimate, so if that would leave
  // nothing to try, they are all tried and the provider decides.
  if (opts.tokens) {
    const roomy = eligible.filter((c) => !shortOfTokens(limits.get(`${c.accountId}:${c.upstreamModel}`), opts.tokens!, now));
    if (roomy.length) eligible = roomy;
  }

  // Facts about each model: its context size, price and last test time. Used to rank and to skip models too small for the prompt.
  const ids = [...new Set(eligible.map((c) => c.accountId))];
  const [latency, firstWords, records, infoRows] = await Promise.all([avgLatency(ids), avgFirstWords(ids), modelRecords(ids), db.select().from(accountModels).where(inArray(accountModels.accountId, ids))]);
  const info = new Map(infoRows.map((r) => [`${r.accountId}:${r.model}`, r]));
  for (const c of eligible) {
    const m = info.get(`${c.accountId}:${c.upstreamModel}`);
    c.contextWindow = m?.contextWindow ?? null;
    c.recent = records.get(`${c.accountId}:${c.upstreamModel}`) ?? null;
    // how soon it starts answering is what you feel, so that is what "fastest" ranks by when it is known
    c.avgMs = firstWords.get(`${c.accountId}:${c.upstreamModel}`) ?? latency.get(c.accountId) ?? m?.testMs ?? null;
    c.agent = m?.agentStatus ?? null;
    c.cost = m?.free === true || (m?.priceIn == null && m?.priceOut == null && c.planKind === "free") ? 0 : m?.priceIn != null && m?.priceOut != null ? (3 * m.priceIn + m.priceOut) / 4 : null;
  }
  // A prompt too long for a model's context window would only fail there, so those models are skipped (unknown sizes are kept).
  let fitting = eligible;
  if (opts.tokens) {
    fitting = eligible.filter((c) => c.contextWindow == null || c.contextWindow >= opts.tokens!);
    if (!fitting.length) {
      // A large enough model that is only resting or over its limit will be back: say that, not that the prompt is too long.
      const out = withinBudget.filter((c) => !eligible.some((e) => e.accountId === c.accountId && e.upstreamModel === c.upstreamModel));
      const known = out.length ? await db.select().from(accountModels).where(inArray(accountModels.accountId, out.map((c) => c.accountId))) : [];
      const roomy = out.filter((c) => !shortOfTokens(limits.get(`${c.accountId}:${c.upstreamModel}`), opts.tokens!, now) && (known.find((r) => r.accountId === c.accountId && r.model === c.upstreamModel)?.contextWindow ?? Infinity) >= opts.tokens!);
      if (roomy.length) {
        const rests = roomy.map((c) => restsUntil(c) - now);
        return { ok: false, status: 429, message: `The models for "${model}" that can take this request (about ${opts.tokens.toLocaleString()} tokens) are cooling down or over their limits.${backIn(rests)}`, retryInMs: soonest(rests) };
      }
      const biggest = Math.max(...eligible.map((c) => c.contextWindow ?? 0));
      return { ok: false, status: 400, message: `This request needs about ${opts.tokens.toLocaleString()} tokens, more than any model for "${model}" can take (the largest is ${biggest.toLocaleString()}). Shorten the conversation or add a model with a longer context.` };
    }
  }

  for (const c of fitting) {
    const u = usage.get(c.accountId) ?? { rpm: 0, rpd: 0, tpd: 0 };
    c.headroom = headroomOf({ ...u, spent: spend.get(c.accountId) }, { rpm: c.account.rpm, rpd: c.account.rpd, tpd: c.account.tpd, budget: c.account.monthlyBudgetUsd });
  }

  const cursor = rrCounters.get(rrKey) ?? 0;
  if (!opts.peek) rrCounters.set(rrKey, cursor + 1);
  let ordered: Candidate[];
  if (bandit) {
    const plan = await planWithBandit(fitting, { strategy: chain ? chain.strategy : strategyFor(strategy), request: { tokens: opts.tokens ?? 0, tools: !!opts.tools, vision: opts.vision, task: opts.task, decision: opts.decision }, matchTier: chain?.matchTier, cursor, now });
    if (!plan.ok) return { ok: false, status: 429, message: summarizeExhaustion(plan.diagnostics), retryInMs: plan.retryInMs };
    ordered = plan.candidates;
  } else ordered = orderCandidates(fitting, strategy, cursor);
  // An agent needs models that can call tools properly: ones that passed the test first, failed ones only if nothing else.
  if (opts.tools && route) {
    const rank = (c: Candidate) => (c.agent === "ok" ? 0 : 1);
    const able = ordered.filter((c) => c.agent !== "fail");
    ordered = [...(able.length ? able : ordered)].sort((a, b) => rank(a) - rank(b));
  }
  // Borrowed models only ever follow the route's own.
  ordered = [...ordered.filter((c) => c.position < BORROWED), ...ordered.filter((c) => c.position >= BORROWED).sort((a, b) => a.position - b.position)];
  // A request with images only goes to models that can see (a blind one would answer as if nothing was attached).
  // Routes only: a direct provider/model is the caller's choice. With no such model at all, the route runs as usual.
  if (opts.vision && route) {
    const sighted = ordered.filter((c) => canSee(c.provider, c.upstreamModel));
    if (sighted.length) ordered = sighted;
  }
  // The model already working on this conversation goes first, if it is still usable (and can see, when there are images).
  const at = opts.prefer ? ordered.findIndex((c) => `${c.accountId}:${c.upstreamModel}` === opts.prefer) : -1;
  if (at > 0 && (!opts.vision || !route || canSee(ordered[at].provider, ordered[at].upstreamModel))) {
    // A borrowed model that stepped in only goes ahead of other borrowed ones: the route's own take over again once they are back.
    const to = ordered[at].position < BORROWED ? 0 : ordered.findIndex((c) => c.position >= BORROWED);
    ordered = [...ordered.slice(0, to), ordered[at], ...ordered.slice(to, at), ...ordered.slice(at + 1)];
  }
  return { ok: true, strategy, candidates: ordered };
}

export async function listRouteAliases() {
  return (await db.select().from(routes).where(eq(routes.enabled, true))).map((r) => r.alias);
}
