import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "33".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let port = 0;
let providerId = 0;
let accountId = 0;
let seenModels: string[] = [];
let rateRemaining = "7";

const J = (method: string, body?: unknown) => ({ method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const api = async (path: string, init?: RequestInit) => app.request(path, init);
const makeKey = async (extra: object = {}) => (await (await api("/api/keys", J("POST", { name: "k", ...extra }))).json()) as { id: number; key: string };
const chatWith = (key: string, body: object) =>
  app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ messages: [{ role: "user", content: "hi" }], ...body }) });

beforeAll(async () => {
  const mock = new Hono();
  // OpenRouter-style pricing: $0.5 / $1.5 per 1M tokens for "pricey", free for "freebie"
  mock.get("/v1/models", (c) => c.json({ data: [{ id: "pricey", pricing: { prompt: "0.0000005", completion: "0.0000015" } }, { id: "freebie", pricing: { prompt: "0", completion: "0" } }, { id: "gpt-4o-vision" }, { id: "plain-text" }] }));
  mock.post("/v1/chat/completions", async (c) => {
    const b = await c.req.json();
    seenModels.push(b.model);
    return c.json({ choices: [{ message: { role: "assistant", content: "ok" } }], usage: { prompt_tokens: 1000, completion_tokens: 2000 } }, 200, { "x-ratelimit-limit-requests": "10", "x-ratelimit-remaining-requests": rateRemaining, "x-ratelimit-reset-requests": "30s" });
  });
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  port = (upstream.address() as AddressInfo).port;
  const { migrateDb } = await import("../src/db/migrate.js");
  await migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  providerId = (await (await api("/api/providers", J("POST", { name: "Mock", baseUrl: `http://127.0.0.1:${port}/v1` }))).json()).id;
  accountId = (await (await api("/api/accounts", J("POST", { providerId, label: "main", apiKey: "sk-x", planKind: "paid" }))).json()).id;
});
afterAll(() => upstream.close());

