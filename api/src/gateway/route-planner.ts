import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { accountModels, accounts, providers } from "../db/schema.js";
import { decrypt } from "../lib/crypto.js";
import { getAdapter } from "../providers/registry.js";
import { accessAllows } from "../providers/types.js";

export interface Category {
  id: string;
  alias: string;
  label: string;
  description: string;
}

/** Built-in use cases. Users can add their own (alias + a sentence) and the AI judge handles those too. */
export const CATEGORIES: Category[] = [
  { id: "best", alias: "best", label: "Best overall", description: "The most capable general models available, for hard or important requests" },
  { id: "coding", alias: "coding", label: "Coding", description: "Writing, reviewing, debugging and explaining code; agentic coding and tool use" },
  { id: "reasoning", alias: "reasoning", label: "Reasoning", description: "Step-by-step thinking: math, logic, planning, analysis, hard problems" },
  { id: "chat", alias: "chat", label: "Chat", description: "Everyday conversation, writing, summarising, Q&A; good quality at a sensible speed" },
  { id: "fast", alias: "fast", label: "Fast and cheap", description: "Small, low-latency models for simple or high-volume tasks" },
  { id: "vision", alias: "vision", label: "Vision", description: "Models that can understand images as input" },
  { id: "long-context", alias: "long-context", label: "Long context", description: "Models with very large context windows, for long documents and big codebases" },
  { id: "multilingual", alias: "multilingual", label: "Multilingual", description: "Strong in many languages, translation and non-English writing" },
];

export interface Candidate {
  key: string; // providerId:model
  providerId: number;
  providerName: string;
  accountId: number;
  accountLabel: string;
  model: string;
  free: boolean;
  tested: boolean; // last test passed
  testMs?: number | null; // how long the last test answer took
}

export const NON_CHAT = /embed|whisper|tts|rerank|image|flux|stable|diffusion|audio|moderat|guard|transcri|speech|dall|sdxl|midjourney|ocr|translat|reward|safety|parse|detector|:batch$/i;

/**
 * The models routes may use: switched on, available, inside the account's free/paid setting, from enabled accounts, and
 * (by default) only ones whose last test passed, so an auto-built route never starts with a model nobody has seen work.
 */
export async function candidatePool(opts: { testedOnly?: boolean } = {}): Promise<Candidate[]> {
  const testedOnly = opts.testedOnly ?? true;
  const [accs, provs, rows] = await Promise.all([db.select().from(accounts), db.select().from(providers), db.select().from(accountModels)]);
  const accById = new Map(accs.map((a) => [a.id, a]));
  const provById = new Map(provs.map((p) => [p.id, p]));
  const seen = new Map<string, Candidate>();
  for (const r of rows) {
    const a = accById.get(r.accountId);
    const p = a ? provById.get(a.providerId) : undefined;
    if (!a || !p || !a.enabled || !p.enabled || !r.enabled || !r.available || r.testStatus === "fail" || (testedOnly && r.testStatus !== "ok") || NON_CHAT.test(r.model)) continue;
    const free = r.free ?? a.planKind === "free";
    if (!accessAllows(a.modelAccess, free)) continue;
    const key = `${p.id}:${r.model}`;
    const prev = seen.get(key);
    if (prev && (prev.tested || r.testStatus !== "ok")) continue; // keep one entry per provider+model, preferring a tested one
    seen.set(key, { key, providerId: p.id, providerName: p.name, accountId: a.id, accountLabel: a.label, model: r.model, free, tested: r.testStatus === "ok", testMs: r.testMs ?? null });
  }
  return [...seen.values()];
}

/* ───────── heuristic scoring (used on its own, to pre-trim, and as the fallback) ───────── */

const sizeB = (m: string) => {
  const hit = m.toLowerCase().match(/(\d+(?:\.\d+)?)\s*b(?![a-z])/);
  return hit ? Number(hit[1]) : null;
};
const has = (m: string, re: RegExp) => re.test(m.toLowerCase());

