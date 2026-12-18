import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "55".repeat(32);
process.env.AUTO_ROUTES_ON_ADD = "0"; // the test decides when ranking runs

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let base = "";
const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) => c.json({ data: ["llama-3b", "qwen3-coder-32b", "llama-70b"].map((id) => ({ id })) }));
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
});
afterAll(() => upstream.close());

describe("language-specific models", () => {
  it("are kept out of the ranking", async () => {
    const { NICHE } = await import("../src/gateway/route-planner.js");
    for (const m of ["allam-2-7b", "mistral-saba-24b", "jais-30b-chat", "llama-sea-lion-v3"]) expect(NICHE.test(m)).toBe(true);
    for (const m of ["llama-3.3-70b", "qwen3-coder-32b", "gemini-2.5-flash", "gpt-4o-mini"]) expect(NICHE.test(m)).toBe(false);
  });
});

describe("scores", () => {
  it("rates bigger and newer models as smarter", async () => {
    const { intelligenceOf } = await import("../src/gateway/ranking.js");
    expect(intelligenceOf("llama-3.3-70b")).toBeGreaterThan(intelligenceOf("llama-3.2-3b"));
  });
  it("rates quick answers higher, and unknown speed in the middle", async () => {
    const { speedOf } = await import("../src/gateway/ranking.js");
    expect(speedOf(300)).toBeGreaterThan(speedOf(3000));
    expect(speedOf(null)).toBe(50);
  });
  it("trusts real requests once there are enough, otherwise the last test", async () => {
    const { reliabilityOf } = await import("../src/gateway/ranking.js");
    expect(reliabilityOf(3, 10, true)).toBe(30);
    expect(reliabilityOf(0, 2, true)).toBe(85);
    expect(reliabilityOf(0, 0, false)).toBe(55);
  });
  it("breaks ties in favour of tested models", async () => {
    const { rankBy } = await import("../src/gateway/ranking.js");
    const out = rankBy([
      { score: 70, status: "untested" as const, name: "a/x" },
      { score: 70, status: "ok" as const, name: "b/y" },
    ]);
    expect(out.map((m) => m.name)).toEqual(["b/y", "a/x"]);
  });
});

