import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "55".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let seen: Record<string, any> | null = null;
let gwKey = "";
let routeId = 0;

const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const ask = (model: string, extra: object = {}) =>
  app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${gwKey}` }, body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }], ...extra }) });

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) => c.json({ data: [{ id: "m1" }] }));
  mock.post("/v1/chat/completions", async (c) => {
    seen = await c.req.json();
    if (seen!.stream) {
      const chunk = (d: object) => `data: ${JSON.stringify(d)}\n\n`;
      return new Response(chunk({ choices: [{ delta: { content: "hel" } }] }) + chunk({ choices: [{ delta: { content: "lo" } }], usage: { prompt_tokens: 3, completion_tokens: 2 } }) + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    }
    return c.json({ id: "x", choices: [{ message: { content: "hello" } }], usage: { prompt_tokens: 3, completion_tokens: 2 } });
  });
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  const base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  const p = await (await app.request("/api/providers", j({ name: "Mock", baseUrl: `${base}/v1` }))).json();
  await app.request("/api/accounts", j({ providerId: p.id, label: "a", apiKey: "k" }));
  gwKey = (await (await app.request("/api/keys", j({ name: "t" }))).json()).key;
  const r = await (await app.request("/api/routes", j({ alias: "short", strategy: "priority", maxTokens: 300, concise: true, targets: [{ providerId: p.id, upstreamModel: "m1" }] }))).json();
  routeId = r.id;
});
afterAll(() => upstream.close());

describe("answer defaults on a route", () => {
  it("fills in the length cap and the brevity note when the request has none", async () => {
    expect((await ask("short")).status).toBe(200);
    expect(seen).toMatchObject({ max_tokens: 300 });
    expect(seen!.messages[0]).toMatchObject({ role: "system" });
    expect(seen!.messages[0].content).toContain("briefly");
  });

  it("keeps a cap the request sets itself", async () => {
    await ask("short", { max_tokens: 40 });
    expect(seen).toMatchObject({ max_tokens: 40 });
  });

  it("stops adding them once switched off", async () => {
    await app.request(`/api/routes/${routeId}`, j({ maxTokens: null, concise: false }, "PATCH"));
    await ask("short");
    expect(seen).not.toHaveProperty("max_tokens");
    expect(seen!.messages).toHaveLength(1);
  });
});

describe("speed", () => {
  it("records the time to the first words of a streamed answer, and reports it", async () => {
    const res = await ask("short", { stream: true });
    await res.text();
    await new Promise((r) => setTimeout(r, 150)); // the log is written as the stream ends
    const report = await (await app.request("/api/usage-report?days=1")).json();
    expect(report.speed.streamed).toBeGreaterThanOrEqual(1);
    expect(report.speed.ttft).toBeGreaterThanOrEqual(0);
    expect(report.speed.routes.some((r: { model: string }) => r.model === "short")).toBe(true);
  });
});