describe("helpers", async () => {
  const lim = await import("../src/gateway/limits.js");
  it("detects images in messages", () => {
    expect(lim.hasImages({ messages: [{ role: "user", content: [{ type: "text", text: "x" }, { type: "image_url", image_url: { url: "data:..." } }] }] })).toBe(true);
    expect(lim.hasImages({ messages: [{ role: "user", content: "plain" }] })).toBe(false);
    expect(lim.hasImages({})).toBe(false);
  });
  it("matches allowed model names, with a trailing wildcard", () => {
    expect(lim.modelAllowedForKey(null, "anything")).toBe(true);
    expect(lim.modelAllowedForKey(["best"], "BEST")).toBe(true);
    expect(lim.modelAllowedForKey(["Groq/*"], "groq/llama")).toBe(true);
    expect(lim.modelAllowedForKey(["Groq/*"], "Cohere/x")).toBe(false);
  });
  it("reads rate-limit headers and reset durations", () => {
    expect(lim.resetMs("1m30s")).toBe(90_000);
    expect(lim.resetMs("250ms")).toBe(250);
    expect(lim.resetMs("12")).toBe(12_000);
    expect(lim.resetMs("nonsense")).toBeNull();
    const r = lim.parseRateHeaders(new Headers({ "x-ratelimit-limit-requests": "30", "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "2s" }));
    expect(r).toMatchObject({ reqLimit: 30, reqRemaining: 0, resetMs: 2000 });
    expect(lim.parseRateHeaders(new Headers())).toBeNull();
  });
});

describe("prices and cost", () => {
  it("reads per-1M prices from the model list and logs an estimated cost", async () => {
    const models = await (await api(`/api/accounts/${accountId}/models?refresh=1`)).json();
    const pricey = models.details.find((m: { id: string }) => m.id === "pricey");
    expect(pricey).toMatchObject({ priceIn: 0.5, priceOut: 1.5, free: false });
    const k = await makeKey();
    expect((await chatWith(k.key, { model: "Mock/pricey" })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    const logs = await (await api("/api/logs?limit=5")).json();
    // 1000 in * 0.5/1M + 2000 out * 1.5/1M = 0.0005 + 0.003
    expect(logs[0].cost).toBeCloseTo(0.0035, 6);
    expect((await chatWith(k.key, { model: "Mock/freebie" })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    expect((await (await api("/api/logs?limit=1")).json())[0].cost).toBe(0);
    const stats = await (await api("/api/stats")).json();
    expect(stats.cost).toBeGreaterThan(0.003);
  });

  it("lets you set a price by hand, and sync keeps it", async () => {
    expect((await api(`/api/accounts/${accountId}/models/price`, J("PATCH", { model: "plain-text", priceIn: 2, priceOut: 4 }))).status).toBe(200);
    await api(`/api/accounts/${accountId}/sync`, J("POST"));
    const models = await (await api(`/api/accounts/${accountId}/models`)).json();
    expect(models.details.find((m: { id: string }) => m.id === "plain-text")).toMatchObject({ priceIn: 2, priceOut: 4, priceManual: true });
  });
});

describe("gateway key limits", () => {
  it("limits requests per minute", async () => {
    const k = await makeKey({ rpm: 2 });
    expect((await chatWith(k.key, { model: "Mock/freebie" })).status).toBe(200);
    expect((await chatWith(k.key, { model: "Mock/freebie" })).status).toBe(200);
    const third = await chatWith(k.key, { model: "Mock/freebie" });
    expect(third.status).toBe(429);
    expect((await third.json()).error.message).toMatch(/2 requests per minute/);
  });

  it("restricts which models a key may use, in /v1/models too", async () => {
    const k = await makeKey({ allowedModels: ["Mock/freebie"] });
    expect((await chatWith(k.key, { model: "Mock/pricey" })).status).toBe(403);
    expect((await chatWith(k.key, { model: "Mock/freebie" })).status).toBe(200);
    const list = await (await app.request("/v1/models", { headers: { authorization: `Bearer ${k.key}` } })).json();
    expect(list.data.map((m: { id: string }) => m.id)).toEqual(["Mock/freebie"]);
  });

  it("refuses an expired key and stops at a daily token cap", async () => {
    const expired = await makeKey({ expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect((await chatWith(expired.key, { model: "Mock/freebie" })).status).toBe(401);
    const capped = await makeKey({ dailyTokens: 2500 });
    expect((await chatWith(capped.key, { model: "Mock/freebie" })).status).toBe(200); // 3000 tokens used
    await new Promise((r) => setTimeout(r, 50));
    const next = await chatWith(capped.key, { model: "Mock/freebie" });
    expect(next.status).toBe(429);
    expect((await next.json()).error.message).toMatch(/tokens/);
  });

  it("shows per-key usage and lets limits be edited", async () => {
    const k = await makeKey({ dailyBudgetUsd: 5 });
    await chatWith(k.key, { model: "Mock/pricey" });
    await new Promise((r) => setTimeout(r, 50));
    const row = (await (await api("/api/keys")).json()).find((x: { id: number }) => x.id === k.id);
    expect(row.usage.requests).toBe(1);
    expect(row.usage.cost).toBeCloseTo(0.0035, 6);
    expect(row).not.toHaveProperty("keyHash");
    const patched = await (await api(`/api/keys/${k.id}`, J("PATCH", { dailyBudgetUsd: null, rpm: 9 }))).json();
    expect(patched).toMatchObject({ dailyBudgetUsd: null, rpm: 9 });
  });
});

describe("account budget and provider quota", () => {
  it("remembers the provider's rate-limit headers", async () => {
    const k = await makeKey();
    rateRemaining = "7";
    await chatWith(k.key, { model: "Mock/freebie" });
    await new Promise((r) => setTimeout(r, 80));
    const acc = (await (await api("/api/accounts")).json()).find((a: { id: number }) => a.id === accountId);
    expect(acc).toMatchObject({ rlReqLimit: 10, rlReqRemaining: 7 });
  });

  it("rests a model the provider says is exhausted", async () => {
    const k = await makeKey();
    rateRemaining = "0";
    await chatWith(k.key, { model: "Mock/freebie" });
    await new Promise((r) => setTimeout(r, 80));
    const acc = (await (await api("/api/accounts")).json()).find((a: { id: number }) => a.id === accountId);
    expect(acc.resting).toMatchObject([{ model: "freebie" }]);
    const blocked = await chatWith(k.key, { model: "Mock/freebie" });
    expect(blocked.status).toBe(429);
    await api(`/api/accounts/${accountId}`, J("PATCH", { clearCooldown: true }));
    rateRemaining = "7";
  });

  it("stops using an account over its monthly budget and raises alerts", async () => {
    const k = await makeKey();
    await api(`/api/accounts/${accountId}`, J("PATCH", { monthlyBudgetUsd: 0.001 })); // already spent more than this on "pricey"
    const res = await chatWith(k.key, { model: "Mock/freebie" });
    expect(res.status).toBe(429);
    expect((await res.json()).error.message).toMatch(/monthly budget/);
    const alerts = await (await api("/api/alerts")).json();
    expect(alerts.some((a: { kind: string; level: string }) => a.kind === "budget" && a.level === "error")).toBe(true);
    await api(`/api/accounts/${accountId}`, J("PATCH", { monthlyBudgetUsd: null }));
    expect((await chatWith(k.key, { model: "Mock/freebie" })).status).toBe(200);
  });
});

describe("vision-aware routing", () => {
  it("puts vision-capable models first when the request has an image", async () => {
    await api("/api/routes", J("POST", { alias: "mixed", strategy: "priority", targets: [{ providerId, upstreamModel: "plain-text" }, { providerId, upstreamModel: "gpt-4o-vision" }] }));
    const k = await makeKey();
    seenModels = [];
    await chatWith(k.key, { model: "mixed", messages: [{ role: "user", content: [{ type: "text", text: "what is this" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] }] });
    expect(seenModels[0]).toBe("gpt-4o-vision");
    seenModels = [];
    await chatWith(k.key, { model: "mixed" });
    expect(seenModels[0]).toBe("plain-text"); // no image: normal priority order
  });
});

describe("playground progress stream", () => {
  const events = async (body: object) => {
    const res = await api("/api/playground/chat?progress=1", J("POST", { messages: [{ role: "user", content: "hi" }], ...body }));
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    return text.split("\n").filter((l) => l.startsWith("data:") && !l.includes("[DONE]")).map((l) => JSON.parse(l.slice(5)));
  };
  it("says what it is doing, then carries the answer", async () => {
    const list = await events({ model: "Mock/freebie" });
    const types = list.filter((e) => e.ai_routes).map((e) => e.ai_routes.type);
    expect(types).toEqual(["plan", "try", "answer"]);
    expect(list.find((e) => e.ai_routes?.type === "answer").ai_routes).toMatchObject({ provider: "Mock", model: "freebie", account: "main" });
    expect(list.at(-1).choices[0].message.content).toBe("ok");
  });
  it("reports the error when nothing can answer", async () => {
    const list = await events({ model: "Nope/none" });
    expect(list.at(-1).ai_routes).toMatchObject({ type: "error", status: 404 });
  });
});

describe("backup and restore", () => {
  it("round-trips providers, accounts, routes and keys, and keeps ids usable", async () => {
    const before = await (await api("/api/backup")).json();
    expect(before).toMatchObject({ app: "ai-routes", version: 1 });
    expect(JSON.stringify(before)).not.toContain("sk-x"); // credentials stay encrypted
    expect(before.data.providers.length).toBe(1);
    await api(`/api/providers/${providerId}`, { method: "DELETE" });
    expect((await (await api("/api/providers")).json()).length).toBe(0);
    const res = await api("/api/restore", J("POST", before));
    expect(res.status).toBe(200);
    expect((await (await api("/api/providers")).json()).length).toBe(1);
    expect((await (await api("/api/routes")).json()).some((r: { alias: string }) => r.alias === "mixed")).toBe(true);
    // restored keys still work, and new rows get fresh ids
    const k = await makeKey();
    expect((await chatWith(k.key, { model: "Mock/freebie" })).status).toBe(200);
    const again = await (await api("/api/providers", J("POST", { name: "Second", baseUrl: "https://example.com/v1" }))).json();
    expect(again.id).toBeGreaterThan(providerId);
  });

  it("rejects a file that is not a backup, and changes nothing", async () => {
    const res = await api("/api/restore", J("POST", { hello: "world" }));
    expect(res.status).toBe(400);
    expect((await (await api("/api/providers")).json()).length).toBeGreaterThan(0);
  });
});
