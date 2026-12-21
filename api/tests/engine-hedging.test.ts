import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "bb".repeat(32);
process.env.FIRST_REPLY_SECONDS = "30"; // the usual wait is long, so only the time budget can end a slow attempt

let upstream: ReturnType<typeof serve>;
let app: typeof import("../src/app.js").app;
let gw = "";
const hits: string[] = [];
const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  const up = new Hono();
  up.post("/:name/v1/chat/completions", async (c) => {
    const n = c.req.param("name");
    hits.push(n);
    if (n === "F1" || n === "F2") return c.json({ error: "down" }, 500);
    if (n === "SLOW") await new Promise((r) => setTimeout(r, 12_000)); // would answer long after the budget
    return c.json({ id: "x", object: "chat.completion", model: "m", choices: [{ index: 0, message: { role: "assistant", content: "from " + n }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  });
  upstream = serve({ fetch: up.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  const port = (upstream.address() as AddressInfo).port;
  await (await import("../src/db/migrate.js")).migrateDb();
  app = (await import("../src/app.js")).app;
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  const targets = [];
  for (const n of ["F1", "F2", "SLOW", "OK"]) {
    const p = await (await app.request("/api/providers", j({ name: n, baseUrl: `http://127.0.0.1:${port}/${n}/v1` }))).json();
    await app.request("/api/accounts", j({ providerId: p.id, label: n, apiKey: "k", planKind: "free" }));
    targets.push({ providerId: p.id, upstreamModel: "m", accountId: null });
  }
  await app.request("/api/routes", j({ alias: "chain4", strategy: "priority", targets }));
  await app.request("/api/routing-settings", j({ fallbackTimeBudgetMs: 1000 }, "PUT"));
  await app.request("/api/routing-engine", j({ engine: "bandit" }, "PUT"));
  gw = (await (await app.request("/api/keys", j({ name: "t" }))).json()).key;
});
afterAll(() => upstream?.close());

describe("a late attempt is cut off when the time budget ends", () => {
  it("gives up on a silent third model when the budget ends, not when it finally answers", async () => {
    const t0 = Date.now();
    const r = await app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${gw}` }, body: JSON.stringify({ model: "chain4", messages: [{ role: "user", content: "hi" }] }) });
    const ms = Date.now() - t0;
    await r.text();
    expect(hits).toContain("SLOW");
    expect(hits).not.toContain("OK"); // the budget was spent, so no fourth attempt starts
    expect(r.status).toBeGreaterThanOrEqual(500);
    expect(ms).toBeGreaterThanOrEqual(2500); // the 3 s floor
    expect(ms).toBeLessThan(9000); // and nowhere near the 12 s the slow model needed
  }, 30_000);
});