describe("the ranked list", () => {
  let providerId = 0;
  const ranking = async () => (await (await app.request("/api/ranking")).json()) as { strategy: string; models: { model: string; enabled: boolean; rank: number }[] };
  const autoModels = async () => {
    const all = (await (await app.request("/api/routes")).json()) as { alias: string; auto: boolean; targets: { upstreamModel: string }[] }[];
    return all.find((r) => r.alias === "auto")?.targets.map((t) => t.upstreamModel) ?? null;
  };

  it("lists the synced models, strongest first when balanced", async () => {
    const p = await (await app.request("/api/providers", j({ name: "Mock", baseUrl: `${base}/v1` }))).json();
    providerId = p.id;
    await app.request("/api/accounts", j({ providerId, label: "a", apiKey: "k" }));
    // mark them as tested, as a check would
    const { db } = await import("../src/db/client.js");
    const { accountModels } = await import("../src/db/schema.js");
    await db.update(accountModels).set({ testStatus: "ok", testMs: 400 });
    const r = await ranking();
    expect(r.strategy).toBe("balanced");
    expect(r.models.map((m) => m.model)).toHaveLength(3);
    expect(r.models[0].model).toBe("llama-70b");
    expect(r.models.at(-1)!.model).toBe("llama-3b");
  });

  it("builds the auto route from the list when the strategy is set", async () => {
    expect((await app.request("/api/ranking/strategy", j({ strategy: "smartest" }, "PUT"))).status).toBe(200);
    const order = await autoModels();
    expect(order).not.toBeNull();
    expect(order![0]).toBe("llama-70b");
    expect(order).toHaveLength(3);
  });

  it("reports a token budget where a limit is set on a key", async () => {
    const accs = (await (await app.request("/api/accounts")).json()) as { id: number; providerId: number }[];
    const mine = accs.find((a) => a.providerId === providerId)!;
    await app.request(`/api/accounts/${mine.id}`, j({ tpd: 50_000 }, "PATCH"));
    const b = (await (await app.request("/api/ranking/budget")).json()) as { limit: number; used: number; items: { name: string; limit: number }[] };
    expect(b.items.some((i) => i.name.includes("all models") && i.limit === 50_000)).toBe(true);
    expect(b.limit).toBeGreaterThanOrEqual(50_000);
    expect(b.used).toBe(0);
  });

  it("reports a monthly request budget for a provider that publishes one", async () => {
    const { db } = await import("../src/db/client.js");
    const { providers } = await import("../src/db/schema.js");
    const { eq } = await import("drizzle-orm");
    const [prev] = await db.select().from(providers).where(eq(providers.id, providerId));
    await db.update(providers).set({ baseUrl: "https://api.cohere.ai/compatibility/v1" }).where(eq(providers.id, providerId)); // only the catalogue match matters here
    try {
      const res = await app.request("/api/ranking/budget");
      expect(res.status).toBe(200);
      const b = (await res.json()) as { monthly: { unit: string; limit: number; used: number }[] };
      const sec = b.monthly.find((m) => m.unit === "requests");
      expect(sec?.limit).toBe(1000);
      expect(sec?.used).toBe(0);
    } finally {
      await db.update(providers).set({ baseUrl: prev!.baseUrl }).where(eq(providers.id, providerId));
    }
  });

  it("still gives auto some models before any test has passed", async () => {
    const { db } = await import("../src/db/client.js");
    const { accountModels, routes } = await import("../src/db/schema.js");
    await db.update(accountModels).set({ testStatus: null, testMs: null });
    await db.delete(routes); // no auto route yet, as right after the first key is added
    expect((await app.request("/api/ranking/strategy", j({ strategy: "balanced" }, "PUT"))).status).toBe(200);
    expect(await autoModels()).toHaveLength(3); // untested models fill in until enough have passed
    await db.update(accountModels).set({ testStatus: "ok", testMs: 400 });
    await app.request("/api/ranking/strategy", j({ strategy: "smartest" }, "PUT"));
  });

  it("drops a model that is switched off, and brings it back when switched on", async () => {
    await app.request("/api/ranking/model", j({ providerId, model: "llama-70b", enabled: false }, "PUT"));
    expect(await autoModels()).not.toContain("llama-70b");
    expect((await ranking()).models.find((m) => m.model === "llama-70b")!.enabled).toBe(false);
    await app.request("/api/ranking/model", j({ providerId, model: "llama-70b", enabled: true }, "PUT"));
    expect(await autoModels()).toContain("llama-70b");
  });

  it("leaves a route called auto alone when you made it yourself", async () => {
    await app.request("/api/routes", j({ alias: "auto2", strategy: "priority", targets: [{ providerId, upstreamModel: "llama-3b" }] }));
    const { db } = await import("../src/db/client.js");
    const { routes } = await import("../src/db/schema.js");
    const { eq } = await import("drizzle-orm");
    await db.update(routes).set({ auto: false }).where(eq(routes.alias, "auto"));
    await app.request("/api/ranking/model", j({ providerId, model: "llama-3b", enabled: false }, "PUT"));
    expect(await autoModels()).toContain("llama-3b"); // untouched
  });

  it("keeps the order as it is on manual", async () => {
    const { db } = await import("../src/db/client.js");
    const { routes } = await import("../src/db/schema.js");
    const { eq } = await import("drizzle-orm");
    await db.update(routes).set({ auto: true }).where(eq(routes.alias, "auto"));
    await app.request("/api/ranking/strategy", j({ strategy: "manual" }, "PUT"));
    const before = await autoModels();
    await app.request("/api/ranking/model", j({ providerId, model: "llama-3b", enabled: true }, "PUT"));
    expect(await autoModels()).toEqual(before);
  });
});

describe("published monthly limits", () => {
  it("lists Cohere's 1,000 calls a month", async () => {
    const { modelLimits } = await import("../src/providers/free-limits.js");
    expect(modelLimits("https://api.cohere.ai/compatibility/v1", "command-a")?.rpmo).toBe(1000);
  });
});
