import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "88".repeat(32);
process.env.MAX_WAIT_SECONDS = "0";

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let key = "";
let broken = false;

const send = (path: string, body: unknown, method = "POST") => app.request(path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
const json = async (path: string, body: unknown, method = "POST") => (await send(path, body, method)).json();
const get = async (path: string) => (await app.request(path)).json();
const chat = (first: string) => send("/v1/chat/completions", { model: "coding", stream: false, messages: [{ role: "user", content: first }] });
const failedLog = async () => (await get("/api/logs?outcome=error"))[0];

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) => c.json({ data: [{ id: "m" }] }));
  mock.post("/v1/chat/completions", async (c) => (broken ? c.json({ error: { message: "bad tool" } }, 400) : c.json({ choices: [{ message: { content: "fine" } }], usage: { prompt_tokens: 10, completion_tokens: 2 } })));
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  const providerId = (await json("/api/providers", { name: "Mock", baseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1` })).id;
  const accountId = (await json("/api/accounts", { providerId, label: "main", apiKey: "sk", planKind: "paid", rpd: 100 })).id;
  await get(`/api/accounts/${accountId}/models?refresh=1`);
  await json("/api/routes", { alias: "coding", targets: [{ providerId, upstreamModel: "m" }] });
  key = (await json("/api/keys", { name: "t" })).key;
});
afterAll(() => upstream.close());

describe("sessions", () => {
  it("groups requests by the first thing the user said", async () => {
    await chat("build a parser");
    await chat("build a parser");
    await chat("write a poem");
    const sessions = await get("/api/sessions");
    expect(sessions.map((s: any) => [s.calls, s.tokensIn, s.models])).toEqual([[1, 10, ["m"]], [2, 20, ["m"]]]);
    const s = sessions[1];
    expect(await get(`/api/sessions/rows?conversation=${s.conversation}&first=${s.first}&last=${s.last}`)).toHaveLength(2);
  });

  it("reports the recent pace for the quota forecast", async () => {
    const [account] = (await get("/api/usage-report?days=1")).accounts;
    expect([account.requests1h, account.tokens1h, account.rpd]).toEqual([3, 36, 100]);
  });
});

describe("replay", () => {
  it("keeps nothing until switched on", async () => {
    broken = true;
    expect((await chat("secret code")).status).toBe(400);
    expect(await get(`/api/replay/${(await failedLog()).id}`)).toEqual({ stored: false });
  });

  it("keeps a failed request encrypted and sends it again", async () => {
    await json("/api/replay-settings", { keepFailed: true }, "PUT");
    await chat("secret code");
    const { id } = await failedLog();
    expect(await get(`/api/replay/${id}`)).toEqual({ stored: true });
    const { db } = await import("../src/db/client.js");
    const { failedRequests } = await import("../src/db/schema.js");
    expect((await db.select().from(failedRequests))[0].body).not.toContain("secret");

    expect(await json(`/api/replay/${id}`, {})).toMatchObject({ ok: false, status: 400 });
    broken = false;
    expect(await json(`/api/replay/${id}`, {})).toMatchObject({ ok: true, model: "m", answer: "fine" });
  });

  it("forgets everything when switched off", async () => {
    const { db } = await import("../src/db/client.js");
    const { failedRequests } = await import("../src/db/schema.js");
    await json("/api/replay-settings", { keepFailed: false }, "PUT");
    expect(await db.select().from(failedRequests)).toHaveLength(0);
  });
});
