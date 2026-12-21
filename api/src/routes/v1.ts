import { getMasking, maskRequest, restoreReply } from "../gateway/masking.js";
import { hedge } from "../gateway/hedge.js";
import { replyFlaw } from "../gateway/reply-check.js";
import { requestPrint, noteAnswered, repeats } from "../gateway/retries.js";
import { taskType } from "../gateway/task-type.js";
import { intelligenceOf } from "../gateway/ranking.js";
import { hasCacheMarks, stripCacheMarks, takesCacheMarks } from "../gateway/prompt-cache.js";
import { capShortTask, selectTools, SUMMARY_PROMPT, summarizeOld } from "../gateway/context-saver.js";
import { rateRequest } from "../gateway/feedback.js";
import { randomUUID } from "node:crypto";
import { decide, decisionHeader, lastUserText, type Decision } from "../gateway/engine/decision.js";
import { getDecision } from "../gateway/engine/decision.js";
import { rankedModels } from "../gateway/ranking.js";
import { withClientPrompt } from "../gateway/client-profile.js";
import { compressRequest } from "../gateway/compression/pipeline.js";
import { getCompression } from "../gateway/compression/settings.js";
import { banditActive } from "../gateway/engine/index.js";
import { AttemptLoop, MAX_ATTEMPTS as ENGINE_MAX_ATTEMPTS, formatDetail, formatTrail, type Hop } from "../gateway/engine/loop.js";
import { Skips, engineFailure, engineLease, engineSuccess, hopOf } from "../gateway/engine/hooks.js";
import { getRoutingSettings } from "../lib/routing-settings.js";
import { fingerprint, hashIdempotencyKey, lookup as lookupIdempotent, normalizeIdempotencyKey, store as storeIdempotent, storable } from "../lib/idempotency.js";
import type { Candidate } from "../gateway/router.js";
import { Hono, type Context } from "hono";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { accounts, gatewayKeys, providers, routes, usageLogs } from "../db/schema.js";
import { decrypt, sha256 } from "../lib/crypto.js";
import { signedIn } from "../lib/browser-session.js";
import { dropRepeats, shortenToolOutput, shortenTools } from "../gateway/shorten.js";
import { applyRouteDefaults } from "../gateway/route-defaults.js";
import { keepFailed } from "../gateway/replay.js";
import { dropEmptyTurns } from "../gateway/empty-turns.js";
import { getSaver } from "../lib/app-settings.js";
import { cacheKey, cached, keep, cachedFromDisk, configureCache } from "../lib/response-cache.js";
import { tidyStream } from "../gateway/stream-tidy.js";
import { EMPTY_ANSWER, emptyReply, untilFirstData } from "../gateway/first-data.js";
import { answeredBy, needsNote, withNote } from "../gateway/handoff.js";
import { repairReply, repairStream, toolNames } from "../gateway/tool-repair.js";
import { AUTO, conversationId, pickRoute, recall, remember, tokenParts, isFollowUp, pin, pinned } from "../gateway/auto-pick.js";
import { listRouteAliases, resolve } from "../gateway/router.js";
import { fusionRoute, isFusion, mergeAnswers } from "../gateway/merge.js";
import { getFusion } from "../gateway/fusion-settings.js";
import { noteFailure, noteSuccess, noteTokenAllowance, recordRate } from "../gateway/model-limits.js";
import { disabledModels, filterByAccess } from "../gateway/model-access.js";
import { firstReplySeconds, modelRejected, shouldFallback, tooBigForProvider, preferToolModels, rememberNoTools, toolsRefused } from "../gateway/strategies.js";
import { getAdapter } from "../providers/registry.js";
import { chatToCompletion, completionStream, completionToChat, promptOf } from "../gateway/completions.js";
import { anthropicErrorType, anthropicToOpenAI, openAIErrorMessage, openAIStreamToAnthropic, openAIStreamToResponses, openAIToAnthropic, openAIToResponses, responsesToOpenAI } from "../gateway/compat.js";
import { checkKey, costOf, estimateTokens, inputCost, hasImages, modelAllowedForKey, parseRateHeaders, touchKey } from "../gateway/limits.js";
import { withAccountProxy } from "../lib/egress.js";

type Env = { Variables: { keyId: number | null; key: typeof gatewayKeys.$inferSelect } };
export const v1 = new Hono<Env>();

const MAX_ATTEMPTS = 5;
const oaiError = (message: string, type = "invalid_request_error") => ({ error: { message, type } });

/** A signed-in user has no key, so no model or usage limits apply (the same as the Playground). */
const NO_KEY = { id: 0, allowedModels: null, rpm: null, dailyTokens: null, dailyBudgetUsd: null, expiresAt: null } as unknown as typeof gatewayKeys.$inferSelect;

// Gateway-key auth: Authorization: Bearer ar-... (or the admin UI sign-in, see lib/browser-session.ts)
v1.use("*", async (c, next) => {
  const token = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") || c.req.header("x-api-key"); // x-api-key is how Anthropic clients send it
  if (!token?.startsWith("ar-") && (await signedIn(c, token))) {
    c.set("keyId", null);
    c.set("key", NO_KEY);
    return next();
  }
  if (!token) return c.json(oaiError("Missing gateway key", "authentication_error"), 401);
  const [row] = await db
    .select()
    .from(gatewayKeys)
    .where(and(eq(gatewayKeys.keyHash, sha256(token)), isNull(gatewayKeys.revokedAt)));
  if (!row) return c.json(oaiError("Invalid gateway key", "authentication_error"), 401);
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return c.json(oaiError("This gateway key has expired", "authentication_error"), 401);
  c.set("keyId", row.id);
  c.set("key", row);
  void touchKey(row.id);
  await next();
});

// What a person sees on opening the base address in a browser.
v1.get("/", (c) => c.json({ name: "ai-routes", access: c.get("keyId") == null ? "your sign-in" : "gateway key", endpoints: ["/v1/models", "/v1/chat/completions", "/v1/completions", "/v1/messages", "/v1/responses", "/v1/embeddings"] }));

