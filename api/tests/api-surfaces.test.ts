import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "77".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let gwKey = "";
let gwKey2 = "";
let hits = 0;
let lastBody: Record<string, any> = {};
let finish = "stop";
let counter = 0;

const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const chat = (body: object, headers: Record<string, string> = {}, key = () => gwKey) =>
  app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key()}`, ...headers }, body: JSON.stringify({ model: "smart", messages: [{ role: "user", content: "hi" }], ...body }) });
const mcp = async (method: string, params: object = {}, token = () => gwKey) =>
  (await (await app.request("/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()) as any;

beforeAll(async () => {
  const mock = new Hono();
  mock.post("/p/v1/chat/completions", async (c) => {
    hits++;
    lastBody = await c.req.json();
    counter++;
    return c.json({ id: `r${counter}`, choices: [{ index: 0, message: { role: "assistant", content: `answer ${counter}` }, finish_reason: finish }], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } });
  });
  for (const path of ["moderations", "videos/generations", "rerank"]) {
    mock.post(`/p/v1/${path}`, async (c) => {
      hits++;
      lastBody = await c.req.json();
      return c.json({ ok: path, model: lastBody.model });
    });
  }
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  const port = (upstream.address() as AddressInfo).port;
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  const p = await (await app.request("/api/providers", j({ name: "P", baseUrl: `http://127.0.0.1:${port}/p/v1` }))).json();
  await app.request("/api/accounts", j({ providerId: p.id, label: "P", apiKey: "k", planKind: "free" }));
  await app.request("/api/routes", j({ alias: "smart", strategy: "priority", targets: [{ providerId: p.id, upstreamModel: "m" }] }));
  gwKey = (await (await app.request("/api/keys", j({ name: "one" }))).json()).key;
  gwKey2 = (await (await app.request("/api/keys", j({ name: "two" }))).json()).key;
});
beforeEach(() => {
  hits = 0;
  finish = "stop";
  lastBody = {};
});
afterAll(() => upstream.close());

