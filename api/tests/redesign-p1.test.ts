import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "55".repeat(32);
process.env.AUTO_ROUTES_ON_ADD = "0";

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let base = "";
let providerId = 0;
let accountId = 0;
const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const json = async (res: Response) => (await res.json()) as any;

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) => c.json({ data: ["llama-70b", "llama-3b"].map((id) => ({ id })) }));
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  // named like a preset, so the catalog can match it by name
  providerId = (await json(await app.request("/api/providers", j({ name: "Groq", baseUrl: `${base}/v1` })))).id;
  await app.request("/api/accounts", j({ providerId, label: "a", apiKey: "k" }));
  accountId = (await json(await app.request("/api/accounts")))[0].id;
});
afterAll(() => upstream.close());

describe("catalog table", () => {
  it("keeps one row per platform, model and endpoint scope", async () => {
    const { db } = await import("../src/db/client.js");
    const { modelCatalog } = await import("../src/db/schema.js");
    await db.insert(modelCatalog).values({ platform: "groq", modelId: "llama-70b", intelligenceRank: 3, sizeLabel: "Large", monthlyTokenBudget: "~6M", tpd: 200_000 });
    await expect(db.insert(modelCatalog).values({ platform: "groq", modelId: "llama-70b" })).rejects.toThrow();
    await db.insert(modelCatalog).values({ platform: "groq", modelId: "llama-70b", endpointScope: "https://relay.example" }); // a relay is separate
  });

  it("is joined into the ranked list for a provider that matches a preset by name, and not otherwise", async () => {
    const r = await json(await app.request("/api/ranking"));
    const hit = r.models.find((m: any) => m.model === "llama-70b");
    expect(hit.catalog).toMatchObject({ platform: "groq", intelligenceRank: 3, sizeLabel: "Large", monthlyTokenBudget: "~6M", tpd: 200_000, source: "derived" });
    expect(r.models.find((m: any) => m.model === "llama-3b").catalog).toBeNull(); // no row: behaves as before
  });
});

describe("monthly usage rollup", () => {
  it("adds tokens per provider, model and month as usage is logged, without any code at the write site", async () => {
    const { db } = await import("../src/db/client.js");
    const { usageLogs, modelMonthlyUsage } = await import("../src/db/schema.js");
    const row = { accountId, model: "auto", upstreamModel: "llama-70b", status: 200, latencyMs: 10 };
    await db.insert(usageLogs).values({ ...row, tokensIn: 100, tokensOut: 50 });
    await db.insert(usageLogs).values({ ...row, tokensIn: 10, tokensOut: null });
    await db.insert(usageLogs).values({ ...row, accountId: null, tokensIn: 999 }); // no account: not counted
    const rows = await db.select().from(modelMonthlyUsage);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ providerId, model: "llama-70b", tokens: 160 });
    expect(rows[0]!.month).toMatch(/^\d{4}-\d{2}$/);
  });

  it("is what the monthly budget reports as used", async () => {
    await app.request(`/api/accounts/${accountId}`, j({ tpd: 50_000 }, "PATCH"));
    const b = await json(await app.request("/api/ranking/budget"));
    const row = b.monthly.rows.find((r: any) => r.name.includes("all models"));
    expect(row).toMatchObject({ budget: 1_500_000, used: 160 });
  });
});

describe("fallback chain", () => {
  it("starts empty, saves an ordered list, drops repeats and says no to an unknown provider", async () => {
    expect((await json(await app.request("/api/fallback"))).models).toEqual([]);
    const res = await app.request("/api/fallback", j({ models: [{ providerId, model: "llama-3b" }, { providerId, model: "llama-70b", enabled: false }, { providerId, model: "llama-3b" }] }, "PUT"));
    expect((await json(res)).saved).toBe(2);
    const got = (await json(await app.request("/api/fallback"))).models;
    expect(got.map((m: any) => [m.model, m.priority, m.enabled, m.providerName])).toEqual([["llama-3b", 0, true, "Groq"], ["llama-70b", 1, false, "Groq"]]);
    expect((await app.request("/api/fallback", j({ models: [{ providerId: 9999, model: "x" }] }, "PUT"))).status).toBe(400);
    expect((await json(await app.request("/api/fallback"))).models).toHaveLength(2); // the failed save changed nothing
  });
});