// The list is what the key was made for: the models it is limited to, or your routes when nothing was chosen.
// (The full catalogue runs to hundreds of names; add ?all=1 to see it.)
v1.get("/models", async (c) => {
  const allowed = c.get("key").allowedModels;
  const routeNames = withAuto(await listRouteAliases());
  const claudeApp = !!c.req.header("anthropic-version");
  let data: { id: string; object: "model"; owned_by: string }[];
  if (!allowed?.length && routeNames.length && c.req.query("all") !== "1") {
    data = routeNames.map((id) => ({ id, object: "model" as const, owned_by: "ai-routes" }));
    // A Claude app has no other way to pick a model, so besides the routes it is shown every model switched on in the Models list
    if (claudeApp) {
      const have = new Set(data.map((m) => m.id.toLowerCase()));
      for (const m of await rankedModels()) if (m.enabled && !have.has(m.name.toLowerCase())) data.push({ id: m.name, object: "model", owned_by: m.providerName });
    }
  } else {
    data = (await collectModels(allowed)).filter((m) => modelAllowedForKey(allowed, m.id));
    // The auto:smart, auto:fast... names are not routes, but they are real models the key was given
    const have = new Set(data.map((m) => m.id.toLowerCase()));
    for (const a of allowed ?? []) {
      const name = a.trim();
      if (name.toLowerCase().startsWith("auto:") && !have.has(name.toLowerCase())) (have.add(name.toLowerCase()), data.push({ id: name, object: "model", owned_by: "ai-routes" }));
    }
  }
  if (!c.req.header("anthropic-version")) return c.json({ object: "list", data });
  // Claude apps only list models whose name looks like Claude's, so give each a "claude-" name.
  const named = data.map((m) => ({ type: "model", id: claudeId(m.id), display_name: m.id, created_at: "2026-01-01T00:00:00Z" }));
  return c.json({ data: named, has_more: false, first_id: named[0]?.id ?? null, last_id: named.at(-1)?.id ?? null });
});

/**
 * Claude apps only list models whose id looks like Claude's: "claude-" and then letters, digits, dots and dashes. So every name
 * is given out in that shape (auto:smart becomes claude-auto-smart, Groq/llama-3 becomes claude-groq-llama-3).
 */
export const claudeId = (name: string) => `claude-${name.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "")}`;

/** Undo claudeId: find the real name that a claude- id was made from. Anything that matches nothing is left as it came. */
async function realName(model: string, allowed?: string[] | null) {
  if (!model.startsWith("claude-")) return model;
  const routeNames = await listRouteAliases();
  if (routeNames.some((a) => a.toLowerCase() === model.toLowerCase())) return model; // a route really named that
  const names = [AUTO, ...["smart", "fast", "cheap", "reliable", "balanced"].map((x) => `auto:${x}`), ...routeNames, ...(allowed ?? []).filter((x) => !x.endsWith("*"))];
  const hit = names.find((n) => claudeId(n) === model.toLowerCase());
  if (hit) return hit;
  const rest = model.slice("claude-".length); // the older form: the real name with the prefix on
  if (rest.includes("/") || rest.toLowerCase().startsWith("auto:")) return rest;
  const ranked = (await rankedModels()).find((m) => claudeId(m.name) === model.toLowerCase());
  return ranked ? ranked.name : model;
}

/** "auto" is offered wherever routes are, unless you made a route of that name yourself. */
const withAuto = (names: string[]) => (names.length && !names.some((n) => n.toLowerCase() === AUTO) ? [AUTO, ...names] : names);

/**
 * Could this key be allowed any model of provider `name`? A key limited to route names (coding, best...) never is, so
 * listing its models must not ask every provider for its catalogue (a slow call per provider, on every request).
 */
export function keyMayUseProvider(allowed: string[] | null | undefined, name: string): boolean {
  if (!allowed?.length) return true;
  const prefix = `${name.toLowerCase()}/`;
  return allowed.some((a) => {
    const x = a.trim().toLowerCase().replace(/^merge\//, "");
    return x.endsWith("*") ? prefix.startsWith(x.slice(0, -1)) || x.slice(0, -1).startsWith(prefix) : x.startsWith(prefix);
  });
}

export async function collectModels(allowed?: string[] | null) {
  const provs = (await db.select().from(providers).where(eq(providers.enabled, true))).filter((p) => keyMayUseProvider(allowed, p.name));
  const data: { id: string; object: "model"; owned_by: string }[] = withAuto(await listRouteAliases()).map((id) => ({
    id,
    object: "model",
    owned_by: "ai-routes",
  }));
  await Promise.all(
    provs.map(async (p) => {
      const [acc] = await db
        .select()
        .from(accounts)
        .where(and(eq(accounts.providerId, p.id), eq(accounts.enabled, true)))
        .orderBy(accounts.id)
        .limit(1);
      if (!acc) return;
      try {
        const off = await disabledModels([acc.id]);
        const infos = filterByAccess(acc, await withAccountProxy(acc, () => getAdapter(p.type).listModelInfo(p.baseUrl, decrypt(acc.encryptedCredential), acc.authMethod))).filter((m) => !off.has(`${acc.id}:${m.id}`));
        for (const { id } of infos) data.push({ id: `${p.name}/${id}`, object: "model", owned_by: p.name });
      } catch {
        /* upstream unreachable: skip this provider */
      }
    }),
  );
  return data;
}

// An identical repeatable request is answered from memory (see lib/response-cache.ts; switched on the Settings page).
const CACHEABLE = /\/(chat\/completions|completions|messages|responses|embeddings)$/;
v1.use("*", async (c, next) => {
  if (c.req.method !== "POST" || !CACHEABLE.test(c.req.path) || /no-cache/i.test(c.req.header("cache-control") ?? "") || !(await getSaver()).responseCache) return next();
  const settings = await getSaver();
  configureCache(settings.cacheMinutes, settings.cacheToDisk);
  const raw = await c.req.text();
  const key = cacheKey(`${c.get("keyId")}\n${JSON.stringify(c.get("key").allowedModels)}\n${JSON.stringify(await getCompression())}\n${c.req.header("x-gateway-compress") ?? ""}`, c.req.path, raw);
  if (!key) return next();
  const hit = cached(key) ?? (await cachedFromDisk(key));
  if (hit) {
    const sent = JSON.parse(raw) as Record<string, unknown>;
    const model = String(sent.model ?? "");
    // what this request would have cost: the provider's own count when the saved answer has one, else an estimate
    const usage = (() => {
      try {
        return (JSON.parse(hit.body) as { usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } }).usage;
      } catch {
        return undefined;
      }
    })();
    const saved = Math.max(1, usage?.total_tokens ?? (usage?.prompt_tokens ?? estimateTokens(sent)) + (usage?.completion_tokens ?? Math.round(hit.body.length / 4)));
    await db.insert(usageLogs).values({ gatewayKeyId: c.get("keyId"), accountId: null, model, status: 200, latencyMs: 0, picked: "from cache", savedTokens: saved, savings: { cache: saved } });
    return new Response(hit.body, { headers: [...hit.headers, ["x-ai-routes-cache", "hit"]] });
  }
  await next();
  c.res = keep(key, c.res);
});

