import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";
import { hedge } from "../src/gateway/hedge.js";
import { replyFlaw } from "../src/gateway/reply-check.js";
import { taskType } from "../src/gateway/task-type.js";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "94".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let key = "";
let providerId = 0;
let asked: string[] = [];

const json = async (path: string, body: unknown, method = "POST") => (await app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
const get = async (path: string) => (await app.request(path)).json();
const chat = (model: string, content: string, extra: object = {}) => app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ model, messages: [{ role: "user", content }], ...extra }) });
const reply = (content: string, finish = "stop") => ({ choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: finish }], usage: { prompt_tokens: 3, completion_tokens: 3 } });

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) => c.json({ data: [{ id: "weak" }, { id: "strong" }, { id: "slow" }] }));
  mock.post("/v1/chat/completions", async (c) => {
    const { model } = await c.req.json();
    asked.push(model);
    if (model === "slow") await new Promise((r) => setTimeout(r, 3000));
    return c.json(model === "weak" ? reply("half an ans", "length") : reply(`from ${model}`));
  });
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  providerId = (await json("/api/providers", { name: "Up", baseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`, type: "openai-compat" })).id;
  const accountId = (await json("/api/accounts", { providerId, label: "u", apiKey: "sk", planKind: "paid" })).id;
  await get(`/api/accounts/${accountId}/models?refresh=1`);
  await json("/api/routes", { alias: "flawed", strategy: "priority", targets: [{ providerId, upstreamModel: "weak" }, { providerId, upstreamModel: "strong" }] });
  await json("/api/routes", { alias: "sleepy", strategy: "priority", targets: [{ providerId, upstreamModel: "slow" }, { providerId, upstreamModel: "strong" }] });
  key = (await json("/api/keys", { name: "t" })).key;
});
afterAll(() => upstream.close());

describe("reading the request and the reply", () => {
  it("names the kind of task", () => {
    expect(taskType({ messages: [{ role: "user", content: "hi there" }] }, false)).toBe("chat");
    expect(taskType({ messages: [{ role: "user", content: "fix this function" }] }, false)).toBe("code");
    expect(taskType({ messages: [{ role: "user", content: "why does it happen" }] }, false)).toBe("reasoning");
    expect(taskType({ tools: [{}], messages: [] }, false)).toBe("agent");
  });
  it("spots flawed answers and leaves good ones", () => {
    expect(replyFlaw(reply("fine"), {}, new Set())).toBeNull();
    expect(replyFlaw(reply("x", "length"), { max_tokens: 5 }, new Set())).toBeNull();
    expect(replyFlaw(reply("x", "length"), {}, new Set())).toMatch(/cut off/);
    expect(replyFlaw(reply("I can't help with that."), {}, new Set())).toMatch(/refused/);
    expect(replyFlaw(reply("not json"), { response_format: { type: "json_object" } }, new Set())).toMatch(/JSON/);
    expect(replyFlaw(reply("```json\n{}\n```"), { response_format: { type: "json_object" } }, new Set())).toBeNull();
  });
  it("keeps the faster of two requests and ignores a quick failure", async () => {
    const after = (ms: number, status: number, body: string) => () => new Promise<Response>((r) => setTimeout(() => r(new Response(body, { status })), ms));
    const won = await hedge(after(300, 200, "a"), after(10, 200, "b"), 20, new AbortController().signal);
    expect([await won.res.text(), won.secondWon]).toEqual(["b", true]);
    const survived = await hedge(after(100, 200, "a"), after(1, 500, "b"), 20, new AbortController().signal);
    expect(await survived.res.text()).toBe("a");
  });
});

describe("in the gateway", () => {
  it("sends a flawed answer on until switched on, then asks another model", async () => {
    expect((await (await chat("flawed", "one")).json()).choices[0].message.content).toBe("half an ans");
    await json("/api/routing-settings", { checkReplies: true }, "PUT");
    expect((await (await chat("flawed", "two")).json()).choices[0].message.content).toBe("from strong");
    expect((await get("/api/logs")).some((l: { notes?: string }) => l.notes?.includes("cut off"))).toBe(true);
  });

  it("asks a second model when the first is slow", async () => {
    await json("/api/routing-settings", { secondRequestSeconds: 1 }, "PUT");
    asked = [];
    const res = await chat("sleepy", "three");
    expect((await res.json()).choices[0].message.content).toBe("from strong");
    expect(res.headers.get("x-ai-routes-model")).toBe("strong");
    expect(asked).toEqual(["slow", "strong"]);
  });

  it("counts a repeated request and a thumbs down against the model", async () => {
    await json("/api/routing-settings", { secondRequestSeconds: 0, checkReplies: false }, "PUT");
    const { loadStats, statsKey } = await import("../src/gateway/engine/stats.js");
    const account = (await get("/api/accounts"))[0].id;
    const before = (await loadStats({ feedback: true })).get(statsKey(account, "strong"))!;
    await chat("Up/strong", "again please");
    await chat("Up/strong", "again please");
    const after = (await loadStats({ feedback: true })).get(statsKey(account, "strong"))!;
    expect(after.failures).toBeCloseTo(before.failures + 1, 1);
    expect((await loadStats()).get(statsKey(account, "strong"))!.failures).toBe(0);
    await expect(loadStats({ task: "chat", tail: true })).resolves.toBeDefined();
  });
});
