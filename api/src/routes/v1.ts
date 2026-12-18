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
import { cacheKey, cached, keep } from "../lib/response-cache.js";
import { tidyStream } from "../gateway/stream-tidy.js";
import { EMPTY_ANSWER, emptyReply, untilFirstData } from "../gateway/first-data.js";
import { answeredBy, needsNote, withNote } from "../gateway/handoff.js";
import { repairReply, repairStream, toolNames } from "../gateway/tool-repair.js";
import { AUTO, conversationId, pickRoute, recall, remember, tokenParts, isFollowUp, pin, pinned } from "../gateway/auto-pick.js";
import { listRouteAliases, resolve } from "../gateway/router.js";
import { MERGE, mergeAnswers } from "../gateway/merge.js";
import { noteFailure, noteSuccess, noteTokenAllowance, recordRate } from "../gateway/model-limits.js";
import { disabledModels, filterByAccess } from "../gateway/model-access.js";
import { firstReplySeconds, modelRejected, shouldFallback, tooBigForProvider, preferToolModels, rememberNoTools, toolsRefused } from "../gateway/strategies.js";
import { getAdapter } from "../providers/registry.js";
import { chatToCompletion, completionStream, completionToChat, promptOf } from "../gateway/completions.js";
import { anthropicErrorType, anthropicToOpenAI, openAIErrorMessage, openAIStreamToAnthropic, openAIStreamToResponses, openAIToAnthropic, openAIToResponses, responsesToOpenAI } from "../gateway/compat.js";
import { checkKey, costOf, estimateTokens, inputCost, hasImages, modelAllowedForKey, parseRateHeaders, touchKey } from "../gateway/limits.js";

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
  const data =
    !allowed?.length && routeNames.length && c.req.query("all") !== "1"
      ? routeNames.map((id) => ({ id, object: "model" as const, owned_by: "ai-routes" }))
      : (await collectModels(allowed)).filter((m) => modelAllowedForKey(allowed, m.id));
  if (!c.req.header("anthropic-version")) return c.json({ object: "list", data });
  // Claude apps only list models whose name looks like Claude's, so give each a "claude-" name.
  const named = data.map((m) => ({ type: "model", id: `claude-${m.id}`, display_name: m.id, created_at: "2026-01-01T00:00:00Z" }));
  return c.json({ data: named, has_more: false, first_id: named[0]?.id ?? null, last_id: named.at(-1)?.id ?? null });
});

