import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "92".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let key = "";
let other = "";

const send = (path: string, body: unknown, method = "POST", bearer = "") => app.request(path, { method, headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body) });
const json = async (path: string, body: unknown, method = "POST", bearer = "") => (await send(path, body, method, bearer)).json();
const get = async (path: string) => (await app.request(path)).json();

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) => c.json({ data: [{ id: "m" }] }));
  mock.post("/v1/chat/completions", (c) => c.json({ choices: [{ message: { content: "Paris is the capital." } }], usage: { prompt_tokens: 7, completion_tokens: 4 } }));
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  const providerId = (await json("/api/providers", { name: "Mock", baseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1` })).id;
  const accountId = (await json("/api/accounts", { providerId, label: "main", apiKey: "sk", planKind: "paid" })).id;
  await get(`/api/accounts/${accountId}/models?refresh=1`);
  key = (await json("/api/keys", { name: "a" })).key;
  other = (await json("/api/keys", { name: "b" })).key;
});
afterAll(() => upstream.close());

describe("answer quality", () => {
  it("records why a model answered and lets only the same key rate it", async () => {
    const res = await send("/v1/chat/completions", { model: "Mock/m", messages: [{ role: "user", content: "hi" }] }, "POST", key);
    expect(res.status).toBe(200);
    const id = res.headers.get("x-ai-routes-request")!;
    expect(id).toMatch(/^req_/);
    expect((await send("/v1/feedback", { request_id: id, rating: "up" }, "POST", other)).status).toBe(404);
    expect((await send("/v1/feedback", { request_id: id, rating: "maybe" }, "POST", key)).status).toBe(400);
    expect((await send("/v1/feedback", { request_id: id, rating: "up" }, "POST", key)).status).toBe(200);
    const row = (await get("/api/logs")).find((l: { requestId: string }) => l.requestId === id);
    expect(row.rating).toBe(1);
    expect(row.why).toContain("you named this model");
    expect(await get("/api/feedback-summary")).toEqual([{ model: "m", up: 1, down: 0 }]);
  });

  it("saves test prompts and runs one", async () => {
    const list = [{ id: "a", name: "Capital", prompt: "Capital of France?", expect: "paris" }];
    expect(await json("/api/test-prompts", list, "PUT")).toEqual(list);
    const r = await json("/api/playground/test", { model: "Mock/m", prompt: list[0].prompt, expect: list[0].expect });
    expect(r).toMatchObject({ ok: true, passed: true, tokensIn: 7, tokensOut: 4, model: "m" });
    expect((await send("/api/playground/feedback", { requestId: r.requestId, rating: "down" })).status).toBe(200);
  });
});
