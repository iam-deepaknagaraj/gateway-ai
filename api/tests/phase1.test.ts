import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "77".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let providerId = 0;
let accountId = 0;
let key = "";
const sent: any[] = [];
let limited = 0; // how many of the next calls answer 429

const post = (path: string, body: unknown, method = "POST") => app.request(path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
const json = async (path: string, body: unknown) => (await app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
const get = async (path: string) => (await app.request(path)).json();
const chat = (extra: object = {}) => post("/v1/chat/completions", { model: "coding", messages: [{ role: "user", content: "hi" }], ...extra });
const tools = [{ type: "function", function: { name: "read_file", description: "Read. ".repeat(400), parameters: { $schema: "x", type: "object", properties: { path: { type: "string", description: "p".repeat(900) } } } } }];
const call = (path: string) => ({ choices: [{ message: { tool_calls: [{ id: "t", type: "function", function: { name: "read_file", arguments: JSON.stringify({ path }) } }] } }] });

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) => c.json({ data: [{ id: "talker" }, { id: "agent" }, { id: "late" }] }));
  mock.post("/v1/chat/completions", async (c) => {
    const body = await c.req.json();
    sent.push(body);
    if (limited > 0) {
      limited--;
      return c.json({ error: { message: "slow down" } }, 429, { "retry-after": "1" });
    }
    if (body.model === "late") return c.json({ error: { message: "busy" } }, 503);
    if (body.messages.some((m: any) => m.role === "tool")) return c.json(body.model === "agent" ? call("src/config/limits.ts") : { choices: [{ message: { content: "The limits are in a file." } }] });
    return c.json({ choices: [{ message: { content: body.model } }] });
  });
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  providerId = (await json("/api/providers", { name: "Mock", baseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1` })).id;
  accountId = (await json("/api/accounts", { providerId, label: "main", apiKey: "sk", planKind: "paid" })).id;
  await get(`/api/accounts/${accountId}/models?refresh=1`);
  await json("/api/routes", { alias: "coding", strategy: "priority", targets: [{ providerId, upstreamModel: "talker" }, { providerId, upstreamModel: "agent" }] });
  key = (await json("/api/keys", { name: "t" })).key;
});
afterAll(() => upstream.close());
beforeEach(async () => {
  sent.length = 0;
  limited = 0;
  await app.request(`/api/accounts/${accountId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: '{"clearCooldown":true}' });
});

describe("agent-ready test", () => {
  it("judges answers, leaving rate limits and outages undecided", async () => {
    const { judge } = await import("../src/gateway/agent-check.js");
    expect(judge(200, call("src/config/limits.ts")).status).toBe("ok");
    expect(judge(200, call("README.md")).status).toBe("fail");
    expect(judge(200, { choices: [{ message: { content: "sure" } }] }).status).toBe("fail");
    expect(judge(400, { error: { message: "tools not supported" } }).status).toBe("fail");
    expect([judge(429, null).status, judge(503, null).status, judge(401, null).status]).toEqual([null, null, null]);
  });

  it("sends requests with tools to the model that passed, and leaves plain ones alone", async () => {
    const { checkAgents } = await import("../src/gateway/agent-check.js");
    await checkAgents();
    const [route] = await get("/api/routes");
    expect(route.targets.map((t: any) => t.agent.status)).toEqual(["fail", "ok"]);
    sent.length = 0;
    expect((await (await chat({ tools })).json()).choices[0].message.content).toBe("agent");
    expect((await (await chat()).json()).choices[0].message.content).toBe("talker");
  });

  it("shortens long tool text but not names or parameters", async () => {
    await chat({ tools });
    const f = sent.at(-1).tools[0].function;
    expect(f.name).toBe("read_file");
    expect(f.description.length).toBeLessThan(620);
    expect(f.parameters.$schema).toBeUndefined();
    expect(f.parameters.properties.path.type).toBe("string");
    expect(f.parameters.properties.path.description.length).toBeLessThan(210);
  });
});

describe("waiting and warnings", () => {
  it("waits a moment for a rate-limited model and then answers", async () => {
    limited = 2; // both models say "too many requests, try in 1 second"
    const started = Date.now();
    const r = await chat();
    expect(r.status).toBe(200);
    expect(Date.now() - started).toBeGreaterThan(900);
    expect(sent).toHaveLength(3);
  }, 15_000);

  it("does not wait when told not to, and reports the route as blocked", async () => {
    process.env.MAX_WAIT_SECONDS = "0";
    limited = 2;
    expect((await chat()).status).toBe(429);
    const [health] = await get("/api/route-health");
    expect(health).toMatchObject({ route: "coding", state: "blocked" });
    delete process.env.MAX_WAIT_SECONDS;
  });

  it("fills published limits for a new free account only", async () => {
    const p = await json("/api/providers", { name: "OR", baseUrl: "https://openrouter.ai/api/v1" });
    const { knownLimits } = await import("../src/gateway/known-limits.js");
    expect(knownLimits("https://openrouter.ai/api/v1")).toMatchObject({ rpm: 20, rpd: 50 });
    expect(knownLimits("https://api.groq.com/openai/v1")).toBeUndefined();
    expect(p.id).toBeGreaterThan(providerId);
  });
});
