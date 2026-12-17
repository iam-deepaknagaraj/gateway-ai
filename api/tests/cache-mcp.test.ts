import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "55".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let hits = 0;
let key = "";

const post = (path: string, body: unknown, token = key, headers: Record<string, string> = {}) =>
  app.request(path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(body) });
const json = async (path: string, body: unknown) => (await app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();

beforeAll(async () => {
  const mock = new Hono();
  mock.post("/v1/chat/completions", async (c) => {
    hits++;
    const { stream } = await c.req.json();
    if (stream) return c.body(`data: {"choices":[{"delta":{"content":"n${hits}"}}]}\n\ndata: [DONE]\n\n`, 200, { "content-type": "text/event-stream" });
    return c.json({ choices: [{ message: { role: "assistant", content: `n${hits}` } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  });
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  const p = await json("/api/providers", { name: "Mock", baseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1` });
  await json("/api/accounts", { providerId: p.id, label: "main", apiKey: "sk-x", planKind: "paid" });
  await json("/api/routes", { alias: "coding", strategy: "priority", targets: [{ providerId: p.id, upstreamModel: "m" }] });
  key = (await json("/api/keys", { name: "t" })).key;
});
afterAll(() => upstream.close());

describe("response cache", () => {
  const ask = (extra: object, headers?: Record<string, string>) => post("/v1/chat/completions", { model: "coding", messages: [{ role: "user", content: "hi" }], ...extra }, key, headers);
  const settle = () => new Promise((r) => setTimeout(r, 30));

  it("repeats an answer only for identical requests that ask for a repeatable one", async () => {
    hits = 0;
    await (await ask({})).text();
    await settle();
    await (await ask({})).text();
    expect(hits).toBe(2); // no temperature 0: always asked afresh
    const first = await (await ask({ temperature: 0 })).text();
    await settle();
    const again = await ask({ temperature: 0 });
    expect(again.headers.get("x-ai-routes-cache")).toBe("hit");
    expect(await again.text()).toBe(first);
    expect(hits).toBe(3);
    await (await ask({ temperature: 0 }, { "cache-control": "no-cache" })).text();
    expect(hits).toBe(4);
  });

  it("replays a finished stream", async () => {
    hits = 0;
    const first = await (await ask({ temperature: 0, stream: true })).text();
    await settle();
    const again = await ask({ temperature: 0, stream: true });
    expect(await again.text()).toBe(first);
    expect(again.headers.get("content-type")).toContain("event-stream");
    expect(hits).toBe(1);
  });

  it("can be switched off", async () => {
    await app.request("/api/saver", { method: "PUT", headers: { "content-type": "application/json" }, body: '{"responseCache":false}' });
    hits = 0;
    await (await ask({ temperature: 0 })).text();
    await (await ask({ temperature: 0 })).text();
    expect(hits).toBe(2);
  });
});

describe("MCP server", () => {
  const rpc = async (method: string, params?: object, token = key) => (await post("/mcp", { jsonrpc: "2.0", id: 1, method, params }, token)).json();

  it("needs a key, answers the handshake and lists only reading tools for a gateway key", async () => {
    expect((await post("/mcp", { jsonrpc: "2.0", id: 1, method: "ping" }, "ar-wrong")).status).toBe(401);
    expect((await rpc("initialize", { protocolVersion: "2025-03-26" })).result.protocolVersion).toBe("2025-03-26");
    expect((await post("/mcp", { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    const names = (await rpc("tools/list")).result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain("list_routes");
    expect(names).toContain("free_models");
    expect(names).not.toContain("reroute");
    expect(names).not.toContain("add_route_model");
    expect((await rpc("tools/call", { name: "set_route_enabled", arguments: { route: "coding", enabled: false } })).error.message).toContain("admin");
    expect((await rpc("tools/call", { name: "list_routes" })).result.content[0].text).toContain("Mock/m");
    expect((await rpc("tools/call", { name: "usage_summary" })).result.isError).toBeUndefined();
    expect((await rpc("tools/call", { name: "list_resting" })).result.isError).toBeUndefined();
    expect((await rpc("tools/call", { name: "free_models" })).result.isError).toBeUndefined();
    expect((await rpc("tools/call", { name: "reroute" })).error.message).toContain("admin");
    expect((await rpc("tools/call", { name: "recent_requests", arguments: { limit: 2 } })).result.content[0].text).toContain("coding");
  });

  it("lets an admin change a route", async () => {
    process.env.ADMIN_TOKEN = "admin-test-token";
    const call = (name: string, args: object) => rpc("tools/call", { name, arguments: args }, "admin-test-token");
    expect((await call("add_route_model", { route: "coding", model: "Mock/org/second" })).result.content[0].text).toContain("Mock/org/second");
    expect((await call("remove_route_model", { route: "coding", model: "Mock/org/second" })).result.content[0].text).not.toContain("second");
    expect((await call("remove_route_model", { route: "coding", model: "Mock/m" })).result.isError).toBe(true);
    delete process.env.ADMIN_TOKEN;
  });
});
