import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "44".repeat(32);

import { clearDecisionCache, decide, decisionHeader, lastUserText, parseChoice, sanitizeDecision, type DecisionSettings } from "../src/gateway/engine/decision.js";

const on: DecisionSettings = { enabled: true, model: "D/dm", minConfidence: 0.5, timeoutMs: 300 };
beforeEach(() => clearDecisionCache());

describe("reading a decision", () => {
  it("finds the JSON in a reply with other words around it", () => {
    expect(parseChoice('Sure! {"choice":"Fastest","confidence":0.9} done')).toEqual({ preset: "fastest", confidence: 0.9 });
    expect(parseChoice('{"choice":"smartest","confidence":"0.7"}')).toEqual({ preset: "smartest", confidence: 0.7 });
    expect(parseChoice('{"choice":"cheapest","confidence":1}')).toBeNull();
    expect(parseChoice("no json")).toBeNull();
    expect(parseChoice('{"choice":"fastest"}')).toBeNull();
    expect(parseChoice('{"choice":"fastest","confidence":7}')?.confidence).toBe(1);
  });
  it("uses the newest user message, cut short", () => {
    expect(lastUserText({ messages: [{ role: "user", content: "old" }, { role: "assistant", content: "x" }, { role: "user", content: "  new  " }] })).toBe("new");
    expect(lastUserText({ messages: [{ role: "user", content: [{ type: "text", text: "a" }, { type: "image_url" }] }] })).toBe("a");
    expect(lastUserText({ messages: [{ role: "user", content: "x".repeat(5000) }] }).length).toBe(1500);
    expect(lastUserText({})).toBe("");
  });
  it("settings: only a Provider/model name, bounded numbers", () => {
    expect(sanitizeDecision({ model: "nope" }).model).toBeNull();
    expect(sanitizeDecision({ model: "A/b" }).model).toBe("A/b");
    expect(sanitizeDecision({ minConfidence: 2 }).minConfidence).toBe(0.5);
    expect(sanitizeDecision({ timeoutMs: 5 }).timeoutMs).toBe(1500);
    expect(sanitizeDecision({ enabled: true }).enabled).toBe(true);
  });
});

describe("deciding", () => {
  it("a sure answer picks the preset", async () => {
    expect(await decide("hello", on, async () => '{"choice":"fastest","confidence":0.8}')).toEqual({ preset: "fastest", fallback: null });
  });
  it("falls back to balanced when unsure, slow, broken or switched off", async () => {
    expect(await decide("a", on, async () => '{"choice":"fastest","confidence":0.3}')).toEqual({ preset: "balanced", fallback: "low-confidence" });
    expect(await decide("b", on, () => new Promise((r) => setTimeout(() => r('{"choice":"fastest","confidence":1}'), 900)))).toEqual({ preset: "balanced", fallback: "slow" });
    expect(await decide("c", on, async () => "gibberish")).toEqual({ preset: "balanced", fallback: "failed" });
    expect(await decide("d", on, async () => { throw new Error("x"); })).toEqual({ preset: "balanced", fallback: "failed" });
    expect(await decide("e", { ...on, enabled: false }, async () => "{}")).toEqual({ preset: "balanced", fallback: "no-model" });
    expect(await decide("f", { ...on, model: null }, async () => "{}")).toEqual({ preset: "balanced", fallback: "no-model" });
  });
  it("remembers a real decision for 30 minutes, but not a failure", async () => {
    let n = 0;
    const ask = async () => (++n, '{"choice":"smartest","confidence":0.9}');
    await decide("same text", on, ask, 0);
    await decide("same text", on, ask, 29 * 60_000);
    expect(n).toBe(1);
    await decide("same text", on, ask, 31 * 60_000);
    expect(n).toBe(2);
    let m = 0;
    const bad = async () => (++m, "nope");
    await decide("x", on, bad);
    await decide("x", on, bad);
    expect(m).toBe(2);
  });
  it("the header says which preset, or why balanced", () => {
    expect(decisionHeader({ preset: "fastest", fallback: null })).toBe("fastest");
    expect(decisionHeader({ preset: "balanced", fallback: "slow" })).toBe("balanced; fallback=slow");
  });
});