/** A small model by its name. Whole words only: "gemini" is not "mini". */
export const isSmall = (model: string) => has(model, /(^|[-_/:. ])(mini|nano|small|lite|tiny|micro|xs|instant)(?![a-z])|(^|[-_/: ])[1-8](\.\d+)?b(?![a-z])|e[24]b/);

/** Rough general strength: bigger / flagship / newer scores higher. */
export function strength(model: string): number {
  const m = model.toLowerCase();
  let s = 50;
  const b = sizeB(m);
  if (b) s += Math.min(40, Math.log2(b + 1) * 5);
  if (has(m, /opus|ultra|pro\b|max|large|plus|sonnet|405b|maverick|flagship|gpt-?5|gpt-?4\.1(?!-)|o3|o4|r1|k2|glm-?[45]|qwen3?-?(235|max)|gemini-[2-9]|claude/)) s += 18;
  if (isSmall(m) || has(m, /flash|haiku/)) s -= 14;
  const ver = m.match(/(?:v|gpt-?|gemini-?|claude-?|llama-?|qwen-?|glm-?|gemma-?)(\d+(?:\.\d+)?)/);
  if (ver) s += Math.min(12, Number(ver[1]) * 1.5);
  if (has(m, /preview|experimental|beta/)) s -= 2;
  return s;
}

const SCORERS: Record<string, (m: string) => number> = {
  best: (m) => strength(m),
  coding: (m) => (has(m, /cod(e|er|ex|estral)|devstral|starcoder|swe/) && !isSmall(m) ? 100 + strength(m) / 2 : strength(m) * 0.6),
  reasoning: (m) => (has(m, /r1|o1|o3|o4|reason|think|qwq|magistral|gpt-oss|deepseek-v|k2-thinking|glm-?[45]/) ? 100 + strength(m) / 2 : strength(m) * 0.55),
  chat: (m) => strength(m) * (has(m, /cod(e|er)|embed|vision|-vl/) ? 0.6 : 1) - (has(m, /nano|tiny|1b|3b/) ? 10 : 0),
  fast: (m) => (has(m, /flash|lite|mini|nano|small|haiku|instant|8b|7b|3b|4b|1b|turbo/) ? 100 - Math.min(40, (sizeB(m) ?? 20) / 2) + strength(m) / 10 : 20),
  vision: (m) => (has(m, /vision|-vl|vl-|llava|pixtral|gemma-?[34]|gemini|gpt-?4o|gpt-?4\.1|gpt-?5|claude|omni|multimodal|maverick|scout|-v\d?$/) ? 90 + strength(m) / 4 : 0),
  "long-context": (m) => (has(m, /gemini|1m|128k|200k|long|maverick|scout|gpt-?4\.1|claude|kimi|glm-?[45]|qwen.*(plus|max|long)/) ? 85 + strength(m) / 4 : 10),
  multilingual: (m) => (has(m, /qwen|gemma|aya|command|mistral|llama-?[34]|gemini|gpt|claude|glm|kimi|bloom/) ? 70 + strength(m) / 4 : 20),
};
const scoreFor = (cat: string, model: string) => (SCORERS[cat] ?? SCORERS.chat)(model);

export function heuristicRank(pool: Candidate[], cat: string, n: number): Candidate[] {
  const min = cat === "vision" || cat === "long-context" ? 1 : 0;
  return pool
    .map((c) => ({ c, s: scoreFor(cat, c.model) }))
    .filter((x) => x.s >= min && (cat !== "vision" || x.s > 0))
    .sort((a, b) => b.s - a.s || Number(b.c.tested) - Number(a.c.tested))
    .slice(0, n)
    .map((x) => x.c);
}

/* ───────── spreading a route across providers ───────── */

// Volunteer-run pools take only short prompts and queue requests: fine as a last resort, not for coding agents.
const LAST_RESORT = /ai ?horde/i;

