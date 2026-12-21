import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "88".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let gwKey = "";
let failNext = 0; // how many upstream calls to fail with a 500 before answering again
const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const chat = (model: string, extra: Record<string, string> = {}) =>
  app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${gwKey}`, ...extra }, body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }) });

beforeAll(async () => {
  const up = new Hono();
  up.post("/v1/chat/completions", (c) => (failNext-- > 0 ? c.json({ error: "boom" }, 500) : c.json({ id: "x", object: "chat.completion", model: "m", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })));
  upstream = serve({ fetch: up.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  const port = (upstream.address() as AddressInfo).port;
  await (await import("../src/db/migrate.js")).migrateDb();
  app = (await import("../src/app.js")).app;
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  const targets = [];
  for (const name of ["P", "Q"]) {
    const p = await (await app.request("/api/providers", j({ name, baseUrl: `http://127.0.0.1:${port}/v1` }))).json();
    await app.request("/api/accounts", j({ providerId: p.id, label: name, apiKey: "k", planKind: "free" }));
    targets.push({ providerId: p.id, upstreamModel: "m", accountId: null });
  }
  await app.request("/api/routes", j({ alias: "auto", strategy: "priority", targets }));
  gwKey = (await (await app.request("/api/keys", j({ name: "t" }))).json()).key;
});
afterAll(() => upstream?.close());

describe("auto:<sort> with no profile or fallback chain", () => {
  it("is refused under Classic", async () => {
    await app.request("/api/routing-engine", j({ engine: "classic" }, "PUT"));
    expect((await chat("auto:smart")).status).toBe(400);
  });
  it("uses the ranked auto list under Adaptive", async () => {
    await app.request("/api/routing-engine", j({ engine: "bandit" }, "PUT"));
    for (const m of ["auto:smart", "auto:fast", "auto:balanced"]) expect((await chat(m)).status).toBe(200);
  });
  it("sends the timed fallback trail only when asked for it", async () => {
    await app.request("/api/routing-engine", j({ engine: "bandit" }, "PUT"));
    failNext = 1;
    const plain = await chat("auto:smart");
    expect(plain.status).toBe(200);
    expect(plain.headers.get("x-fallback-trail")).toBeTruthy();
    expect(plain.headers.get("x-fallback-detail")).toBeNull();
    failNext = 1;
    const detailed = await chat("auto:smart", { "x-fallback-detail": "1" });
    expect(detailed.headers.get("x-fallback-detail")).toMatch(/t=\d+\+\d+ms/);
  });
});
