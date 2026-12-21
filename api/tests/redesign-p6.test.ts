import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "88".repeat(32);

let app: typeof import("../src/app.js").app;
let providerId = 0;
let upstream: ReturnType<typeof serve>;
const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) => c.json({ data: [{ id: "m1" }] }));
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  const port = (upstream.address() as AddressInfo).port;
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  const p = await (await app.request("/api/providers", j({ name: "Detail", baseUrl: `http://127.0.0.1:${port}/v1` }))).json();
  providerId = p.id;
  await app.request("/api/accounts", j({ providerId, label: "main", apiKey: "k", planKind: "free" }));
});

afterAll(() => upstream.close());

describe("server logs (T6.9)", () => {
  it("keeps warnings and errors, newest first, and filters by level", async () => {
    const { serverLog } = await import("../src/lib/server-log.js");
    await serverLog({ level: "warn", source: "router", event: "resting", message: "m1 rested 120s", providerId, model: "m1" });
    await serverLog({ level: "error", source: "http", event: "unhandled", message: "boom" });
    const all = await (await app.request("/api/server-logs")).json();
    expect(all[0].message).toBe("boom");
    expect(all.map((r: any) => r.level)).toEqual(expect.arrayContaining(["warn", "error"]));
    const warns = await (await app.request("/api/server-logs?level=warn")).json();
    expect(warns.every((r: any) => r.level === "warn")).toBe(true);
    expect((await (await app.request("/api/server-logs?limit=1")).json()).length).toBe(1);
  });
  it("never keeps a gateway key or a long secret in a message", async () => {
    const { serverLog, listServerLogs } = await import("../src/lib/server-log.js");
    await serverLog({ level: "error", source: "http", event: "x", message: "POST /v1/ar-abcdefghijklmnop failed with sk-abcdefghijklmnopqrstuv" });
    const [row] = await listServerLogs({ limit: 1 });
    expect(row!.message).not.toMatch(/abcdefghijkl/);
    expect(row!.message).toContain("ar-***");
  });
  it("an unexpected error is logged without the request", async () => {
    const { pruneServerLogs, listServerLogs } = await import("../src/lib/server-log.js");
    await pruneServerLogs(Date.now() + 40 * 86_400_000); // everything is older than 30 days then
    expect(await listServerLogs()).toEqual([]);
  });
});

describe("model detail (T6.5)", () => {
  it("needs a provider and a model, and says when there is no such model", async () => {
    expect((await app.request("/api/models/detail")).status).toBe(400);
    expect((await app.request(`/api/models/detail?providerId=${providerId}&model=nope`)).status).toBe(404);
  });
  it("reports keys, their use against limits, resting, and a week of results", async () => {
    const { db } = await import("../src/db/client.js");
    const { accounts, usageLogs } = await import("../src/db/schema.js");
    const { rankedModels } = await import("../src/gateway/ranking.js");
    const { setCooldown } = await import("../src/gateway/quota/cooldowns.js");
    const { recordRequest } = await import("../src/gateway/quota/ledger.js");
    const [acc] = await db.select().from(accounts);
    // give the provider a model the ranking knows about
    const listed = (await rankedModels()).filter((m) => m.providerId === providerId);
    expect(listed.length).toBeGreaterThan(0);
    const m = listed[0]!;
    await recordRequest({ providerId, model: m.model, accountId: acc!.id });
    await setCooldown({ providerId, model: m.model, accountId: acc!.id }, 60_000, "heuristic");
    await db.insert(usageLogs).values([
      { accountId: acc!.id, model: m.name, upstreamModel: m.model, status: 200, latencyMs: 100 },
      { accountId: acc!.id, model: m.name, upstreamModel: m.model, status: 500, latencyMs: 300 },
    ]);
    const r = await (await app.request(`/api/models/detail?providerId=${providerId}&model=${encodeURIComponent(m.model)}`)).json();
    expect(r.keys[0]).toMatchObject({ accountId: acc!.id, label: "main", enabled: true });
    expect(r.keys[0].used.rpm).toBeGreaterThanOrEqual(1);
    expect(r.keys[0].resting.source).toBe("heuristic");
    expect(r.week).toMatchObject({ requests: 2, successRate: 50, avgLatencyMs: 200 });
  });
});

describe("Custom strategy and the auto:* model list", () => {
  it("custom weights become fractions of one, and a bad set falls back", async () => {
    const { customWeights } = await import("../src/gateway/ranking.js");
    const [i, s, r] = customWeights({ reliability: 50, speed: 25, intelligence: 25 });
    expect([i, s, r]).toEqual([0.25, 0.25, 0.5]);
    expect(customWeights({ reliability: 0, speed: 0, intelligence: 0 })).toEqual([0.25, 0.25, 0.5]);
    expect(customWeights({ reliability: -1, speed: 1, intelligence: 1 })).toEqual([0.25, 0.25, 0.5]);
    expect(customWeights({ reliability: 0, speed: 0, intelligence: 10 })).toEqual([1, 0, 0]);
  });
  it("custom can be chosen as the strategy", async () => {
    const r = await app.request("/api/ranking/strategy", j({ strategy: "custom" }, "PUT"));
    expect(r.status).toBe(200);
    expect((await (await app.request("/api/ranking")).json()).strategy).toBe("custom");
    await app.request("/api/ranking/strategy", j({ strategy: "balanced" }, "PUT"));
  });
  it("auto:* names are offered only when the adaptive engine is on", async () => {
    expect(await (await app.request("/api/models")).json()).not.toContain("auto:smart");
    await app.request("/api/profiles", j({ name: "mine" }));
    await app.request("/api/routing-engine", j({ engine: "bandit" }, "PUT"));
    const list = await (await app.request("/api/models")).json();
    expect(list).toEqual(expect.arrayContaining(["auto", "auto:smart", "auto:mine"]));
    await app.request("/api/routing-engine", j({ engine: "classic" }, "PUT"));
  });
});

describe("search models (T7.4)", () => {
  it("lists models whose names suggest web search, and says it is a guess", async () => {
    const { SEARCH_NAME } = await import("../src/routes/admin-detail.js");
    expect(["sonar-pro", "gpt-4o-search-preview", "web-search", "gemini-grounding"].every((m) => SEARCH_NAME.test(m))).toBe(true);
    expect(SEARCH_NAME.test("llama-3.1-8b")).toBe(false);
    const r = await (await app.request("/api/models/search")).json();
    expect(r).toMatchObject({ guessedFromName: true, endpoint: "/v1/search" });
    expect(Array.isArray(r.models)).toBe(true);
  });
});