/**
 * A route is only as reliable as the accounts behind it: if every model is on one account, one rate limit takes the whole
 * route down. So take one model per provider first (best ranked first), then a second round, and put volunteer pools last.
 */
export function spread<T extends { providerName: string; providerId: number; model: string }>(ranked: T[], n: number): T[] {
  const unique = [...new Map(ranked.map((c) => [`${c.providerId}:${c.model}`, c])).values()];
  const main = unique.filter((c) => !LAST_RESORT.test(c.providerName));
  const rest = unique.filter((c) => LAST_RESORT.test(c.providerName));
  const taken = new Map<number, number>();
  // round = how many better-ranked models the same provider already has; the sort keeps rank order inside a round
  const byRound = main.map((c) => {
    const round = taken.get(c.providerId) ?? 0;
    taken.set(c.providerId, round + 1);
    return { c, round };
  }).sort((a, b) => a.round - b.round);
  return [...byRound.map((x) => x.c), ...rest].slice(0, n);
}

/* ───────── AI judge ───────── */

const MAX_POOL = 220;

function trimPool(pool: Candidate[], cats: string[]): Candidate[] {
  if (pool.length <= MAX_POOL) return pool;
  const keep = new Map<string, Candidate>();
  const per = Math.ceil(MAX_POOL / Math.max(1, cats.length));
  for (const cat of cats) for (const c of heuristicRank(pool, SCORERS[cat] ? cat : "best", per)) keep.set(c.key, c);
  return [...keep.values()].slice(0, MAX_POOL);
}

/** How long each model took to act as judge, so a slow one is not picked again. In memory: it is learned again after a restart. */
const judgeMs = new Map<string, number>();
export const rememberJudge = (c: Pick<Candidate, "providerId" | "model">, ms: number) => void judgeMs.set(`${c.providerId}:${c.model}`, ms);

// Models that think at length, or are so large they answer slowly. Good at many things, bad choices for a quick ranking.
const SLOW_BY_NAME = /thinking|reason|(^|[-_/:. ])(r1|o1|o3|o4)(?![a-z0-9])|ultra|k2|\d{3}b/i;
const UNKNOWN_MS = 8000;
const JUDGE_CAP = 78; // past this a bigger name adds little to a ranking task but a lot of waiting

/**
 * Models to act as the judge, best first. Ranking a list of model names needs a capable model, not the biggest one, so
 * strength counts only up to a point and is divided by how long the model usually takes: measured when known (its last
 * test or last time as judge), otherwise guessed from its name. A model that passed a test comes before one that never did.
 */
export function judgeOrder(pool: Candidate[], ms: Map<string, number> = new Map()): Candidate[] {
  const wait = (c: Candidate) => judgeMs.get(c.key) ?? ms.get(c.key) ?? c.testMs ?? (SLOW_BY_NAME.test(c.model) ? 4 * UNKNOWN_MS : UNKNOWN_MS);
  const score = (c: Candidate) => Math.min(strength(c.model), JUDGE_CAP) / (1 + wait(c) / 4000);
  return [...pool].sort((a, b) => Number(b.tested) - Number(a.tested) || score(b) - score(a));
}

const JUDGE_SECONDS = 30; // a judge that has not answered by then is left for the next one
const JUDGES_TRIED = 3;