/** Undo the "claude-" prefix given out above. A real route or model name that starts that way is left alone. */
async function realName(model: string) {
  if (!model.startsWith("claude-")) return model;
  const routeNames = (await listRouteAliases()).map((a) => a.toLowerCase());
  if (routeNames.includes(model.toLowerCase())) return model;
  const rest = model.slice("claude-".length);
  return rest.includes("/") || rest === AUTO || routeNames.includes(rest.toLowerCase()) ? rest : model;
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
        const infos = filterByAccess(acc, await getAdapter(p.type).listModelInfo(p.baseUrl, decrypt(acc.encryptedCredential), acc.authMethod)).filter((m) => !off.has(`${acc.id}:${m.id}`));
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
  const raw = await c.req.text();
  const key = cacheKey(`${c.get("keyId")}\n${JSON.stringify(c.get("key").allowedModels)}`, c.req.path, raw);
  if (!key) return next();
  const hit = cached(key);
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

v1.post("/chat/completions", async (c) => {
  let body: Record<string, unknown>;
  try {
    body = await c.req.json();
  } catch {
    return c.json(oaiError("Body must be JSON"), 400);
  }
  if (typeof body.model === "string") body.model = await realName(body.model);
  const verdict = await checkKey(c.get("key"), typeof body.model === "string" ? body.model : null);
  if (!verdict.ok) return c.json(oaiError(verdict.message, verdict.type), verdict.status as 429);
  return handleChat(c, c.get("keyId"), body);
});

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
      up = await adapter.post(path, { baseUrl: cand.provider.baseUrl, apiKey: decrypt(cand.account.encryptedCredential), auth: cand.account.authMethod, body: opts.build(cand.upstreamModel), signal: c.req.raw.signal });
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
for (const [path, label] of [["/rerank", "reranking"], ["/videos/generations", "video generation"], ["/search", "web search"]] as const) {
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
  const real = await realName(model);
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

export async function handleChat(c: Context, keyId: number | null, body: Record<string, unknown>, onStatus?: ChatStatus, waited = false): Promise<Response> {
  const model = typeof body.model === "string" ? body.model : "";
  if (!model) return c.json(oaiError("model is required"), 400);

  if (MERGE.test(model)) {
    const route = model.replace(MERGE, "");
    if (!(await listRouteAliases()).some((a) => a.toLowerCase() === route.toLowerCase())) return c.json(oaiError(`"merge/" and "fusion/" go before a route name, and there is no route "${route}"`), 404);
    const found = await resolve(route, { tokens: estimateTokens(body) });
    // one model from each provider where possible, so the drafts really differ
    const seen = new Set<number>();
    const picks = found.ok ? found.candidates.filter((x) => !seen.has(x.provider.id) && seen.add(x.provider.id)) : [];
    return mergeAnswers(async (b) => handleChat(c, keyId, b), body, route, picks.map((x) => `${x.provider.name}/${x.upstreamModel}`));
  }

  body = dropEmptyTurns(body);
  const asked = body;
  const saver = await getSaver();
  // Each step reports what it left out, so the Savings page can say which one earned it.
  const savings: { toolOutput?: number; tools?: number; repeats?: number } = {};
  const step = (name: keyof typeof savings, run: (b: Record<string, unknown>) => { body: Record<string, unknown>; savedTokens: number }) => {
    const r = run(body);
    body = r.body;
    if (r.savedTokens > 0) savings[name] = r.savedTokens;
  };
  if (saver.dropRepeats) step("repeats", dropRepeats);
  if (saver.shortenToolOutput) step("toolOutput", shortenToolOutput);
  if (saver.trimTools) step("tools", shortenTools);
  const shortened = { savedTokens: Object.values(savings).reduce((a, b) => a + b, 0) };
  if (body.n === 1) delete body.n; // the default anyway, and some models refuse the field
  const parts = tokenParts(body);
  let picked: string | null = null; // for "auto": the route chosen, and why

  const threadId = conversationId(keyId, body);
  let lastLogId: number | undefined; // the failure a kept copy of the request belongs to
  const log = async (started: number, status: number, accountId: number | null, extra: Partial<typeof usageLogs.$inferInsert> = {}) => {
    const ok = status < 300;
    const savedUsd = ok && accountId && shortened.savedTokens > 0 && extra.upstreamModel ? await inputCost(accountId, extra.upstreamModel, shortened.savedTokens).catch(() => null) : null;
    return db
      .insert(usageLogs)
      .values({ gatewayKeyId: keyId, accountId, model, status, latencyMs: Date.now() - started, picked, conversation: threadId, ...(ok ? { tokenParts: parts, savedTokens: shortened.savedTokens, savings, savedUsd } : {}), ...extra })
      .returning({ id: usageLogs.id })
      .then((rows) => void (lastLogId = rows[0]?.id))
      .catch((e) => console.error("usage log failed", e));
  };

  let target = model;
  let conversation: string | null = null;
  let choice: { route: string; why: string } | null = null;
  if (model.toLowerCase() === AUTO) {
    const aliases = await listRouteAliases();
    if (!aliases.some((a) => a.toLowerCase() === AUTO)) {
      conversation = conversationId(keyId, body);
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

  const thread = conversationId(keyId, body);
  const wanted = { vision: hasImages(body), tokens: estimateTokens(body), tools: Array.isArray(body.tools) && body.tools.length > 0, prefer: isFollowUp(body) ? pinned(thread, target) : undefined };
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

  for (const cand of resolved.candidates) {
    if (attempts >= MAX_ATTEMPTS) break;
    const fallbackCount = attempts++;
    const started = Date.now();
    let upstream: Response;
    let firstWordsMs: number | null = null; // streamed answers: how long until the first words
    const who = { provider: cand.provider.name, model: cand.upstreamModel, account: cand.account.label, accountId: cand.accountId, attempt: fallbackCount + 1 };
    onStatus?.({ type: "try", ...who });
    // A provider that doesn't start answering gets a time limit, but only while there is something else to try.
    const slow = new AbortController();
    const seconds = Number(process.env.FIRST_REPLY_SECONDS) || saver.firstReplySeconds || firstReplySeconds(body.stream === true, estimateTokens(body));
    const answering = `${cand.provider.id}:${cand.upstreamModel}`;
    const noted = needsNote(thread, answering, body);
    const timer = fallbackCount + 1 < Math.min(MAX_ATTEMPTS, resolved.candidates.length) ? setTimeout(() => slow.abort(new Error(`No reply within ${seconds} seconds`)), seconds * 1000) : undefined;
    try {
      upstream = await getAdapter(cand.provider.type).chat({
        baseUrl: cand.provider.baseUrl,
        apiKey: decrypt(cand.account.encryptedCredential),
        auth: cand.account.authMethod,
        model: cand.upstreamModel,
        body: noted ? withNote(body) : body,
        signal: AbortSignal.any([c.req.raw.signal, slow.signal]),
      });
      // a stream that opens and then stays silent is as slow as one that never opens
      if (body.stream === true && upstream.ok) upstream = await untilFirstData(upstream, AbortSignal.any([c.req.raw.signal, slow.signal]));
      firstWordsMs = Date.now() - started;
    } catch (e) {
      if (c.req.raw.signal.aborted) return c.body(null, 499 as 400); // client went away: no penalty
      onStatus?.({ type: "fail", ...who, status: 502, message: "could not reach the provider", more: fallbackCount + 1 < Math.min(MAX_ATTEMPTS, resolved.candidates.length) });
      const status = slow.signal.aborted ? 504 : 502;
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
      const otherModel = (tooBig || modelRejected(upstream.status, reason)) && resolved.candidates.slice(fallbackCount + 1, MAX_ATTEMPTS).some((n) => n.upstreamModel !== cand.upstreamModel || n.provider.id !== cand.provider.id);
      onStatus?.({ type: "fail", ...who, status: upstream.status, message: reason, more: ((!tooBig && shouldFallback(upstream.status)) || otherModel) && fallbackCount + 1 < Math.min(MAX_ATTEMPTS, resolved.candidates.length) });
      await log(started, upstream.status, cand.accountId, { upstreamModel: cand.upstreamModel, error: text.slice(0, 500), fallbackCount });
      last = { status: upstream.status, text, contentType };
      if (!tooBig && shouldFallback(upstream.status)) {
        await noteTokenAllowance(cand.accountId, cand.upstreamModel, text);
        await noteFailure(cand.accountId, cand.upstreamModel, upstream.status, upstream.headers.get("retry-after"));
        continue;
      }
      if (otherModel) continue;
      await keepFailed(lastLogId, asked);
      return new Response(text, { status: upstream.status, headers: { "content-type": contentType } }); // client error with nothing else to try
    }

    // Who actually answered (URL-encoded so any name is a safe header value)
    const meta = {
      "x-ai-routes-account": String(cand.accountId),
      "x-ai-routes-account-label": encodeURIComponent(cand.account.label),
      "x-ai-routes-provider": encodeURIComponent(cand.provider.name),
      "x-ai-routes-model": encodeURIComponent(cand.upstreamModel),
      "x-ai-routes-fallbacks": String(fallbackCount),
    };

    onStatus?.({ type: "answer", ...who });
    void noteSuccess(cand.accountId, cand.upstreamModel);
    answeredBy(thread, answering, noted);
    const notes: string[] = noted ? ["told the model it was taking over"] : [];
    const repaired = () => void notes.push("repaired a tool call written as text");
    pin(thread, target, `${cand.accountId}:${cand.upstreamModel}`);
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
          void costOf(cand.accountId, cand.upstreamModel, tin, tout).then((cost) => log(started, 200, cand.accountId, { upstreamModel: cand.upstreamModel, ttftMs: firstWordsMs, tokensIn: tin, tokensOut: tout, fallbackCount, cost, notes: notes.join("; ") || null }));
        },
      });
      const reply = offered.size ? upstream.body.pipeThrough(repairStream(offered, repaired)) : upstream.body;
      return new Response(reply.pipeThrough(tidyStream()).pipeThrough(tap), {
        status: 200,
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", ...meta },
      });
    }

    const json = (await upstream.json()) as { usage?: { prompt_tokens?: number; completion_tokens?: number } };
    if (emptyReply(json)) {
      // "success" with nothing in it: counted as a failure, and the next model is asked
      await Promise.all([noteFailure(cand.accountId, cand.upstreamModel, 502), log(started, 502, cand.accountId, { upstreamModel: cand.upstreamModel, error: EMPTY_ANSWER, fallbackCount })]);
      last = { status: 502, text: JSON.stringify(oaiError(EMPTY_ANSWER, "server_error")), contentType: "application/json" };
      continue;
    }
    if (repairReply(json, offered)) repaired();
    const tin = json.usage?.prompt_tokens ?? null;
    const tout = json.usage?.completion_tokens ?? null;
    await log(started, 200, cand.accountId, { upstreamModel: cand.upstreamModel, tokensIn: tin, tokensOut: tout, fallbackCount, notes: notes.join("; ") || null, cost: await costOf(cand.accountId, cand.upstreamModel, tin, tout) });
    return c.json(json, 200, meta);
  }

  // Everything said "too many requests": if the first of them is back within moments, go round once more.
  if (last?.status === 429 && !waited) {
    const again = await resolve(target, { ...wanted, peek: true });
    if (!again.ok && (await pause(c, again.retryInMs))) return handleChat(c, keyId, asked, onStatus, true);
  }

  // Every candidate failed: surface the last upstream error (keeps 429 semantics for clients).
  await keepFailed(lastLogId, asked);
  if (last) return new Response(last.text, { status: last.status, headers: { "content-type": last.contentType, "x-ai-routes-fallbacks": String(attempts - 1) } });
  return c.json(oaiError("No upstream attempted", "server_error"), 503);
}