describe("through the gateway", () => {
  let app: typeof import("../src/app.js").app;
  let upstream: ReturnType<typeof serve>;
  let key = "";
  let asked: string[] = [];
  let reply = '{"choice":"fastest","confidence":0.9}';
  const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const chat = (model: string, text = "hello there") =>
    app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ model, messages: [{ role: "user", content: text }] }) });

  beforeAll(async () => {
    const mock = new Hono();
    mock.post("/d/v1/chat/completions", async (c) => {
      const b = await c.req.json();
      asked.push(b.model);
      const content = b.model === "dm" ? reply : "answer";
      return c.json({ choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    });
    upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
    await new Promise((r) => upstream.once("listening", r));
    const port = (upstream.address() as AddressInfo).port;
    await (await import("../src/db/migrate.js")).migrateDb();
    ({ app } = await import("../src/app.js"));
    app = (await import("./support/routes-shim.js")).withRoutes(app);
    const p = await (await app.request("/api/providers", j({ name: "D", baseUrl: `http://127.0.0.1:${port}/d/v1` }))).json();
    await app.request("/api/accounts", j({ providerId: p.id, label: "d", apiKey: "k", planKind: "free" }));
    await app.request("/api/routes", j({ alias: "smart", strategy: "priority", targets: [{ providerId: p.id, upstreamModel: "m" }] }));
    key = (await (await app.request("/api/keys", j({ name: "k" }))).json()).key;
  });
  beforeEach(() => {
    asked = [];
    clearDecisionCache();
  });
  afterAll(() => upstream.close());

  it("off by default: no extra question, no header", async () => {
    await app.request("/api/routing-engine", j({ engine: "bandit" }, "PUT"));
    const r = await chat("smart");
    expect(asked).toEqual(["m"]);
    expect(r.headers.get("x-routing-strategy")).toBeNull();
  });
  it("settings can be read and saved", async () => {
    expect((await (await app.request("/api/decision")).json()).enabled).toBe(false);
    const s = await (await app.request("/api/decision", j({ enabled: true, model: "D/dm", timeoutMs: 3000 }, "PUT"))).json();
    expect(s).toMatchObject({ enabled: true, model: "D/dm", timeoutMs: 3000 });
  });
  it("when on, the decision model is asked once, and the answer carries the preset", async () => {
    const r = await chat("smart", "a short question");
    expect(asked).toEqual(["dm", "m"]);
    expect(r.headers.get("x-routing-strategy")).toBe("fastest");
    await chat("smart", "a short question"); // same turn text: remembered
    expect(asked.filter((x) => x === "dm")).toHaveLength(1);
  });
  it("the decision question is logged as its own kind of request", async () => {
    await app.request("/api/routing-engine", j({ engine: "bandit" }, "PUT"));
    await chat("smart", "a question to be logged");
    const { db } = await import("../src/db/client.js");
    const { usageLogs } = await import("../src/db/schema.js");
    const rows = await db.select({ picked: usageLogs.picked }).from(usageLogs);
    expect(rows.filter((r) => r.picked === "decision").length).toBeGreaterThanOrEqual(1);
  });
  it("an unsure decision is routed as balanced and says so", async () => {
    reply = '{"choice":"smartest","confidence":0.1}';
    const r = await chat("smart", "something else");
    expect(r.headers.get("x-routing-strategy")).toBe("balanced; fallback=low-confidence");
    expect(r.status).toBe(200);
  });
  it("a request that names a provider model is never asked about", async () => {
    await chat("D/m", "pinned");
    expect(asked).toEqual(["m"]);
  });
  it("is ignored under the classic engine", async () => {
    await app.request("/api/routing-engine", j({ engine: "classic" }, "PUT"));
    await chat("smart", "classic text");
    expect(asked).toEqual(["m"]);
  });
});