function parseJson(text: string): any {
  const t = text.replace(/```(?:json)?/gi, "").trim();
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start < 0 || end < start) return null;
  try {
    return JSON.parse(t.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function askJudge(judge: Candidate, pool: Candidate[], cats: Category[], per: number): Promise<Record<string, number[]> | null> {
  const [acc] = await db.select().from(accounts).where(eq(accounts.id, judge.accountId));
  const [prov] = await db.select().from(providers).where(eq(providers.id, judge.providerId));
  if (!acc || !prov) return null;
  const list = pool.map((c, i) => `${i}|${c.model}|${c.providerName}|${c.free ? "free" : "paid"}`).join("\n");
  const catText = cats.map((c) => `- ${c.id}: ${c.description}`).join("\n");
  const prompt = `You are an expert on large language models. A gateway has these models available (index|model id|provider|free or paid):

${list}

Rank the best models for each use case. For each category choose up to ${per} models, best first, using what you know about each model family, its size and its strengths. Prefer a mix of providers so there is a fallback if one is down. Only use indexes from the list above and never invent models. Leave a category empty if nothing suits it. For best, coding and reasoning never put a very small model above a large one.

Categories:
${catText}

Reply with JSON only, no commentary, in exactly this shape: {"categories":{"<category id>":[<index>,<index>]}}`;
  const res = await getAdapter(prov.type).chat({
    baseUrl: prov.baseUrl,
    apiKey: decrypt(acc.encryptedCredential),
    auth: acc.authMethod,
    model: judge.model,
    body: { messages: [{ role: "user", content: prompt }], stream: false, temperature: 0, max_tokens: 4000 },
    signal: AbortSignal.timeout(JUDGE_SECONDS * 1000),
  });
  if (!res.ok) return null;
  const j: any = await res.json().catch(() => null);
  const parsed = parseJson(String(j?.choices?.[0]?.message?.content ?? ""));
  const out = parsed?.categories;
  if (!out || typeof out !== "object") return null;
  const clean: Record<string, number[]> = {};
  for (const c of cats) {
    const arr = Array.isArray(out[c.id]) ? out[c.id] : [];
    clean[c.id] = [...new Set(arr.map(Number).filter((i: number) => Number.isInteger(i) && i >= 0 && i < pool.length))].slice(0, per) as number[];
  }
  // the judge doesn't always manage that last rule, so it is applied here too
  for (const id of ["best", "coding", "reasoning"]) clean[id]?.sort((a, b) => Number(isSmall(pool[a].model)) - Number(isSmall(pool[b].model)));
  return clean;
}

export interface Suggestion {
  mode: "ai" | "heuristic";
  judge: { model: string; providerName: string; accountLabel: string } | null;
  note: string | null;
  poolSize: number;
  categories: { id: string; alias: string; label: string; description: string; targets: { providerId: number; providerName: string; model: string; free: boolean; tested: boolean }[] }[];
}

export const TIERS = ["all", "high", "medium", "low"] as const;
export type Tier = (typeof TIERS)[number];

const TIER_HINT: Record<Exclude<Tier, "all">, string> = {
  high: "HIGH tier: only the strongest, most capable flagship models for this",
  medium: "MEDIUM tier: capable mid-sized models, a balance of quality, speed and cost for this",
  low: "LOW tier: small, fast, cheap models that are good enough for this",
};

/** Split a best-first ranking into thirds: high = the strongest third, low = the lightest. "all" is the plain top-N. */
export function sliceTier<T>(ranked: T[], tier: Tier, per: number): T[] {
  if (tier === "all") return ranked.slice(0, per);
  const third = Math.ceil(ranked.length / 3);
  const at = tier === "high" ? 0 : tier === "medium" ? 1 : 2;
  return ranked.slice(at * third, (at + 1) * third).slice(0, per);
}

export async function suggestRoutes(opts: { mode: "ai" | "heuristic"; categories: string[]; custom: { alias: string; description: string }[]; per: number; judge?: { providerId: number; model: string }; tiers?: Tier[]; safetyNet?: boolean }): Promise<Suggestion> {
  const tiers = TIERS.filter((t) => (opts.tiers?.length ? opts.tiers : ["all"]).includes(t));
  const tiered = tiers.some((t) => t !== "all");
  const chosen: Category[] = [
    ...CATEGORIES.filter((c) => opts.categories.includes(c.id)),
    ...opts.custom.map((c) => ({ id: `custom:${c.alias}`, alias: c.alias, label: c.alias, description: c.description })),
  ];
  // One entry per route to build: a use case at a quality level.
  const variants = chosen.flatMap((cat) =>
    tiers.map((t) => ({
      cat,
      tier: t,
      id: t === "all" ? cat.id : `${cat.id}:${t}`,
      alias: t === "all" ? cat.alias : `${cat.alias}:${t}`,
      label: t === "all" ? cat.label : `${cat.label} · ${t}`,
      description: t === "all" ? cat.description : `${cat.description} (${TIER_HINT[t]})`,
    })),
  );
  const pool = await candidatePool();
  const empty: Suggestion = { mode: opts.mode, judge: null, note: null, poolSize: pool.length, categories: [] };
  if (!pool.length) {
    const untested = (await candidatePool({ testedOnly: false })).length;
    return { ...empty, note: untested ? `${untested} models are switched on but none has passed a test yet. Open Accounts and run "Sync & check models" first: routes are only built from models that answered a test.` : "No usable models: enable an account and switch some models on first." };
  }

  const asTarget = (c: Candidate) => ({ providerId: c.providerId, providerName: c.providerName, model: c.model, free: c.free, tested: c.tested });
  const build = (pick: (v: (typeof variants)[number]) => Candidate[]) =>
    variants.flatMap((v) => {
      const targets = pick(v).map(asTarget);
      return targets.length || v.tier === "all" ? [{ id: v.id, alias: v.alias, label: v.label, description: v.cat.description, targets }] : [];
    });
  // Tiers split the whole ranking (not just its top), so "low" really holds the lighter models.
  const rankAll = (v: (typeof variants)[number]) => heuristicRank(pool, v.cat.id.startsWith("custom:") ? "chat" : v.cat.id, pool.length);
  const byHeuristic = (v: (typeof variants)[number]) => (tiered ? spread(sliceTier(rankAll(v), v.tier, pool.length), opts.per) : spread(rankAll(v), opts.per));

  if (opts.mode === "heuristic") return { ...empty, note: "Ranked by model name and size only. No AI was used.", categories: build(byHeuristic) };

  const trimmed = trimPool(pool, chosen.map((c) => c.id));
  const judges = opts.judge ? [trimmed.find((c) => c.providerId === opts.judge!.providerId && c.model === opts.judge!.model) ?? pool.find((c) => c.providerId === opts.judge!.providerId && c.model === opts.judge!.model)].filter(Boolean) as Candidate[] : judgeOrder(pool).slice(0, JUDGES_TRIED);
  const tried: string[] = [];
  for (const judge of judges) {
    try {
      const began = Date.now();
      const ranked = await askJudge(judge, trimmed, variants.map((v) => ({ id: v.id, alias: v.alias, label: v.label, description: v.description })), opts.per);
      if (!ranked || Object.values(ranked).every((a) => a.length === 0)) {
        rememberJudge(judge, JUDGE_SECONDS * 1000); // a model that fails is as good as slow: it goes last next time
        tried.push(`${judge.model} gave no usable answer`);
        continue;
      }
      rememberJudge(judge, Date.now() - began);
      return {
        ...empty,
        judge: { model: judge.model, providerName: judge.providerName, accountLabel: judge.accountLabel },
        note: `Chosen by ${judge.model} (${judge.providerName}). Only model names were sent to it, never your prompts or keys.`,
        categories: build((v) => {
          const picked = (ranked[v.id] ?? []).map((i) => trimmed[i]);
          if (!picked.length) return byHeuristic(v);
          // Unattended routes get one model per provider where possible: the judge's choices first, then the best of the other providers.
          return spread(opts.safetyNet && v.tier === "all" ? [...picked, ...rankAll(v)] : picked, opts.per);
        }),
      };
    } catch (e) {
      tried.push(`${judge.model}: ${e instanceof Error ? e.message : e}`);
    }
  }
  return { ...empty, mode: "heuristic", note: `The AI judge failed (${tried.join("; ") || "no judge available"}), so this ranking uses model names and sizes only.`, categories: build(byHeuristic) };
}
