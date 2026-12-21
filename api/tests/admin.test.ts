import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";
import { VERSION } from "../src/lib/version.js";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "33".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let base = "";
let providerId = 0;
let accountId = 0;

const send = (method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) => c.json({ data: [{ id: "m1" }, { id: "m2" }] }));
  mock.post("/v1/chat/completions", async (c) => {
    const b = await c.req.json();
    return c.json({ choices: [{ message: { content: "ok:" + b.model } }], usage: { prompt_tokens: 2, completion_tokens: 3 } });
  });
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`;
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  providerId = (await (await send("POST", "/api/providers", { name: "P", baseUrl: base })).json()).id;
  accountId = (await (await send("POST", "/api/accounts", { providerId, label: "acc", apiKey: "k", rpm: 10 })).json()).id;
});
afterAll(() => upstream.close());

describe("admin API for the UI", () => {
  it("tests a connection", async () => {
    const r = await (await send("POST", `/api/accounts/${accountId}/test`)).json();
    expect(r).toMatchObject({ ok: true, models: 2 });
    expect((await send("POST", "/api/accounts/9999/test")).status).toBe(404);
  });

  it("lists models for the playground", async () => {
    expect(await (await send("GET", "/api/models")).json()).toEqual(["P/m1", "P/m2"]);
  });

  it("playground chat works without a gateway key and is logged", async () => {
    const r = await send("POST", "/api/playground/chat", { model: "P/m1", messages: [] });
    expect((await r.json()).choices[0].message.content).toBe("ok:m1");
    const logs = await (await send("GET", "/api/logs")).json();
    expect(logs[0]).toMatchObject({ model: "P/m1", status: 200, gatewayKeyId: null });
  });

  it("accounts include provider name and live usage, never credentials", async () => {
    const list = await (await send("GET", "/api/accounts")).json();
    expect(list[0]).toMatchObject({ providerName: "P", usedRpd: expect.any(Number), rpm: 10 });
    expect(JSON.stringify(list)).not.toContain("encrypted");
  });

  it("filters logs by outcome and model", async () => {
    await send("POST", "/api/playground/chat", { model: "nope/x", messages: [] });
    const errs = await (await send("GET", "/api/logs?outcome=error")).json();
    expect(errs.length).toBeGreaterThan(0);
    expect(errs.every((l: { status: number }) => l.status >= 400)).toBe(true);
    const oks = await (await send("GET", "/api/logs?outcome=ok&model=m1")).json();
    expect(oks.length).toBe(1);
  });

  it("computes dashboard stats", async () => {
    const s = await (await send("GET", "/api/stats")).json();
    expect(s.total).toBeGreaterThanOrEqual(2);
    expect(s.ok).toBeGreaterThanOrEqual(1);
    expect(s.tokensOut).toBeGreaterThanOrEqual(3);
    expect(s.hourly.length).toBeGreaterThan(0);
    expect(s.topModels[0]).toHaveProperty("model");
  });

  it("patches and replaces route targets, then deletes", async () => {
    const r = await (await send("POST", "/api/routes", { alias: "r1", targets: [{ providerId, upstreamModel: "m1" }] })).json();
    await send("PATCH", `/api/routes/${r.id}`, { strategy: "least-used", targets: [{ providerId, upstreamModel: "m2" }, { providerId, upstreamModel: "m1" }] });
    const got = (await (await send("GET", "/api/routes")).json()).find((x: { id: number }) => x.id === r.id);
    expect(got.strategy).toBe("least-used");
    expect(got.targets.map((t: { upstreamModel: string }) => t.upstreamModel)).toEqual(["m2", "m1"]);
    expect((await send("DELETE", `/api/routes/${r.id}`)).status).toBe(204);
  });

  it("toggles providers and deleting a provider cascades its accounts", async () => {
    expect((await (await send("PATCH", `/api/providers/${providerId}`, { enabled: false })).json()).enabled).toBe(false);
    await send("DELETE", `/api/providers/${providerId}`);
    expect(await (await send("GET", "/api/accounts")).json()).toEqual([]);
  });

  it("exposes settings", async () => {
    expect(await (await send("GET", "/api/settings")).json()).toMatchObject({ version: VERSION, masterKeySource: "MASTER_KEY env var" });
  });
});
