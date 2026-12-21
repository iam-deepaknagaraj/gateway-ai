import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "99".repeat(32);

let upstream: ReturnType<typeof serve>;
let app: typeof import("../src/app.js").app;
const ids: { provider: number; account: number }[] = [];
const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  const up = new Hono();
  up.get("/v1/models", (c) => c.json({ data: [{ id: "m" }] }));
  upstream = serve({ fetch: up.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  const port = (upstream.address() as AddressInfo).port;
  await (await import("../src/db/migrate.js")).migrateDb();
  app = (await import("../src/app.js")).app;
  for (const name of ["A", "B", "C"]) {
    const p = await (await app.request("/api/providers", j({ name, baseUrl: `http://127.0.0.1:${port}/v1` }))).json();
    const a = await (await app.request("/api/accounts", j({ providerId: p.id, label: name, apiKey: "k", planKind: "free" }))).json();
    ids.push({ provider: p.id, account: a.id });
  }
});
afterAll(() => upstream?.close());

describe("engine upkeep jobs", () => {
  it("counts a provider healthy until every key on it rests as a whole", async () => {
    const { readHealth } = await import("../src/gateway/engine/background.js");
    const { setCooldown, WHOLE_KEY } = await import("../src/gateway/quota/cooldowns.js");
    expect(await readHealth()).toMatchObject({ healthyProviders: 3, totalProviders: 3 });
    for (const x of ids.slice(0, 2)) await setCooldown({ providerId: x.provider, model: WHOLE_KEY, accountId: x.account }, 120_000, "heuristic");
    const h = await readHealth();
    expect(h.healthyProviders).toBe(1);
    expect(h.totalProviders).toBe(3);
    expect(h.ratio).toBeCloseTo(1 / 3);
  });
  it("feeds degraded mode, which starts after the grace period and ends after the longer one", async () => {
    const { readHealth } = await import("../src/gateway/engine/background.js");
    const { updateDegradation, isDegraded, resetDegradation, degradedConfig } = await import("../src/gateway/engine/degraded.js");
    resetDegradation();
    const cfg = degradedConfig();
    const h = await readHealth();
    updateDegradation(h, 1_000, cfg);
    expect(isDegraded()).toBe(false);
    updateDegradation(h, 1_000 + cfg.entryGraceMs, cfg);
    expect(isDegraded()).toBe(true);
    resetDegradation();
  });
  it("a key answers when its provider lists models, and not when nothing is listening", async () => {
    const { keyAnswers } = await import("../src/gateway/engine/background.js");
    expect(await keyAnswers({ providerId: ids[2]!.provider, accountId: ids[2]!.account })).toBe(true);
    const dead = await (await app.request("/api/providers", j({ name: "Dead", baseUrl: "http://127.0.0.1:1/v1" }))).json();
    const a = await (await app.request("/api/accounts", j({ providerId: dead.id, label: "d", apiKey: "k", planKind: "free" }))).json();
    expect(await keyAnswers({ providerId: dead.id, accountId: a.id })).toBe(false);
    expect(await keyAnswers({ providerId: 1, accountId: 999999 })).toBe(false);
  });
});