/** Rate an answer: send the x-ai-routes-request header of the reply back with "up", "down" or "none". A key rates only its own requests. */
v1.post("/feedback", async (c) => {
  const b = (await c.req.json().catch(() => null)) as { request_id?: unknown; rating?: unknown } | null;
  const rating = b?.rating === "up" || b?.rating === "down" || b?.rating === "none" ? b.rating : null;
  if (typeof b?.request_id !== "string" || !rating) return c.json(oaiError('Send {"request_id": "...", "rating": "up" | "down" | "none"}'), 400);
  const keyId = c.get("keyId");
  if (!(await rateRequest(b.request_id, rating, keyId == null ? undefined : eq(usageLogs.gatewayKeyId, keyId)))) return c.json(oaiError("No answered request with that id for this key"), 404);
  return c.json({ ok: true });
});

v1.post("/chat/completions", async (c) => {
  let body: Record<string, unknown>;
  try {
    body = await c.req.json();
  } catch {
    return c.json(oaiError("Body must be JSON"), 400);
  }
  if (typeof body.model === "string") body.model = await realName(body.model, c.get("key").allowedModels);
  const verdict = await checkKey(c.get("key"), typeof body.model === "string" ? body.model : null);
  if (!verdict.ok) return c.json(oaiError(verdict.message, verdict.type), verdict.status as 429);
  if (body.n !== undefined && body.n !== null && (!Number.isInteger(body.n) || (body.n as number) < 1 || (body.n as number) > MAX_CHOICES)) return c.json(oaiError(`n must be a whole number from 1 to ${MAX_CHOICES}`), 400);
  const stream = body.stream === true;
  // A retry with the same Idempotency-Key gets the answer already paid for (non-streamed requests only).
  const given = stream ? null : normalizeIdempotencyKey(c.req.header("idempotency-key"));
  const keyHash = given ? hashIdempotencyKey(c.get("keyId"), given) : null;
  const fp = given ? fingerprint(body) : "";
  if (keyHash) {
    const seen = await lookupIdempotent(keyHash, fp);
    if (seen.state === "replay") return new Response(seen.body, { status: seen.status, headers: { "content-type": "application/json", "x-routed-via": "idempotency" } });
    if (seen.state === "conflict") return c.json(oaiError("idempotency_key_conflict"), 409);
  }
  const res = Number(body.n) > 1 && !stream ? await fanOut(c, body, Number(body.n)) : await handleChat(c, c.get("keyId"), body);
  if (keyHash && res.status === 200) {
    const text = await res.clone().text();
    if (storable(res.status, text)) void storeIdempotent(keyHash, fp, res.status, text);
  }
  return res;
});

const MAX_CHOICES = 8;

/** `n` answers: the request is sent n times (providers rarely honour n) and the answers are put in one reply, usage added up. */
async function fanOut(c: Context<Env>, body: Record<string, unknown>, n: number): Promise<Response> {
  const runs = await Promise.all(Array.from({ length: n }, () => { const { n: _n, ...one } = body; return handleChat(c, c.get("keyId"), { ...one }); }));
  const parsed = await Promise.all(runs.map(async (r) => ({ r, j: r.status === 200 ? ((await r.clone().json().catch(() => null)) as { choices?: unknown[]; usage?: Record<string, number> } | null) : null })));
  const ok = parsed.filter((p) => p.j?.choices?.length);
  if (!ok.length) return runs[0]!;
  const first = ok[0]!.j as Record<string, unknown> & { choices: unknown[]; usage?: Record<string, number> };
  const usage: Record<string, number> = {};
  for (const p of ok) for (const [k, v] of Object.entries(p.j?.usage ?? {})) if (typeof v === "number") usage[k] = (usage[k] ?? 0) + v;
  const choices = ok.flatMap((p) => p.j!.choices as object[]).map((ch, index) => ({ ...ch, index }));
  const headers = new Headers(ok[0]!.r.headers);
  headers.delete("content-length");
  headers.set("x-ai-routes-choices", `${ok.length}/${n}`);
  return new Response(JSON.stringify({ ...first, choices, ...(Object.keys(usage).length ? { usage } : {}) }), { status: 200, headers });
}

/**
 * Send one non-chat request (embeddings, images, audio) to the first provider that can serve it, falling back like chat does.
 * `build(model)` makes the request body for one upstream model; `binary` answers (speech audio) are streamed back as they are.
 */
export async function passthrough(c: Context<Env>, opts: { path: string; model: string; build: (upstreamModel: string) => string | FormData; binary?: boolean; label: string }) {
  const { path, model } = opts;
  const keyId = c.get("keyId") ?? null; // null when called from the admin playground
  if (c.get("key")) {
    const verdict = await checkKey(c.get("key"), model);
    if (!verdict.ok) return c.json(oaiError(verdict.message, verdict.type), verdict.status as 429);
  }
  const log = (started: number, status: number, accountId: number | null, extra: Partial<typeof usageLogs.$inferInsert> = {}) =>
    db.insert(usageLogs).values({ gatewayKeyId: keyId, accountId, model, status, latencyMs: Date.now() - started, ...extra }).catch((e) => console.error("usage log failed", e));

  const resolved = await resolve(model);
  if (!resolved.ok) {
    await log(Date.now(), resolved.status, null, { error: resolved.message });
    return c.json(oaiError(resolved.message), resolved.status as 400);
  }
  let last: { status: number; text: string } | null = null;
  let tried = 0;
  for (const cand of resolved.candidates) {
    const adapter = getAdapter(cand.provider.type);
    if (!adapter.post) continue; // e.g. Anthropic has no such API
    if (tried++ >= MAX_ATTEMPTS) break;
    const started = Date.now();
    let up: Response;
    try {
      up = await withAccountProxy(cand.account, () => adapter.post!(path, { baseUrl: cand.provider.baseUrl, apiKey: decrypt(cand.account.encryptedCredential), auth: cand.account.authMethod, body: opts.build(cand.upstreamModel), signal: c.req.raw.signal }));
    } catch (e) {
      if (c.req.raw.signal.aborted) return c.body(null, 499 as 400);
      await Promise.all([noteFailure(cand.accountId, cand.upstreamModel, 502), log(started, 502, cand.accountId, { upstreamModel: cand.upstreamModel, error: String(e), fallbackCount: tried - 1 })]);
      last = { status: 502, text: JSON.stringify(oaiError("Upstream unreachable", "server_error")) };
      continue;
    }
    void recordRate(cand.accountId, cand.upstreamModel, parseRateHeaders(up.headers));
    const meta = { "x-ai-routes-provider": encodeURIComponent(cand.provider.name), "x-ai-routes-model": encodeURIComponent(cand.upstreamModel) };
    if (!up.ok) {
      const text = await up.text();
      await log(started, up.status, cand.accountId, { upstreamModel: cand.upstreamModel, error: text.slice(0, 500), fallbackCount: tried - 1 });
      last = { status: up.status, text };
      if (shouldFallback(up.status)) {
        await noteFailure(cand.accountId, cand.upstreamModel, up.status, up.headers.get("retry-after"));
        continue;
      }
      return new Response(text, { status: up.status, headers: { "content-type": up.headers.get("content-type") ?? "application/json" } });
    }
    void noteSuccess(cand.accountId, cand.upstreamModel);
    if (opts.binary) {
      await log(started, 200, cand.accountId, { upstreamModel: cand.upstreamModel, fallbackCount: tried - 1 });
      return new Response(up.body, { status: 200, headers: { "content-type": up.headers.get("content-type") ?? "application/octet-stream", ...meta } });
    }
    const text = await up.text();
    let tin: number | null = null;
    try {
      tin = JSON.parse(text)?.usage?.prompt_tokens ?? JSON.parse(text)?.usage?.input_tokens ?? null;
    } catch {
      /* usage is optional */
    }
    await log(started, 200, cand.accountId, { upstreamModel: cand.upstreamModel, tokensIn: tin, tokensOut: 0, fallbackCount: tried - 1, cost: await costOf(cand.accountId, cand.upstreamModel, tin, 0) });
    return new Response(text, { status: 200, headers: { "content-type": up.headers.get("content-type") ?? "application/json", ...meta } });
  }
  if (last) return new Response(last.text, { status: last.status, headers: { "content-type": "application/json" } });
  return c.json(oaiError(`None of the providers for "${model}" offer ${opts.label}. Pick a model that does (for example OpenAI, or a local runner that supports it).`), 400);
}