describe("moderation, video and rerank go to a provider that offers them (T5.1)", () => {
  it.each([["/v1/moderations", "moderations"], ["/v1/videos/generations", "videos/generations"], ["/v1/rerank", "rerank"]])("%s", async (path, upstreamPath) => {
    const r = await app.request(path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${gwKey}` }, body: JSON.stringify({ model: "P/some-model", input: "text" }) });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: upstreamPath, model: "some-model" });
  });
  it("needs a model and a JSON body, like the others", async () => {
    const h = { "content-type": "application/json", authorization: `Bearer ${gwKey}` };
    expect((await app.request("/v1/moderations", { method: "POST", headers: h, body: "{}" })).status).toBe(400);
    expect((await app.request("/v1/moderations", { method: "POST", headers: h, body: "nope" })).status).toBe(400);
    expect((await app.request("/v1/moderations", { method: "POST", body: "{}" })).status).toBe(401);
  });
});

describe("n answers (T5.2)", () => {
  it("n of 3 asks three times, returns three numbered choices and adds up the usage", async () => {
    const r = await chat({ n: 3 });
    expect(r.status).toBe(200);
    const j2 = await r.json();
    expect(hits).toBe(3);
    expect(j2.choices.map((c: any) => c.index)).toEqual([0, 1, 2]);
    expect(new Set(j2.choices.map((c: any) => c.message.content)).size).toBe(3);
    expect(j2.usage).toEqual({ prompt_tokens: 9, completion_tokens: 12, total_tokens: 21 });
    expect(lastBody.n).toBeUndefined(); // each request is for one answer
    expect(r.headers.get("x-ai-routes-choices")).toBe("3/3");
  });
  it("n of 1 or none is an ordinary request; more than 8 or a bad value is refused", async () => {
    await chat({ n: 1 });
    expect(hits).toBe(1);
    hits = 0;
    await chat({});
    expect(hits).toBe(1);
    for (const n of [0, 9, 2.5, "3"]) expect((await chat({ n })).status).toBe(400);
  });
  it("is not applied to a stream (a stream is one answer)", async () => {
    await chat({ n: 3, stream: true }).catch(() => undefined);
    expect(hits).toBeLessThanOrEqual(1);
  });
});

describe("what is passed to the provider unchanged (T5.3)", () => {
  it("structured output, sampling, reasoning and output caps reach the provider as sent", async () => {
    const sent = {
      response_format: { type: "json_schema", json_schema: { name: "x", schema: { type: "object", properties: { a: { type: "string" } } } } },
      temperature: 0.3, top_p: 0.9, presence_penalty: 0.2, frequency_penalty: 0.1, seed: 7, stop: ["END"], max_completion_tokens: 321, reasoning_effort: "low", parallel_tool_calls: false,
      tools: [{ type: "function", function: { name: "f", parameters: { type: "object", properties: {} } } }], tool_choice: "auto",
    };
    await chat(sent);
    for (const [k, v] of Object.entries(sent)) expect(lastBody[k], k).toEqual(v);
  });
  it("a plain-text tool call is turned into a real one (the existing repair)", async () => {
    const { repairReply } = await import("../src/gateway/tool-repair.js");
    const reply: any = { choices: [{ message: { role: "assistant", content: '{"name":"f","arguments":{"x":1}}' }, finish_reason: "stop" }] };
    expect(repairReply(reply, new Set(["f"]))).toBe(true);
    expect(reply.choices[0].message.tool_calls[0].function.name).toBe("f");
  });
});

describe("the response cache key (T5.2)", () => {
  it("treats a default written out like a default left out, and ignores the order of fields", async () => {
    const { cacheKey, CACHE_KEY_VERSION } = await import("../src/lib/response-cache.js");
    const a = cacheKey("s", "/v1/chat/completions", JSON.stringify({ model: "m", temperature: 0, messages: [{ role: "user", content: "x" }] }));
    const b = cacheKey("s", "/v1/chat/completions", JSON.stringify({ messages: [{ content: "x", role: "user" }], top_p: 1, n: 1, stream: false, presence_penalty: 0, temperature: 0, model: "m" }));
    expect(a).toBe(b);
    expect(a).not.toBeNull();
    expect(CACHE_KEY_VERSION).toBe("v2");
  });
  it("still tells apart requests that really differ, and keys of another gateway key or path", async () => {
    const { cacheKey } = await import("../src/lib/response-cache.js");
    const base = { model: "m", temperature: 0, messages: [] as unknown[] };
    const k = (o: object, scope = "s", path = "/v1/chat/completions") => cacheKey(scope, path, JSON.stringify({ ...base, ...o }));
    expect(k({})).not.toBe(k({ top_p: 0.5 }));
    expect(k({})).not.toBe(k({ n: 2 }));
    expect(k({})).not.toBe(k({ stream: true }));
    expect(k({})).not.toBe(k({}, "other"));
    expect(k({})).not.toBe(k({}, "s", "/v1/messages"));
  });
  it("only keeps repeatable requests: temperature 0, or embeddings; bad JSON is never kept", async () => {
    const { cacheKey } = await import("../src/lib/response-cache.js");
    expect(cacheKey("s", "/v1/chat/completions", JSON.stringify({ model: "m", temperature: 0.5 }))).toBeNull();
    expect(cacheKey("s", "/v1/chat/completions", JSON.stringify({ model: "m" }))).toBeNull();
    expect(cacheKey("s", "/v1/embeddings", JSON.stringify({ model: "m", input: "x" }))).not.toBeNull();
    expect(cacheKey("s", "/v1/chat/completions", "{not json")).toBeNull();
  });
});

describe("API documentation (T5.4)", () => {
  it("needs no key, and lists the routes the gateway really has", async () => {
    const page = await app.request("/v1/docs");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    const html = await page.text();
    for (const p of ["/v1/chat/completions", "/v1/moderations", "/v1/audio/transcriptions", "/v1/responses", "/v1/messages", "/v1/models"]) expect(html).toContain(p);
    const spec = await (await app.request("/v1/openapi.json")).json();
    expect(spec.openapi).toBe("3.1.0");
    expect(Object.keys(spec.paths["/v1/chat/completions"])).toEqual(["post"]);
    expect(spec.paths["/v1/chat/completions"].post.requestBody.content["application/json"].schema.properties.response_format).toBeDefined();
    expect(spec.paths["/v1/models"].get).toBeDefined();
    expect(spec.paths["/v1/docs"]).toBeUndefined();
  });
  it("loads nothing from anywhere else and runs no script", async () => {
    const html = await (await app.request("/v1/docs")).text();
    expect(html).not.toMatch(/<script|https?:\/\/(?!.*localhost)[a-z0-9.-]+\.[a-z]{2,}\//i);
    expect((await app.request("/v1/docs")).headers.get("content-security-policy")).toContain("default-src 'none'");
  });
  it("every route of the v1 router is in the file, so the list cannot fall behind", async () => {
    const { v1 } = await import("../src/routes/v1.js");
    const spec = await (await app.request("/v1/openapi.json")).json();
    for (const r of v1.routes.filter((x) => x.method !== "ALL")) {
      const path = r.path === "/" ? "/v1/" : `/v1${r.path}`;
      expect(spec.paths[path]?.[r.method.toLowerCase()], `${r.method} ${path}`).toBeDefined();
    }
  });
});

describe("Idempotency-Key (T5.5)", () => {
  const body = { temperature: 0.7, messages: [{ role: "user", content: "idem" }] };
  it("a retry with the same key and content gets the same answer without a second request", async () => {
    const first = await chat(body, { "idempotency-key": "k-1" });
    const a = await first.json();
    expect(hits).toBe(1);
    await new Promise((x) => setTimeout(x, 30));
    const again = await chat(body, { "Idempotency-Key": "k-1" });
    expect(again.status).toBe(200);
    expect(again.headers.get("x-routed-via")).toBe("idempotency");
    expect(await again.json()).toEqual(a);
    expect(hits).toBe(1);
  });
  it("the same key with different content is a 409 and nothing is sent", async () => {
    await chat(body, { "idempotency-key": "k-2" });
    await new Promise((x) => setTimeout(x, 30));
    hits = 0;
    const r = await chat({ ...body, messages: [{ role: "user", content: "different" }] }, { "idempotency-key": "k-2" });
    expect(r.status).toBe(409);
    expect((await r.json()).error.message).toBe("idempotency_key_conflict");
    expect(hits).toBe(0);
  });
  it("a default written out is a different request, as the reference says", async () => {
    await chat(body, { "idempotency-key": "k-3" });
    await new Promise((x) => setTimeout(x, 30));
    expect((await chat({ ...body, top_p: 1 }, { "idempotency-key": "k-3" })).status).toBe(409);
  });
  it("another gateway key can use the same word without meeting this one", async () => {
    await chat(body, { "idempotency-key": "shared-word" });
    await new Promise((x) => setTimeout(x, 30));
    hits = 0;
    const r = await chat(body, { "idempotency-key": "shared-word" }, () => gwKey2);
    expect(r.status).toBe(200);
    expect(r.headers.get("x-routed-via")).not.toBe("idempotency");
    expect(hits).toBe(1);
  });
  it("is ignored for streams, for an empty or over-long key, and a cut-off answer is not kept", async () => {
    const { normalizeIdempotencyKey } = await import("../src/lib/idempotency.js");
    expect(normalizeIdempotencyKey("  ")).toBeNull();
    expect(normalizeIdempotencyKey(undefined)).toBeNull();
    expect(normalizeIdempotencyKey("x".repeat(256))).toBeNull();
    expect(normalizeIdempotencyKey("x".repeat(255))).not.toBeNull();
    expect(normalizeIdempotencyKey(" first , second ")).toBe("first");
    finish = "length";
    await chat({ ...body, messages: [{ role: "user", content: "cut" }] }, { "idempotency-key": "k-len" });
    await new Promise((x) => setTimeout(x, 30));
    hits = 0;
    finish = "stop";
    await chat({ ...body, messages: [{ role: "user", content: "cut" }] }, { "idempotency-key": "k-len" });
    expect(hits).toBe(1); // nothing was kept, so it ran again
  });
  it("stores only a hash, never the client's key, and an expired claim is a miss", async () => {
    const { db } = await import("../src/db/client.js");
    const { idempotencyClaims } = await import("../src/db/schema.js");
    const { lookup, fingerprint, hashIdempotencyKey, store, pruneIdempotency } = await import("../src/lib/idempotency.js");
    const rows = await db.select().from(idempotencyClaims);
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toMatch(/k-1|k-2|shared-word/);
    const h = hashIdempotencyKey(1, "ttl");
    const fp = fingerprint({ model: "m" });
    await store(h, fp, 200, "{}", Date.now() - 2 * 24 * 3600_000); // stored two days ago, expired a day ago
    expect(await lookup(h, fp)).toEqual({ state: "miss" });
    await pruneIdempotency();
    expect((await db.select().from(idempotencyClaims)).some((r) => r.keyHash === h)).toBe(false);
  });
  it("without the header nothing changes", async () => {
    await chat(body);
    await chat(body);
    expect(hits).toBe(2);
  });
});

describe("MCP tools (T5.6)", () => {
  it("lists the existing tools and the new ones, and hides the one that changes things from a gateway key", async () => {
    const names = (await mcp("tools/list")).result.tools.map((t: any) => t.name);
    for (const n of ["free_models", "list_resting", "recent_requests", "usage_summary", "chat", "list_models", "provider_health", "routing_info", "cache_info"]) expect(names).toContain(n);
    expect(names).not.toContain("set_strategy");
  });
  it("chat asks the gateway and says who answered", async () => {
    const r = await mcp("tools/call", { name: "chat", arguments: { prompt: "hello", model: "smart" } });
    const out = JSON.parse(r.result.content[0].text);
    expect(out.answer).toMatch(/^answer \d+$/);
    expect(out.provider).toBe("P");
    expect(out.answeredBy).toBe("m");
  });
  it("chat needs a prompt, and reports a refusal as an error, not a crash", async () => {
    expect((await mcp("tools/call", { name: "chat", arguments: {} })).result.isError).toBe(true);
    const r = await mcp("tools/call", { name: "chat", arguments: { prompt: "x", model: "no-such-route" } });
    expect(r.result.isError).toBe(true);
  });
  it("lists models, provider health, routing info and cache info", async () => {
    const models = JSON.parse((await mcp("tools/call", { name: "list_models", arguments: { limit: 5 } })).result.content[0].text);
    expect(Array.isArray(models)).toBe(true);
    const health = JSON.parse((await mcp("tools/call", { name: "provider_health", arguments: {} })).result.content[0].text);
    expect(health[0]).toMatchObject({ provider: "P", enabled: true, keys: 1, keysEnabled: 1 });
    const info = JSON.parse((await mcp("tools/call", { name: "routing_info", arguments: {} })).result.content[0].text);
    expect(info.engine).toBe("classic");
    expect(info.strategies).toContain("balanced");
    const cache = JSON.parse((await mcp("tools/call", { name: "cache_info", arguments: {} })).result.content[0].text);
    expect(typeof cache.answersKept).toBe("number");
  });
  it("a gateway key cannot change the strategy; an admin can, and only to a real one", async () => {
    expect((await mcp("tools/call", { name: "set_strategy", arguments: { strategy: "fastest" } })).error).toBeDefined();
    process.env.ADMIN_TOKEN = "admin-token-for-test-1234567890";
    try {
      const admin = () => process.env.ADMIN_TOKEN!;
      const ok = await mcp("tools/call", { name: "set_strategy", arguments: { strategy: "fastest" } }, admin);
      expect(JSON.parse(ok.result.content[0].text)).toEqual({ strategy: "fastest" });
      const bad = await mcp("tools/call", { name: "set_strategy", arguments: { strategy: "nonsense" } }, admin);
      expect(bad.result.isError).toBe(true);
      await mcp("tools/call", { name: "set_strategy", arguments: { strategy: "balanced" } }, admin);
    } finally {
      delete process.env.ADMIN_TOKEN;
    }
  });
});