describe("profiles", () => {
  let id = 0;
  it("creates a named chain that is reachable as auto:<name>", async () => {
    const res = await app.request("/api/profiles", j({ name: "coding", description: "for code", models: [{ providerId, model: "llama-70b" }] }));
    expect(res.status).toBe(201);
    const p = await json(res);
    id = p.id;
    expect(p).toMatchObject({ name: "coding", alias: "auto:coding", active: false });
    expect(p.models).toHaveLength(1);
  });
  it("refuses a duplicate, a name auto:<name> already uses, a name that is not a plain word, and an unknown provider", async () => {
    expect((await app.request("/api/profiles", j({ name: "coding" }))).status).toBe(409);
    expect((await app.request("/api/profiles", j({ name: "smart" }))).status).toBe(400);
    expect((await app.request("/api/profiles", j({ name: "has space" }))).status).toBe(400);
    expect((await app.request("/api/profiles", j({ name: "x", models: [{ providerId: 9999, model: "m" }] }))).status).toBe(400);
  });
  it("keeps at most one profile active, and replaces models in order", async () => {
    const other = (await json(await app.request("/api/profiles", j({ name: "long-context" })))).id;
    await app.request(`/api/profiles/${id}`, j({ active: true }, "PUT"));
    await app.request(`/api/profiles/${other}`, j({ active: true, models: [{ providerId, model: "llama-3b" }, { providerId, model: "llama-70b" }] }, "PUT"));
    const list = (await json(await app.request("/api/profiles"))).profiles;
    expect(list.filter((p: any) => p.active).map((p: any) => p.name)).toEqual(["long-context"]);
    expect(list.find((p: any) => p.name === "long-context").models.map((m: any) => m.model)).toEqual(["llama-3b", "llama-70b"]);
  });
  it("deletes a profile with its models, and 404s on one that is gone", async () => {
    expect((await app.request(`/api/profiles/${id}`, { method: "DELETE" })).status).toBe(200);
    expect((await app.request(`/api/profiles/${id}`, { method: "DELETE" })).status).toBe(404);
    const { db } = await import("../src/db/client.js");
    const { profileModels } = await import("../src/db/schema.js");
    const left = await db.select().from(profileModels);
    expect(left.every((m) => m.profileId !== id)).toBe(true);
  });
});

describe("routing settings", () => {
  it("start from freellmapi's defaults", async () => {
    const s = (await json(await app.request("/api/routing-settings"))).settings;
    expect(s).toMatchObject({ keySelection: "auto", headroomRampStart: 0.2, headroomFloor: 0.1, exploreEnabled: false, fallbackTimeBudgetMs: 45_000, maxConsecutiveUpstreamFails: 0, freeOnly: true });
    expect(s.peakHours).toEqual({ enabled: false, startHour: 18, endHour: 6, timezone: "UTC" });
    expect(s.customWeights).toEqual({ reliability: 50, speed: 25, intelligence: 25 });
  });
  it("change some fields and keep the rest, merging nested ones", async () => {
    const s = (await json(await app.request("/api/routing-settings", j({ keySelection: "round-robin", peakHours: { enabled: true, timezone: "Asia/Kolkata" } }, "PUT")))).settings;
    expect(s.keySelection).toBe("round-robin");
    expect(s.peakHours).toEqual({ enabled: true, startHour: 18, endHour: 6, timezone: "Asia/Kolkata" });
    expect(s.headroomRampStart).toBe(0.2);
  });
  it("fall back to the default for a value out of range, never clamp it", async () => {
    const s = (await json(await app.request("/api/routing-settings", j({ headroomRampStart: 7, headroomFloor: -1, fallbackTimeBudgetMs: 5, keySelection: "fastest", peakHours: { startHour: 99, timezone: "Not/AZone" } }, "PUT")))).settings;
    expect(s).toMatchObject({ headroomRampStart: 0.2, headroomFloor: 0.1, fallbackTimeBudgetMs: 45_000, keySelection: "round-robin" }); // keySelection keeps its last good value
    expect(s.peakHours).toMatchObject({ startHour: 18, timezone: "Asia/Kolkata" });
  });
  it("normalise custom weights to 100, and refuse a body that is not an object", async () => {
    const s = (await json(await app.request("/api/routing-settings", j({ customWeights: { reliability: 2, speed: 1, intelligence: 1 } }, "PUT")))).settings;
    expect(s.customWeights).toEqual({ reliability: 50, speed: 25, intelligence: 25 });
    expect((await app.request("/api/routing-settings", j([1, 2], "PUT"))).status).toBe(400);
  });
});

describe("quota ledger tables", () => {
  it("hold usage and cooldowns, and prune what is old or over", async () => {
    const { db } = await import("../src/db/client.js");
    const { rateLimitCooldowns, rateLimitUsage } = await import("../src/db/schema.js");
    const { pruneQuotaLedger, resetQuotaPruneClock } = await import("../src/gateway/quota-store.js");
    const old = new Date(Date.now() - 2 * 86_400_000);
    await db.insert(rateLimitUsage).values([
      { providerId, model: "m", accountId, kind: "request", createdAt: old },
      { providerId, model: "m", accountId, kind: "tokens", tokens: 500 },
    ]);
    await db.insert(rateLimitCooldowns).values([
      { providerId, model: "ended", accountId, expiresAt: old },
      { providerId, model: "resting", accountId, expiresAt: new Date(Date.now() + 600_000), source: "authoritative" },
    ]);
    await expect(db.insert(rateLimitCooldowns).values({ providerId, model: "resting", accountId, expiresAt: new Date() })).rejects.toThrow(); // one row per model and key
    resetQuotaPruneClock();
    expect(await pruneQuotaLedger()).toBe(2);
    expect(await pruneQuotaLedger()).toBe(0); // throttled to once a minute
    expect(await db.select().from(rateLimitUsage)).toHaveLength(1);
    expect((await db.select().from(rateLimitCooldowns)).map((c) => c.model)).toEqual(["resting"]);
  });
});
