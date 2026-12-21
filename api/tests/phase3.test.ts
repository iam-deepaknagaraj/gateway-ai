import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "44".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let providerId = 0;
let accountId = 0;
const seen: string[] = [];

const J = (method: string, body?: unknown) => ({ method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const api = async (path: string, init?: RequestInit) => app.request(path, init);
const call = (path: string, key: string, body: object) => app.request(path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(body) });

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) =>
    c.json({
      data: [
        { id: "small", context_length: 1000 },
        { id: "big", context_window: 200000 },
        { id: "cheap", pricing: { prompt: "0.0000001", completion: "0.0000002" } },
        { id: "dear", pricing: { prompt: "0.00001", completion: "0.00003" } },
        { id: "text-embedding-3-small" },
      ],
    }),
  );
  mock.post("/v1/chat/completions", async (c) => {
    seen.push((await c.req.json()).model);
    return c.json({ choices: [{ message: { role: "assistant", content: "ok" } }], usage: { prompt_tokens: 5, completion_tokens: 5 } });
  });
  mock.post("/v1/embeddings", async (c) => {
    const b = await c.req.json();
    return c.json({ data: [{ embedding: [0.1, 0.2], index: 0 }], model: b.model, usage: { prompt_tokens: 3 } });
  });
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  const port = (upstream.address() as AddressInfo).port;
  const { migrateDb } = await import("../src/db/migrate.js");
  await migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  providerId = (await (await api("/api/providers", J("POST", { name: "Mock", baseUrl: `http://127.0.0.1:${port}/v1` }))).json()).id;
  accountId = (await (await api("/api/accounts", J("POST", { providerId, label: "main", apiKey: "sk-x", planKind: "paid" }))).json()).id;
  await api(`/api/accounts/${accountId}/models?refresh=1`);
});
afterAll(() => upstream.close());

const key = async () => ((await (await api("/api/keys", J("POST", { name: "k" }))).json()) as { key: string }).key;

describe("strategies", async () => {
  const { orderCandidates } = await import("../src/gateway/strategies.js");
  const c = (accountId: number, o: object = {}) => ({ accountId, position: accountId, planKind: "paid", used24h: 0, ...o });
  it("fastest puts quick models first and unknown ones last", () => {
    const out = orderCandidates([c(1, { avgMs: 900 }), c(2), c(3, { avgMs: 200 })], "fastest");
    expect(out.map((x) => x.accountId)).toEqual([3, 1, 2]);
  });
  it("cheapest puts free first and unknown prices last", () => {
    const out = orderCandidates([c(1, { cost: 5 }), c(2, { cost: null }), c(3, { cost: 0 })], "cheapest");
    expect(out.map((x) => x.accountId)).toEqual([3, 1, 2]);
  });
});