const jsonBody = async (c: Context<Env>): Promise<Record<string, unknown> | null> => c.req.json().then((b) => (b && typeof b === "object" ? (b as Record<string, unknown>) : null)).catch(() => null);

v1.post("/embeddings", async (c) => {
  const body = await jsonBody(c);
  if (!body) return c.json(oaiError("Body must be JSON"), 400);
  const model = typeof body.model === "string" ? body.model : "";
  if (!model) return c.json(oaiError("model is required"), 400);
  return passthrough(c, { path: "/embeddings", model, label: "embeddings", build: (m) => JSON.stringify({ ...body, model: m }) });
});

// Passed on to the provider as they are, for providers that offer them (add the provider, then call "<Provider>/<model>").
for (const [path, label] of [["/rerank", "reranking"], ["/videos/generations", "video generation"], ["/search", "web search"], ["/moderations", "moderation"]] as const) {
  v1.post(path, async (c) => {
    const body = await jsonBody(c);
    if (!body) return c.json(oaiError("Body must be JSON"), 400);
    const model = typeof body.model === "string" ? body.model : "";
    if (!model) return c.json(oaiError("model is required"), 400);
    // search services take a query, not a model: there the model only says which provider to use
    const { model: _named, ...rest } = body;
    return passthrough(c, { path, model, label, build: (m) => JSON.stringify(path === "/search" ? rest : { ...body, model: m }) });
  });
}

v1.post("/images/generations", async (c) => {
  const body = await jsonBody(c);
  if (!body) return c.json(oaiError("Body must be JSON"), 400);
  const model = typeof body.model === "string" ? body.model : "";
  if (!model) return c.json(oaiError("model is required"), 400);
  return passthrough(c, { path: "/images/generations", model, label: "image generation", build: (m) => JSON.stringify({ ...body, model: m }) });
});

v1.post("/audio/speech", async (c) => {
  const body = await jsonBody(c);
  if (!body) return c.json(oaiError("Body must be JSON"), 400);
  const model = typeof body.model === "string" ? body.model : "";
  if (!model) return c.json(oaiError("model is required"), 400);
  return passthrough(c, { path: "/audio/speech", model, label: "text to speech", binary: true, build: (m) => JSON.stringify({ ...body, model: m }) });
});

// Speech to text and translation: the request is a file upload (multipart form), so rebuild the form for each attempt with the right model.
for (const kind of ["transcriptions", "translations"] as const) {
  v1.post(`/audio/${kind}`, async (c) => {
    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      return c.json(oaiError("Send the audio as multipart/form-data, as the OpenAI API does"), 400);
    }
    const model = String(form.get("model") ?? "");
    if (!model) return c.json(oaiError("model is required"), 400);
    return passthrough(c, {
      path: `/audio/${kind}`,
      model,
      label: "speech to text",
      build: (m) => {
        const f = new FormData();
        for (const [k, v] of form.entries()) f.append(k, k === "model" ? m : v);
        return f;
      },
    });
  });
}

/**
 * Run a request through the chat path after translating it, then translate the answer back.
 * Used by the Anthropic Messages and OpenAI Responses endpoints so they get the same routing, fallback, limits and logging.
 */
