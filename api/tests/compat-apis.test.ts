import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "66".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let key = "";
let limited = "";
const sent: { path: string; body: any }[] = [];

const post = (path: string, body: unknown, headers: Record<string, string> = { authorization: `Bearer ${key}` }) => app.request(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const admin = async (path: string, body: unknown) => (await post(path, body, {})).json();

beforeAll(async () => {
  const mock = new Hono();
  mock.post("/:p/v1/chat/completions", async (c) => {
    const body = await c.req.json();
    sent.push({ path: c.req.path, body });
    const tool = body.tools ? [{ index: 0, id: "t1", type: "function", function: { name: "read_file", arguments: '{"path":"a"}' } }] : undefined;
    const usage = { prompt_tokens: 3, completion_tokens: 2 };
    if (body.stream) {
      const chunk = (x: object) => `data: ${JSON.stringify(x)}\n\n`;
      return c.body(chunk({ choices: [{ delta: { content: "Hel" } }] }) + chunk({ choices: [{ delta: { content: "lo", tool_calls: tool }, finish_reason: "stop" }] }) + chunk({ choices: [], usage }) + "data: [DONE]\n\n", 200, { "content-type": "text/event-stream" });
    }
    return c.json({ choices: [{ message: { role: "assistant", content: `from ${c.req.param("p")}`, ...(tool ? { tool_calls: tool } : {}) }, finish_reason: "stop" }], usage });
  });
  for (const path of ["rerank", "search", "videos/generations"]) mock.post(`/:p/v1/${path}`, async (c) => {
    sent.push({ path: c.req.path, body: await c.req.json() });
    return c.json({ ok: path });
  });
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  const port = (upstream.address() as AddressInfo).port;
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  const targets = [];
  for (const name of ["One", "Two"]) {
    const p = await admin("/api/providers", { name, baseUrl: `http://127.0.0.1:${port}/${name}/v1` });
    await admin("/api/accounts", { providerId: p.id, label: name, apiKey: "sk", planKind: "paid" });
    targets.push({ providerId: p.id, upstreamModel: "m" });
  }
  await admin("/api/routes", { alias: "coding", strategy: "priority", targets });
  key = (await admin("/api/keys", { name: "t" })).key;
  limited = (await admin("/api/keys", { name: "l", allowedModels: ["coding"] })).key;
});
afterAll(() => upstream.close());

describe("Gemini style", () => {
  const body = { systemInstruction: { parts: [{ text: "be brief" }] }, contents: [{ role: "user", parts: [{ text: "hi" }] }], generationConfig: { maxOutputTokens: 20, temperature: 0.5 } };

  it("answers generateContent with the key in the Gemini header", async () => {
    sent.length = 0;
    const r = await post("/v1beta/models/coding:generateContent", body, { "x-goog-api-key": key });
    const j = await r.json();
    expect(j.candidates[0].content.parts[0].text).toBe("from One");
    expect(j.candidates[0].finishReason).toBe("STOP");
    expect(j.usageMetadata).toMatchObject({ promptTokenCount: 3, totalTokenCount: 5 });
    expect(sent[0].body.messages).toEqual([{ role: "system", content: "be brief" }, { role: "user", content: "hi" }]);
    expect(sent[0].body).toMatchObject({ max_tokens: 20, temperature: 0.5 });
  });

  it("streams, turns tool calls back into function calls, and keeps tool results matched", async () => {
    sent.length = 0;
    const r = await post(`/v1beta/models/coding:streamGenerateContent?alt=sse&key=${key}`, {
      contents: [
        { role: "user", parts: [{ text: "read a" }] },
        { role: "model", parts: [{ functionCall: { name: "read_file", args: { path: "a" } } }] },
        { role: "user", parts: [{ functionResponse: { name: "read_file", response: { text: "x" } } }] },
      ],
      tools: [{ functionDeclarations: [{ name: "read_file", parameters: { type: "OBJECT", properties: { path: { type: "STRING" } } } }] }],
    }, {});
    const text = await r.text();
    expect(text).toContain('"text":"Hel"');
    expect(text).toContain('"functionCall":{"name":"read_file","args":{"path":"a"}}');
    const m = sent[0].body.messages;
    expect(m[2].tool_call_id).toBe(m[1].tool_calls[0].id);
    expect(sent[0].body.tools[0].function.parameters).toEqual({ type: "object", properties: { path: { type: "string" } } });
  });

  it("refuses a wrong key in Gemini's error shape, and lists models", async () => {
    const r = await post("/v1beta/models/coding:generateContent", body, { "x-goog-api-key": "ar-wrong" });
    expect(r.status).toBe(401);
    expect((await r.json()).error.status).toBe("UNAUTHENTICATED");
    const list = await (await app.request(`/v1beta/models?key=${key}`)).json();
    expect(list.models.map((x: { name: string }) => x.name)).toContain("models/coding");
  });
});

describe("Ollama style", () => {
  it("streams lines by default and takes the key from the address", async () => {
    const r = await post(`/ollama/${key}/api/chat`, { model: "coding:latest", messages: [{ role: "user", content: "hi" }] }, {});
    const lines = (await r.text()).trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => l.message.content).join("")).toBe("Hello");
    expect(lines.at(-1)).toMatchObject({ done: true, done_reason: "stop", prompt_eval_count: 3, eval_count: 2 });
  });

  it("answers generate and tags with a header key, and needs some key", async () => {
    const j = await (await post("/ollama/api/generate", { model: "coding", prompt: "hi", stream: false })).json();
    expect(j).toMatchObject({ response: "from One", done: true });
    const tags = await (await app.request(`/ollama/${key}/api/tags`)).json();
    expect(tags.models.map((m: { name: string }) => m.name)).toContain("coding");
    expect((await post("/ollama/api/chat", { model: "coding", messages: [] }, {})).status).toBe(401);
  });
});

describe("rerank, video and search", () => {
  it("passes them to the named provider", async () => {
    sent.length = 0;
    expect((await (await post("/v1/rerank", { model: "One/r", query: "q", documents: ["a"] })).json()).ok).toBe("rerank");
    expect((await (await post("/v1/videos/generations", { model: "One/v", prompt: "p" })).json()).ok).toBe("videos/generations");
    expect((await (await post("/v1/search", { model: "Two/web", query: "q" })).json()).ok).toBe("search");
    expect(sent.map((s) => s.body.model)).toEqual(["r", "v", undefined]);
  });
});

describe("merged answers", () => {
  const ask = (extra: object = {}, k = key) => post("/v1/chat/completions", { model: "merge/coding", messages: [{ role: "user", content: "hi" }], ...extra }, { authorization: `Bearer ${k}` });

  it("asks two providers, then has the route write one answer from the drafts", async () => {
    sent.length = 0;
    const r = await ask({}, limited); // a key limited to the route may merge it
    expect(r.status).toBe(200);
    expect(r.headers.get("x-ai-routes-merged")).toBe("2");
    expect(sent).toHaveLength(3);
    expect(sent[2].body.messages[0].content).toContain("from Two");
  });

  it("does not merge requests that use tools, and names a missing route", async () => {
    sent.length = 0;
    await ask({ tools: [{ type: "function", function: { name: "f", parameters: {} } }] });
    expect(sent).toHaveLength(1);
    expect((await post("/v1/chat/completions", { model: "merge/nope", messages: [] })).status).toBe(404);
    expect((await post("/v1/chat/completions", { model: "fusion/nope", messages: [] })).status).toBe(404);
  });
});