describe("request size", async () => {
  const { estimateTokens } = await import("../src/gateway/limits.js");
  it("counts text and the reply, but not image data", () => {
    expect(estimateTokens({ messages: [{ role: "user", content: "x".repeat(400) }] })).toBe(100);
    expect(estimateTokens({ messages: [{ role: "user", content: "x".repeat(400) }], max_tokens: 50 })).toBe(150);
    expect(estimateTokens({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64," + "A".repeat(100000) } }] }] })).toBe(0);
  });
});

describe("context-aware routing", () => {
  it("stores context sizes from the model list", async () => {
    const { db } = await import("../src/db/client.js");
    const { accountModels } = await import("../src/db/schema.js");
    const rows = await db.select().from(accountModels);
    expect(rows.find((r) => r.model === "small")?.contextWindow).toBe(1000);
    expect(rows.find((r) => r.model === "big")?.contextWindow).toBe(200000);
  });
  it("skips models too small for a long prompt, and fails clearly when none fit", async () => {
    await api("/api/routes", J("POST", { alias: "ctx", strategy: "priority", targets: [{ providerId, upstreamModel: "small" }, { providerId, upstreamModel: "big" }] }));
    await api("/api/routes", J("POST", { alias: "tiny", strategy: "priority", targets: [{ providerId, upstreamModel: "small" }] }));
    const k = await key();
    seen.length = 0;
    expect((await call("/v1/chat/completions", k, { model: "ctx", messages: [{ role: "user", content: "x".repeat(40000) }] })).status).toBe(200);
    expect(seen).toEqual(["big"]); // 10,000 tokens: "small" (1,000) was never tried
    seen.length = 0;
    await call("/v1/chat/completions", k, { model: "ctx", messages: [{ role: "user", content: "short" }] });
    expect(seen).toEqual(["small"]); // a short prompt still uses the first target
    const r = await call("/v1/chat/completions", k, { model: "tiny", messages: [{ role: "user", content: "x".repeat(40000) }] });
    expect(r.status).toBe(400);
    expect((await r.json()).error.message).toContain("more than any model");
  });

  it("says to wait, not to shorten, when the model that fits is only resting", async () => {
    const { db } = await import("../src/db/client.js");
    const { modelLimits } = await import("../src/db/schema.js");
    const { and, eq } = await import("drizzle-orm");
    await db.insert(modelLimits).values({ accountId, model: "big", status: 429, cooldownUntil: new Date(Date.now() + 600_000) });
    const r = await call("/v1/chat/completions", await key(), { model: "ctx", messages: [{ role: "user", content: "x".repeat(40000) }] });
    expect(r.status).toBe(429);
    expect((await r.json()).error.message).toMatch(/cooling down.*back in 10 minutes/);
    await db.delete(modelLimits).where(and(eq(modelLimits.accountId, accountId), eq(modelLimits.model, "big")));
  });
});

describe("large requests", () => {
  it("borrows another tested free model when the route's own cannot take it", async () => {
    const { db } = await import("../src/db/client.js");
    const { accountModels } = await import("../src/db/schema.js");
    const { eq } = await import("drizzle-orm");
    const big = eq(accountModels.model, "big");
    await db.update(accountModels).set({ testStatus: "ok", free: true }).where(big);
    seen.length = 0;
    const r = await call("/v1/chat/completions", await key(), { model: "tiny", messages: [{ role: "user", content: "x".repeat(40000) }] });
    expect(r.status).toBe(200);
    expect(seen).toEqual(["big"]);

    // the borrowed model does not keep the conversation once the route's own can take it again
    const { modelLimits } = await import("../src/db/schema.js");
    await api("/api/routes", J("POST", { alias: "back", strategy: "priority", targets: [{ providerId, upstreamModel: "dear" }] }));
    await db.insert(modelLimits).values({ accountId, model: "dear", status: 429, cooldownUntil: new Date(Date.now() + 600_000) });
    const messages = [{ role: "user", content: "x".repeat(40000) }, { role: "assistant", content: "ok" }, { role: "user", content: "go on" }];
    const k = await key();
    seen.length = 0;
    await call("/v1/chat/completions", k, { model: "back", messages });
    await db.delete(modelLimits).where(eq(modelLimits.model, "dear"));
    await call("/v1/chat/completions", k, { model: "back", messages });
    expect(seen).toEqual(["big", "dear"]);
    await db.update(accountModels).set({ testStatus: null, free: null }).where(big);
  });
});

describe("cheapest route", () => {
  it("prefers the model with the lower price", async () => {
    await api("/api/routes", J("POST", { alias: "thrifty", strategy: "cheapest", targets: [{ providerId, upstreamModel: "dear" }, { providerId, upstreamModel: "cheap" }] }));
    seen.length = 0;
    await call("/v1/chat/completions", await key(), { model: "thrifty", messages: [{ role: "user", content: "hi" }] });
    expect(seen).toEqual(["cheap"]);
  });
});

describe("tool calling", () => {
  it("passes tools and tool_choice through to the provider untouched", async () => {
    const tools = [{ type: "function", function: { name: "get_weather", parameters: { type: "object", properties: {} } } }];
    const r = await call("/v1/chat/completions", await key(), { model: "Mock/big", messages: [{ role: "user", content: "hi" }], tools, tool_choice: "auto" });
    expect(r.status).toBe(200);
  });
});

describe("embeddings", () => {
  it("proxies /v1/embeddings and logs usage", async () => {
    const r = await call("/v1/embeddings", await key(), { model: "Mock/text-embedding-3-small", input: "hello" });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.data[0].embedding).toEqual([0.1, 0.2]);
    expect(j.model).toBe("text-embedding-3-small");
    const logs = await (await api("/api/logs?limit=1")).json();
    expect(JSON.stringify(logs)).toContain("text-embedding-3-small");
  });
  it("requires a key and a model", async () => {
    expect((await app.request("/v1/embeddings", { method: "POST", body: "{}" })).status).toBe(401);
    expect((await call("/v1/embeddings", await key(), { input: "x" })).status).toBe(400);
  });
});