async function viaChat(c: Context<Env>, opts: { body: Record<string, unknown> | null; translate: (b: Record<string, any>) => Record<string, any>; json: (j: Record<string, any>, model: string) => unknown; stream: (model: string) => TransformStream<Uint8Array, Uint8Array>; error: (status: number, message: string) => unknown; route?: (model: string) => Promise<string> }) {
  const { body } = opts;
  if (!body) return c.json(opts.error(400, "Body must be JSON"), 400);
  const model = typeof body.model === "string" ? body.model : "";
  if (!model) return c.json(opts.error(400, "model is required"), 400);
  const real = await realName(model, c.get("key").allowedModels);
  const verdict = await checkKey(c.get("key"), real);
  if (!verdict.ok) return c.json(opts.error(verdict.status, verdict.message), verdict.status as 429);
  // the key is checked against what was asked for; only then may the endpoint send it somewhere else
  const target = opts.route ? await opts.route(real) : real;
  const res = await handleChat(c, c.get("keyId"), opts.translate({ ...body, model: target }));
  if (!res.ok) return c.json(opts.error(res.status, openAIErrorMessage(await res.text())), res.status as 400);
  const meta = Object.fromEntries([...res.headers.entries()].filter(([k]) => k.startsWith("x-ai-routes-")));
  if (body.stream === true && res.body) return new Response(res.body.pipeThrough(opts.stream(model)), { status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", ...meta } });
  return c.json(opts.json(await res.json(), model) as Record<string, unknown>, 200, meta);
}

// Anthropic-compatible: point the Anthropic SDK or Claude-style tools at this gateway's address and use any model or route.
v1.post("/messages", async (c) =>
  viaChat(c, {
    body: await jsonBody(c),
    translate: anthropicToOpenAI,
    json: openAIToAnthropic,
    stream: openAIStreamToAnthropic,
    error: (status, message) => ({ type: "error", error: { type: anthropicErrorType(status), message } }),
  }),
);

// OpenAI Responses API (newer OpenAI SDKs and tools).
v1.post("/responses", async (c) =>
  viaChat(c, {
    body: await jsonBody(c),
    translate: responsesToOpenAI,
    json: openAIToResponses,
    stream: openAIStreamToResponses,
    error: (_status, message) => ({ error: { message, type: "invalid_request_error", code: null } }),
  }),
);

// Tab completion: the older completions API, and the fill-in-the-middle address some editors use.
for (const path of ["/completions", "/fim/completions"] as const) {
  v1.post(path, async (c) => {
    const body = await jsonBody(c);
    const error = (message: string) => ({ error: { message, type: "invalid_request_error" } });
    if (body && !promptOf(body)) return c.json(error("prompt is required, as one string"), 400);
    const fim = path !== "/completions";
    return viaChat(c, {
      body,
      // tiny requests sent on every pause: "auto" means the quick route here
      route: async (model) => (model === AUTO && (await listRouteAliases()).includes("fast") ? "fast" : model),
      translate: completionToChat,
      json: (j, model) => chatToCompletion(j, model, body!, fim),
      stream: (model) => completionStream(model, body!, fim),
      error: (_status, message) => error(message),
    });
  });
}

/** Waits for a resting model if that is soon (MAX_WAIT_SECONDS, default 20; 0 never waits). False: don't retry. */
async function pause(c: Context, retryInMs: number | undefined) {
  const limit = Number(process.env.MAX_WAIT_SECONDS ?? 20) * 1000;
  if (!retryInMs || retryInMs > limit || c.req.raw.signal.aborted) return false;
  await new Promise<void>((done) => {
    const timer = setTimeout(done, retryInMs + 250);
    c.req.raw.signal.addEventListener("abort", () => (clearTimeout(timer), done()), { once: true });
  });
  return !c.req.raw.signal.aborted;
}

/** A route's answer defaults, looked up by name and kept for a few seconds so a busy route costs no extra query per request. */
const defaultsCache = new Map<string, { at: number; value: { maxTokens: number | null; concise: boolean } | null }>();
export const clearRouteDefaults = () => defaultsCache.clear();
async function routeDefaults(alias: string) {
  const key = alias.toLowerCase();
  const hit = defaultsCache.get(key);
  if (hit && Date.now() - hit.at < 5000) return hit.value;
  const [row] = await db.select({ maxTokens: routes.maxTokens, concise: routes.concise }).from(routes).where(sql`lower(${routes.alias}) = ${key}`).limit(1);
  const value = row && (row.maxTokens || row.concise) ? row : null;
  defaultsCache.set(key, { at: Date.now(), value });
  return value;
}

/** Shared by /v1/chat/completions (keyId = gateway key) and the admin playground (keyId = null). */
export type ChatStatus = (e: Record<string, unknown>) => void;

/** Requests the gateway makes for itself (the decision-routing question). They are logged as "decision" and carry no client profile. */
const internalCalls = new WeakSet<object>();

export async function handleChat(c: Context, keyId: number | null, body: Record<string, unknown>, onStatus?: ChatStatus, waited = false): Promise<Response> {
  const internal = internalCalls.has(body);
  const model = typeof body.model === "string" ? body.model : "";
  if (!model) return c.json(oaiError("model is required"), 400);

  if (isFusion(model)) {
    const route = fusionRoute(model);
    const fz = await getFusion();
    const asked = (body.fusion && typeof body.fusion === "object" ? body.fusion : {}) as { panel?: unknown; judge?: unknown };
    if (!(await listRouteAliases()).some((a) => a.toLowerCase() === route.toLowerCase())) return c.json(oaiError(`"merge/" and "fusion/" go before a route name, and there is no route "${route}"`), 404);
    const found = await resolve(route, { tokens: estimateTokens(body) });
    // one model from each provider where possible, so the drafts really differ
    const seen = new Set<number>();
    const picks = found.ok ? found.candidates.filter((x) => !seen.has(x.provider.id) && seen.add(x.provider.id)) : [];
    const panel = Array.isArray(asked.panel) && asked.panel.every((x) => typeof x === "string") ? (asked.panel as string[]) : fz.panelModels.length >= 2 ? fz.panelModels : picks.map((x) => `${x.provider.name}/${x.upstreamModel}`);
    return mergeAnswers(async (b) => handleChat(c, keyId, b), body, route, panel, { panel: fz.panelSize, judge: typeof asked.judge === "string" ? asked.judge : fz.judge, judgeMs: fz.judgeMs });
  }

  body = dropEmptyTurns(body);
  const asked = body;
  const saver = await getSaver();
  // Each step reports what it left out, so the Savings page can say which one earned it.
  const savings: { toolOutput?: number; tools?: number; repeats?: number; compression?: number } = {};
  const step = (name: keyof typeof savings, run: (b: Record<string, unknown>) => { body: Record<string, unknown>; savedTokens: number }) => {
    const r = run(body);
    body = r.body;
    if (r.savedTokens > 0) savings[name] = r.savedTokens;
  };
  if (saver.dropRepeats) step("repeats", dropRepeats);
  if (saver.shortenToolOutput) step("toolOutput", shortenToolOutput);
  if (saver.trimTools) step("tools", shortenTools);
  const compressed = await compressRequest(body, c.req.header("x-gateway-compress")); // off unless switched on in Settings
  body = compressed.body;
  if (compressed.savedTokens > 0) savings.compression = compressed.savedTokens;
  if (!internal) {
    if (saver.selectTools) {
      const r = selectTools(body, conversationId(keyId, body, c.req.header("x-session-id")));
      body = r.body;
      if (r.savedTokens > 0) savings.tools = (savings.tools ?? 0) + r.savedTokens;
    }
    // a prompt the app marked for caching is left as it is: rewriting its start would lose the cache
    if (saver.summarizeOverTokens && !hasCacheMarks(body)) {
      const r = await summarizeOld(body, saver.summarizeOverTokens, async (transcript) => {
        const ask: Record<string, unknown> = { model: "auto", stream: false, temperature: 0, max_tokens: 1500, messages: [{ role: "system", content: SUMMARY_PROMPT }, { role: "user", content: transcript }] };
        internalCalls.add(ask);
        const res = await handleChat(c, keyId, ask);
        const j = (await res.json().catch(() => null)) as { choices?: { message?: { content?: string } }[] } | null;
        return res.ok ? (j?.choices?.[0]?.message?.content ?? null) : null;
      });
      body = r.body;
      if (r.savedTokens > 0) savings.compression = (savings.compression ?? 0) + r.savedTokens;
    }
    if (saver.capShortTasks) body = capShortTask(body);
  }
  if (!internal) body = withClientPrompt(body, c.get("key")?.systemPrompt); // this key's client profile, if it has one
  const shortened = { savedTokens: Object.values(savings).reduce((a, b) => a + b, 0) };
  if (body.n === 1) delete body.n; // the default anyway, and some models refuse the field
  const parts = tokenParts(body);
  let picked: string | null = internal ? "decision" : null; // for "auto": the route chosen, and why

  const threadId = conversationId(keyId, body, c.req.header("x-session-id"));
  let lastLogId: number | undefined; // the failure a kept copy of the request belongs to
  const requestId = `req_${randomUUID().replaceAll("-", "")}`;
  let why: string | null = null; // why the model being tried was chosen
  const task = taskType(body, hasImages(body));
  // the very same request again right after an answer: that answer did not do
  const print = keyId != null && !internal ? requestPrint(keyId, asked) : null;
  const again = print && !waited ? repeats(print) : null;
  if (again) await db.update(usageLogs).set({ redone: true }).where(and(eq(usageLogs.requestId, again), eq(usageLogs.status, 200))).catch((e) => console.error("could not mark the repeat", e));
  const log = async (started: number, status: number, accountId: number | null, extra: Partial<typeof usageLogs.$inferInsert> = {}) => {
    const ok = status < 300;
    const savedUsd = ok && accountId && shortened.savedTokens > 0 && extra.upstreamModel ? await inputCost(accountId, extra.upstreamModel, shortened.savedTokens).catch(() => null) : null;
    return db
      .insert(usageLogs)
      .values({ gatewayKeyId: keyId, accountId, model, status, latencyMs: Date.now() - started, picked, conversation: threadId, requestId, why, taskType: task, ...(ok ? { tokenParts: parts, savedTokens: shortened.savedTokens, savings, savedUsd } : {}), ...extra })
      .returning({ id: usageLogs.id })
      .then((rows) => void (lastLogId = rows[0]?.id))
      .catch((e) => console.error("usage log failed", e));
  };

  // a project may say what "auto" means for it
  const own = model.toLowerCase() === AUTO ? c.get("key")?.defaultModel : null;
  let target = own || model;
  let conversation: string | null = null;
  let choice: { route: string; why: string } | null = null;
  if (!own && model.toLowerCase() === AUTO) {
    const aliases = await listRouteAliases();
    if (!aliases.some((a) => a.toLowerCase() === AUTO)) {
      conversation = conversationId(keyId, body, c.req.header("x-session-id"));
      const before = recall(conversation);
      // A conversation that started with small talk may turn into real work; anything else stays where it was.
      const keep = before && before.route !== "fast" && aliases.includes(before.route) ? before : undefined;
      choice = keep ?? pickRoute(body, aliases);
      if (!choice) return c.json(oaiError('"auto" needs at least one route. Create one on the Routes page.'), 400);
      target = choice.route;
      picked = `${choice.route} · ${choice.why}`;
    }
  }

  // a route may cap the length of answers or ask for brief ones
  const defaults = await routeDefaults(target);
  if (defaults) body = applyRouteDefaults(body, defaults);

  const thread = conversationId(keyId, body, c.req.header("x-session-id"));
  const wanted = { vision: hasImages(body), tokens: estimateTokens(body), tools: Array.isArray(body.tools) && body.tools.length > 0, prefer: isFollowUp(body) ? pinned(thread, target) : undefined, task };
  // Opt-in decision routing: a small model picks the preset for this turn (only for requests that did not name a model).
  const bandit = await banditActive();
  let decided: Decision | null = null;
  if (bandit && !target.includes("/")) {
    const ds = await getDecision();
    if (ds.enabled && ds.model) {
      decided = await decide(lastUserText(body), ds, async (question, text) => {
        const ask: Record<string, unknown> = { model: ds.model, stream: false, temperature: 0, max_tokens: 60, messages: [{ role: "system", content: question }, { role: "user", content: text }] };
        internalCalls.add(ask);
        const r = await handleChat(c, keyId, ask);
        const j = (await r.json().catch(() => null)) as { choices?: { message?: { content?: string } }[] } | null;
        return r.ok ? (j?.choices?.[0]?.message?.content ?? null) : null;
      });
      (wanted as Record<string, unknown>).decision = decided.preset;
    }
  }
  let resolved = await resolve(target, wanted);
  // A model that is back within moments is worth waiting for: a short pause beats an error in the editor.
  if (!resolved.ok && (await pause(c, resolved.retryInMs))) {
    waited = true;
    resolved = await resolve(target, wanted);
  }
  if (!resolved.ok) {
    await log(Date.now(), resolved.status, null, { error: resolved.message });
    await keepFailed(lastLogId, asked);
    return c.json(oaiError(resolved.message, resolved.status >= 500 || resolved.status === 429 ? "server_error" : "invalid_request_error"), resolved.status as 400);
  }

  if (Array.isArray(body.tools) && body.tools.length) resolved.candidates = preferToolModels(resolved.candidates);
  const names = resolved.candidates.map((x) => ({ provider: x.provider.name, model: x.upstreamModel }));
  onStatus?.({ type: "plan", requested: model, strategy: resolved.strategy, count: names.length, first: names.slice(0, 4), vision: hasImages(body) });

  let last: { status: number; text: string; contentType: string } | null = null;
  let attempts = 0;
  const offered = toolNames(body);
  // The bandit engine (Settings) lets a request try more models, within a time budget, and keeps its own books; classic is unchanged.
  // (bandit is read above, next to the decision step)
  const rs = bandit ? await getRoutingSettings() : null;
  const attemptLoop = new AttemptLoop({ budgetMs: rs?.fallbackTimeBudgetMs, maxConsecutiveFails: rs?.maxConsecutiveUpstreamFails });
  const maxTry = bandit ? ENGINE_MAX_ATTEMPTS : MAX_ATTEMPTS;
  const skips = new Skips();
  const hops: Hop[] = [];
  const trailHeaders = (): Record<string, string> => ({ ...(bandit && hops.length ? { "x-fallback-trail": formatTrail(hops), ...(c.req.header("x-fallback-detail") === "1" ? { "x-fallback-detail": formatDetail(hops).replace(/[^\x20-\x7e]/g, "?").slice(0, 4096) } : {}) } : {}), ...(compressed.header ? { "x-gateway-compress": compressed.header } : {}), ...(decided ? { "x-routing-strategy": decisionHeader(decided) } : {}) });
  let stoppedBy: string | null = null;
  const pool = resolved.candidates;
  const otherKeys = (c: Candidate, i: number) => pool.slice(i + 1).some((n) => !skips.blocks(n) && n.provider.id === c.provider.id && n.upstreamModel === c.upstreamModel);

  const quality = await getRoutingSettings();
  const masking = await getMasking();
  let kept: Response | null = null; // a flawed answer, sent if the next model does no better
  const hedged = new Set<Candidate>(); // already asked as a second request

  for (let cand of resolved.candidates) {
    if (hedged.has(cand) || (bandit && skips.blocks(cand))) continue;
    const gate = bandit ? attemptLoop.next(attempts) : attempts >= maxTry ? ({ stop: true, reason: "attempts" } as const) : ({ stop: false } as const);
    if (gate.stop) {
      stoppedBy = gate.reason;
      break;
    }
    const fallbackCount = attempts++;
    let releaseLease = bandit ? engineLease(cand, wanted.tokens) : () => {};
    const started = Date.now();
    let upstream: Response;
    let firstWordsMs: number | null = null; // streamed answers: how long until the first words
    why = [
      target.includes("/") ? "you named this model" : `${resolved.strategy} order${decided ? ` (${decided.preset} picked for this message)` : ""}`,
      `choice ${fallbackCount + 1} of ${resolved.candidates.length}`,
      wanted.prefer === `${cand.accountId}:${cand.upstreamModel}` ? "kept on the model this conversation was using" : "",
      wanted.vision ? "has an image" : "",
      wanted.tools ? "uses tools" : "",
    ].filter(Boolean).join(" · ");
    const who = { provider: cand.provider.name, model: cand.upstreamModel, account: cand.account.label, accountId: cand.accountId, attempt: fallbackCount + 1, requestId };
    onStatus?.({ type: "try", ...who });
    // A provider that doesn't start answering gets a time limit, but only while there is something else to try.
    const slow = new AbortController();
    const seconds = Number(process.env.FIRST_REPLY_SECONDS) || saver.firstReplySeconds || firstReplySeconds(body.stream === true, estimateTokens(body), typeof body.max_tokens === "number" ? body.max_tokens : undefined);
    const answering = `${cand.provider.id}:${cand.upstreamModel}`;
    const noted = needsNote(thread, answering, body);
    // Under the Adaptive engine a late attempt may not outlive the request's time budget: it is cut off when the budget ends (at least 3 s), so the next model gets its turn
    const waitMs = Math.min(seconds * 1000, bandit && fallbackCount >= 2 ? Math.max(3000, attemptLoop.remaining()) : Infinity);
    const timer = fallbackCount + 1 < Math.min(maxTry, resolved.candidates.length) ? setTimeout(() => slow.abort(new Error(`No reply within ${Math.max(1, Math.round(waitMs / 1000))} seconds`)), waitMs) : undefined;
    try {
      const ask = async (to: Candidate, signal: AbortSignal) => {
        const hidden = maskRequest(noted && to === cand ? withNote(body) : body, masking);
        const sent = hidden.body;
        const res = await withAccountProxy(to.account, () => getAdapter(to.provider.type).chat({
          baseUrl: to.provider.baseUrl,
          apiKey: decrypt(to.account.encryptedCredential),
          auth: to.account.authMethod,
          model: to.upstreamModel,
          body: takesCacheMarks(to.provider.type, to.provider.baseUrl) ? sent : stripCacheMarks(sent),
          signal,
        }));
        // a stream that opens and then stays silent is as slow as one that never opens
        return restoreReply(body.stream === true && res.ok ? await untilFirstData(res, signal) : res, hidden.originals);
      };
      const limit = AbortSignal.any([c.req.raw.signal, slow.signal]);
      const backup = quality.secondRequestSeconds && !internal && fallbackCount === 0 ? resolved.candidates.slice(1, maxTry).find((n) => n.upstreamModel !== cand.upstreamModel || n.provider.id !== cand.provider.id) : undefined;
      if (backup) {
        const race = await hedge((s) => ask(cand, s), (s) => ask(backup, s), quality.secondRequestSeconds * 1000, limit);
        upstream = race.res;
        if (race.secondWon) {
          const slowOne = cand;
          hedged.add(backup);
          releaseLease();
          cand = backup;
          releaseLease = bandit ? engineLease(cand, wanted.tokens) : () => {};
          why = `${why} · asked as a second request because ${slowOne.upstreamModel} was slow`;
        }
      } else upstream = await ask(cand, limit);
      firstWordsMs = Date.now() - started;
    } catch (e) {
      if (c.req.raw.signal.aborted) {
        releaseLease();
        return c.body(null, 499 as 400); // client went away: no penalty
      }
      onStatus?.({ type: "fail", ...who, status: 502, message: "could not reach the provider", more: fallbackCount + 1 < Math.min(maxTry, resolved.candidates.length) });
      const status = slow.signal.aborted ? 504 : 502;
      if (bandit) {
        releaseLease();
        attemptLoop.failed();
        hops.push(hopOf(cand, status, started, attemptLoop.startedAt, String(e)));
        const r = await engineFailure(cand, { status: slow.signal.aborted ? "timeout" : "transport", body: String(e) }, null, otherKeys(cand, fallbackCount));
        if (r) skips.add(r.classification.skip, cand);
      }
      await Promise.all([noteFailure(cand.accountId, cand.upstreamModel, status), log(started, status, cand.accountId, { upstreamModel: cand.upstreamModel, error: slow.signal.aborted ? (slow.signal.reason as Error).message : String(e), fallbackCount })]);
      last = { status, text: JSON.stringify(oaiError("Upstream unreachable", "server_error")), contentType: "application/json" };
      continue;
    } finally {
      clearTimeout(timer); // once it has started replying, it may take as long as it needs
    }

    void recordRate(cand.accountId, cand.upstreamModel, parseRateHeaders(upstream.headers)); // remember what the provider says about its limits
    if (!upstream.ok) {
      const text = await upstream.text();
      const contentType = upstream.headers.get("content-type") ?? "application/json";
      let reason = text.slice(0, 140).replace(/\s+/g, " ");
      try {
        const j = JSON.parse(text);
        reason = String(j?.error?.message ?? j?.message ?? j?.error ?? reason).slice(0, 140);
      } catch {
        /* keep the raw text */
      }
      const tooBig = tooBigForProvider(upstream.status, reason);
      if (upstream.status < 500 && toolsRefused(reason)) rememberNoTools(cand.provider.id, cand.upstreamModel);
      // a rejected request only moves on if the route still has a *different* model to offer
      const otherModel = (tooBig || modelRejected(upstream.status, reason)) && resolved.candidates.slice(fallbackCount + 1, maxTry).some((n) => n.upstreamModel !== cand.upstreamModel || n.provider.id !== cand.provider.id);
      onStatus?.({ type: "fail", ...who, status: upstream.status, message: reason, more: ((!tooBig && shouldFallback(upstream.status)) || otherModel) && fallbackCount + 1 < Math.min(maxTry, resolved.candidates.length) });
      await log(started, upstream.status, cand.accountId, { upstreamModel: cand.upstreamModel, error: text.slice(0, 500), fallbackCount });
      last = { status: upstream.status, text, contentType };
      if (bandit) {
        releaseLease();
        if (upstream.status >= 429 || upstream.status === 408) attemptLoop.failed();
        hops.push(hopOf(cand, upstream.status, started, attemptLoop.startedAt, reason));
        const r = await engineFailure(cand, { status: upstream.status, body: text }, upstream.headers.get("retry-after"), otherKeys(cand, fallbackCount));
        if (r) skips.add(r.classification.skip, cand);
      }
      if (!tooBig && shouldFallback(upstream.status)) {
        await noteTokenAllowance(cand.accountId, cand.upstreamModel, text);
        await noteFailure(cand.accountId, cand.upstreamModel, upstream.status, upstream.headers.get("retry-after"));
        continue;
      }
      if (otherModel) continue;
      await keepFailed(lastLogId, asked);
      return kept ?? new Response(text, { status: upstream.status, headers: { "content-type": contentType } }); // client error with nothing else to try
    }

    // Who actually answered (URL-encoded so any name is a safe header value)
    const meta = {
      "x-ai-routes-request": requestId,
      "x-ai-routes-account": String(cand.accountId),
      "x-ai-routes-account-label": encodeURIComponent(cand.account.label),
      "x-ai-routes-provider": encodeURIComponent(cand.provider.name),
      "x-ai-routes-model": encodeURIComponent(cand.upstreamModel),
      "x-ai-routes-fallbacks": String(fallbackCount),
      ...(bandit ? { "x-routed-via": encodeURIComponent(`${cand.provider.name}/${cand.upstreamModel}`) } : {}),
      ...trailHeaders(),
    };
    if (bandit) attemptLoop.succeeded();

    onStatus?.({ type: "answer", ...who });
    void noteSuccess(cand.accountId, cand.upstreamModel);
    answeredBy(thread, answering, noted);
    const notes: string[] = noted ? ["told the model it was taking over"] : [];
    const repaired = () => void notes.push("repaired a tool call written as text");
    pin(thread, target, `${cand.accountId}:${cand.upstreamModel}`, hasCacheMarks(body));
    if (print) noteAnswered(print, requestId);
    if (conversation && choice) remember(conversation, { route: choice.route, why: choice.why });
    if (body.stream === true && upstream.body) {
      // Pass SSE through untouched while keeping a tail to read the final usage chunk.
      let tail = "";
      const dec = new TextDecoder();
      const tap = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, ctl) {
          tail = (tail + dec.decode(chunk, { stream: true })).slice(-4096);
          ctl.enqueue(chunk);
        },
        flush() {
          const m = [...tail.matchAll(/"prompt_tokens":\s*(\d+)[^}]*?"completion_tokens":\s*(\d+)/g)].pop();
          const tin = m ? +m[1] : null;
          const tout = m ? +m[2] : null;
          const cachedTokens = Number([...tail.matchAll(/"cached_tokens":\s*(\d+)/g)].pop()?.[1]) || null;
          if (bandit) {
            releaseLease();
            void engineSuccess(cand, tin, tout);
          }
          void costOf(cand.accountId, cand.upstreamModel, tin, tout).then((cost) => log(started, 200, cand.accountId, { upstreamModel: cand.upstreamModel, ttftMs: firstWordsMs, cachedTokens, tokensIn: tin, tokensOut: tout, fallbackCount, cost, notes: notes.join("; ") || null }));
        },
      });
      const reply = offered.size ? upstream.body.pipeThrough(repairStream(offered, repaired)) : upstream.body;
      return new Response(reply.pipeThrough(tidyStream()).pipeThrough(tap), {
        status: 200,
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", ...meta },
      });
    }

    const json = (await upstream.json()) as { usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } };
    if (bandit) releaseLease();
    if (emptyReply(json)) {
      if (bandit) {
        hops.push(hopOf(cand, "empty", started, attemptLoop.startedAt));
        const r = await engineFailure(cand, { status: "empty" }, null, otherKeys(cand, fallbackCount));
        if (r) skips.add(r.classification.skip, cand);
      }
      // "success" with nothing in it: counted as a failure, and the next model is asked
      await Promise.all([noteFailure(cand.accountId, cand.upstreamModel, 502), log(started, 502, cand.accountId, { upstreamModel: cand.upstreamModel, error: EMPTY_ANSWER, fallbackCount })]);
      last = { status: 502, text: JSON.stringify(oaiError(EMPTY_ANSWER, "server_error")), contentType: "application/json" };
      continue;
    }
    if (repairReply(json, offered)) repaired();
    const tin = json.usage?.prompt_tokens ?? null;
    const tout = json.usage?.completion_tokens ?? null;
    if (bandit) void engineSuccess(cand, tin, tout);
    const flaw: string | null = quality.checkReplies && !internal ? replyFlaw(json, body, offered) : null;
    const at = resolved.candidates.indexOf(cand);
    // one more try only, on the strongest model left
    if (flaw && !kept && at < resolved.candidates.length - 1) {
      const rest = resolved.candidates.slice(at + 1).sort((a, b) => intelligenceOf(b.upstreamModel) - intelligenceOf(a.upstreamModel));
      resolved.candidates.splice(at + 1, rest.length, ...rest);
      await log(started, 200, cand.accountId, { upstreamModel: cand.upstreamModel, tokensIn: tin, tokensOut: tout, fallbackCount, redone: true, notes: `asked another model because ${flaw}`, cost: await costOf(cand.accountId, cand.upstreamModel, tin, tout) });
      kept = c.json(json, 200, meta);
      continue;
    }
    await log(started, 200, cand.accountId, { upstreamModel: cand.upstreamModel, cachedTokens: json.usage?.prompt_tokens_details?.cached_tokens || null, tokensIn: tin, tokensOut: tout, fallbackCount, notes: notes.join("; ") || null, cost: await costOf(cand.accountId, cand.upstreamModel, tin, tout) });
    return c.json(json, 200, meta);
  }

  // Everything said "too many requests": if the first of them is back within moments, go round once more.
  if (kept) return kept;
  if (last?.status === 429 && !waited) {
    const again = await resolve(target, { ...wanted, peek: true });
    if (!again.ok && (await pause(c, again.retryInMs))) return handleChat(c, keyId, asked, onStatus, true);
  }

  // Every candidate failed: surface the last upstream error (keeps 429 semantics for clients).
  await keepFailed(lastLogId, asked);
  if (last) return new Response(last.text, { status: last.status, headers: { "content-type": last.contentType, "x-ai-routes-fallbacks": String(attempts - 1), ...trailHeaders(), ...(stoppedBy ? { "x-fallback-stopped": stoppedBy } : {}) } });
  return c.json(oaiError("No upstream attempted", "server_error"), 503);
}
