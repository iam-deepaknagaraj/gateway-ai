import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "00".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let gwKey = "";
let seenAuth = "";
let seenModel = "";

const call = (path: string, init: RequestInit = {}, key = gwKey) =>
  app.request(path, { ...init, headers: { "content-type": "application/json", authorization: `Bearer ${key}`, ...(init.headers as object) } });

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) => c.json({ data: [{ id: "llama-x" }] }));
  mock.post("/v1/chat/completions", async (c) => {
    seenAuth = c.req.header("authorization") ?? "";
    const b = await c.req.json();
    seenModel = b.model;
    if (b.model === "boom") return c.json({ error: { message: "rate limited" } }, 429);
    if (b.stream) {
      const enc = new TextEncoder();
      const body = new ReadableStream({
        start(ctl) {
          ctl.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
          ctl.enqueue(enc.encode('data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":5}}\n\n'));
          ctl.enqueue(enc.encode("data: [DONE]\n\n"));
          ctl.close();
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    }
    return c.json({ choices: [{ message: { role: "assistant", content: "hello" } }], usage: { prompt_tokens: 2, completion_tokens: 4 } });
  });
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  const port = (upstream.address() as AddressInfo).port;

  const { migrateDb } = await import("../src/db/migrate.js");
  await migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);

  const p = await (await app.request("/api/providers", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Mock", baseUrl: `http://127.0.0.1:${port}/v1` }) })).json();
  await app.request("/api/accounts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ providerId: p.id, label: "a", apiKey: "sk-secret" }) });
  gwKey = (await (await app.request("/api/keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "t" }) })).json()).key;
});

afterAll(() => upstream.close());

describe("gateway", () => {
  it("lets a key limited to auto use tab completion, which goes to the fast route", async () => {
    const admin = (path: string, body?: object) => app.request(path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
    const [p] = await (await admin("/api/providers")).json();
    const route = await (await admin("/api/routes", { alias: "fast", strategy: "priority", targets: [{ providerId: p.id, upstreamModel: "llama-x" }] })).json();
    const { key } = await (await admin("/api/keys", { name: "only-auto", allowedModels: ["auto"] })).json();
    const res = await call("/v1/completions", { method: "POST", body: JSON.stringify({ model: "auto", prompt: "x = " }) }, key);
    expect(res.status).toBe(200);
    expect((await call("/v1/completions", { method: "POST", body: JSON.stringify({ model: "fast", prompt: "x = " }) }, key)).status).toBe(403);
    await app.request(`/api/routes/${route.id}`, { method: "DELETE" });
  });

  it("serves tab completion through a chat model", async () => {
    const res = await call("/v1/completions", { method: "POST", body: JSON.stringify({ model: "Mock/llama-x", prompt: "greeting = " }) });
    expect(res.status).toBe(200);
    expect((await res.json()).choices[0].text).toBe("hello");
    expect((await call("/v1/completions", { method: "POST", body: JSON.stringify({ model: "Mock/llama-x" }) })).status).toBe(400);
  });

  it("rejects missing / bad keys", async () => {
    expect((await app.request("/v1/models")).status).toBe(401);
    expect((await call("/v1/models", {}, "nope")).status).toBe(401);
  });

  it("never exposes stored credentials", async () => {
    const text = await (await app.request("/api/accounts")).text();
    expect(text).not.toContain("sk-secret");
    expect(text).not.toContain("encryptedCredential");
  });

  it("lists models prefixed by provider", async () => {
    const j = await (await call("/v1/models")).json();
    expect(j.data[0].id).toBe("Mock/llama-x");
  });

  it("proxies non-stream, swaps model and decrypts the upstream key", async () => {
    const r = await call("/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "mock/llama-x", messages: [] }) });
    expect(r.status).toBe(200);
    expect((await r.json()).choices[0].message.content).toBe("hello");
    expect(seenModel).toBe("llama-x");
    expect(seenAuth).toBe("Bearer sk-secret");
  });

  it("streams SSE through and logs usage", async () => {
    const r = await call("/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "Mock/llama-x", stream: true, messages: [] }) });
    expect(r.headers.get("content-type")).toContain("text/event-stream");
    const text = await r.text();
    expect(text).toContain("[DONE]");
    await new Promise((r) => setTimeout(r, 100));
    const logs = await (await app.request("/api/logs")).json();
    expect(logs[0]).toMatchObject({ status: 200, tokensIn: 3, tokensOut: 5 });
  });

  it("passes upstream errors through and logs them", async () => {
    const r = await call("/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "Mock/boom", messages: [] }) });
    expect(r.status).toBe(429);
    const logs = await (await app.request("/api/logs")).json();
    expect(logs[0].status).toBe(429);
  });

  it("validates model format and unknown provider", async () => {
    expect((await call("/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "x" }) })).status).toBe(400);
    expect((await call("/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "nope/x" }) })).status).toBe(404);
  });

  it("revoked keys stop working", async () => {
    const k = await (await app.request("/api/keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "r" }) })).json();
    await app.request(`/api/keys/${k.id}`, { method: "DELETE" });
    expect((await call("/v1/models", {}, k.key)).status).toBe(401);
  });
});
