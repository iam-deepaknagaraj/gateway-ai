import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "55".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let providerId = 0;
let lastChat: any = null;
let lastForm: Record<string, string> = {};
let imageBody: any = null;

const J = (method: string, body?: unknown) => ({ method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const api = async (path: string, init?: RequestInit) => app.request(path, init);
const makeKey = async () => ((await (await api("/api/keys", J("POST", { name: "k" }))).json()) as { key: string }).key;
const post = (path: string, key: string, body: object, headers: Record<string, string> = {}) =>
  app.request(path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}`, ...headers }, body: JSON.stringify(body) });
const events = (text: string) => text.split("\n\n").filter(Boolean).map((b) => ({ name: /^event: (.*)$/m.exec(b)?.[1], data: JSON.parse(/^data: (.*)$/m.exec(b)![1]) }));

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) => c.json({ data: [{ id: "gpt-x" }, { id: "dall-e-x" }, { id: "tts-x" }, { id: "whisper-x" }] }));
  mock.post("/v1/chat/completions", async (c) => {
    const b = await c.req.json();
    lastChat = b;
    const wantsTool = JSON.stringify(b.messages).includes("weather");
    if (b.stream) {
      const lines = wantsTool
        ? [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "get_weather", arguments: '{"city"' } }] } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':"Paris"}' } }] }, finish_reason: "tool_calls" }] }]
        : [{ choices: [{ delta: { content: "Hel" } }] }, { choices: [{ delta: { content: "lo" }, finish_reason: "stop" }] }];
      const body = [...lines, { choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } }].map((l) => `data: ${JSON.stringify(l)}\n\n`).join("") + "data: [DONE]\n\n";
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    }
    const message = wantsTool ? { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"Paris"}' } }] } : { role: "assistant", content: "Hello there" };
    return c.json({ choices: [{ message, finish_reason: wantsTool ? "tool_calls" : "stop" }], usage: { prompt_tokens: 7, completion_tokens: 3 } });
  });
  mock.post("/v1/images/generations", async (c) => {
    imageBody = await c.req.json();
    return c.json({ created: 1, data: [{ url: "https://example.com/cat.png" }] });
  });
  mock.post("/v1/audio/speech", async () => new Response(new Uint8Array([1, 2, 3, 4]), { headers: { "content-type": "audio/mpeg" } }));
  mock.post("/v1/audio/transcriptions", async (c) => {
    const f = await c.req.formData();
    lastForm = { model: String(f.get("model")), file: (f.get("file") as File)?.name ?? "" };
    return c.json({ text: "hello world" });
  });
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  const port = (upstream.address() as AddressInfo).port;
  const { migrateDb } = await import("../src/db/migrate.js");
  await migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  providerId = (await (await api("/api/providers", J("POST", { name: "Mock", baseUrl: `http://127.0.0.1:${port}/v1` }))).json()).id;
  await api("/api/accounts", J("POST", { providerId, label: "main", apiKey: "sk-x", planKind: "paid" }));
});
afterAll(() => upstream.close());

describe("Anthropic /v1/messages", () => {
  it("translates a request and the answer, and accepts x-api-key", async () => {
    const key = await makeKey();
    const r = await app.request("/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: "Mock/gpt-x", max_tokens: 50, system: "Be brief", stop_sequences: ["END"], messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] }),
    });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j).toMatchObject({ type: "message", role: "assistant", model: "Mock/gpt-x", stop_reason: "end_turn", content: [{ type: "text", text: "Hello there" }], usage: { input_tokens: 7, output_tokens: 3 } });
    expect(lastChat).toMatchObject({ model: "gpt-x", max_tokens: 50, stop: ["END"], messages: [{ role: "system", content: "Be brief" }, { role: "user", content: "hi" }] });
  });
  it("maps tools, tool calls and tool results", async () => {
    const key = await makeKey();
    const tools = [{ name: "get_weather", description: "Weather", input_schema: { type: "object", properties: { city: { type: "string" } } } }];
    const r = await post("/v1/messages", key, { model: "Mock/gpt-x", max_tokens: 50, tools, tool_choice: { type: "any" }, messages: [{ role: "user", content: "weather in Paris?" }] });
    const j = await r.json();
    expect(lastChat.tools[0]).toMatchObject({ type: "function", function: { name: "get_weather" } });
    expect(lastChat.tool_choice).toBe("required");
    expect(j.stop_reason).toBe("tool_use");
    expect(j.content[0]).toMatchObject({ type: "tool_use", id: "call_1", name: "get_weather", input: { city: "Paris" } });
    // sending the tool result back
    await post("/v1/messages", key, {
      model: "Mock/gpt-x",
      max_tokens: 50,
      tools,
      messages: [
        { role: "user", content: "weather in Paris?" },
        { role: "assistant", content: [{ type: "tool_use", id: "call_1", name: "get_weather", input: { city: "Paris" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "Sunny" }] },
      ],
    });
    expect(lastChat.messages[1]).toMatchObject({ role: "assistant", tool_calls: [{ id: "call_1", function: { name: "get_weather", arguments: '{"city":"Paris"}' } }] });
    expect(lastChat.messages[2]).toEqual({ role: "tool", tool_call_id: "call_1", content: "Sunny" });
  });
  it("converts images", async () => {
    await post("/v1/messages", await makeKey(), { model: "Mock/gpt-x", max_tokens: 5, messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }, { type: "text", text: "what is this" }] }] });
    expect(lastChat.messages[0].content[0]).toEqual({ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } });
  });
  it("streams Anthropic events", async () => {
    const r = await post("/v1/messages", await makeKey(), { model: "Mock/gpt-x", max_tokens: 50, stream: true, messages: [{ role: "user", content: "hi" }] });
    const list = events(await r.text());
    expect(list.map((e) => e.name)).toEqual(["message_start", "content_block_start", "content_block_delta", "content_block_delta", "content_block_stop", "message_delta", "message_stop"]);
    expect(list.filter((e) => e.name === "content_block_delta").map((e) => e.data.delta.text).join("")).toBe("Hello");
    expect(list.find((e) => e.name === "message_delta")!.data).toMatchObject({ delta: { stop_reason: "end_turn" }, usage: { input_tokens: 7, output_tokens: 3 } });
  });
  it("streams tool calls", async () => {
    const r = await post("/v1/messages", await makeKey(), { model: "Mock/gpt-x", max_tokens: 50, stream: true, tools: [{ name: "get_weather", input_schema: {} }], messages: [{ role: "user", content: "weather?" }] });
    const list = events(await r.text());
    expect(list.find((e) => e.name === "content_block_start")!.data.content_block).toMatchObject({ type: "tool_use", id: "call_1", name: "get_weather" });
    expect(list.filter((e) => e.data.delta?.type === "input_json_delta").map((e) => e.data.delta.partial_json).join("")).toBe('{"city":"Paris"}');
    expect(list.find((e) => e.name === "message_delta")!.data.delta.stop_reason).toBe("tool_use");
  });
  it("answers errors in Anthropic's shape", async () => {
    const r = await post("/v1/messages", await makeKey(), { model: "Nope/none", max_tokens: 5, messages: [{ role: "user", content: "hi" }] });
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ type: "error", error: { type: "not_found_error" } });
  });
});

describe("OpenAI /v1/responses", () => {
  it("translates input and instructions, and answers in the Responses shape", async () => {
    const r = await post("/v1/responses", await makeKey(), { model: "Mock/gpt-x", instructions: "Be brief", max_output_tokens: 40, input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }] });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j).toMatchObject({ object: "response", status: "completed", model: "Mock/gpt-x", output: [{ type: "message", content: [{ type: "output_text", text: "Hello there" }] }], usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 } });
    expect(lastChat).toMatchObject({ max_tokens: 40, messages: [{ role: "system", content: "Be brief" }, { role: "user", content: "hi" }] });
  });
  it("accepts a plain string input and function tools", async () => {
    const r = await post("/v1/responses", await makeKey(), { model: "Mock/gpt-x", input: "weather in Paris?", tools: [{ type: "function", name: "get_weather", parameters: { type: "object", properties: {} } }, { type: "web_search" }] });
    const j = await r.json();
    expect(lastChat.tools).toHaveLength(1); // the built-in web_search tool has no equivalent and is dropped
    expect(j.output[0]).toMatchObject({ type: "function_call", call_id: "call_1", name: "get_weather", arguments: '{"city":"Paris"}' });
  });
  it("maps function_call and function_call_output items back to chat messages", async () => {
    await post("/v1/responses", await makeKey(), { model: "Mock/gpt-x", input: [{ role: "user", content: "weather?" }, { type: "function_call", call_id: "c1", name: "get_weather", arguments: "{}" }, { type: "function_call_output", call_id: "c1", output: "Sunny" }] });
    expect(lastChat.messages[1]).toMatchObject({ role: "assistant", tool_calls: [{ id: "c1" }] });
    expect(lastChat.messages[2]).toEqual({ role: "tool", tool_call_id: "c1", content: "Sunny" });
  });
  it("streams Responses events", async () => {
    const r = await post("/v1/responses", await makeKey(), { model: "Mock/gpt-x", input: "hi", stream: true });
    const list = events(await r.text());
    const names = list.map((e) => e.name);
    expect(names[0]).toBe("response.created");
    expect(names.at(-1)).toBe("response.completed");
    expect(list.filter((e) => e.name === "response.output_text.delta").map((e) => e.data.delta).join("")).toBe("Hello");
    expect(list.at(-1)!.data.response).toMatchObject({ status: "completed", output: [{ content: [{ text: "Hello" }] }], usage: { input_tokens: 7, output_tokens: 3 } });
    expect(list.map((e) => e.data.sequence_number)).toEqual(list.map((_, i) => i));
  });
});

describe("images and audio", () => {
  it("proxies image generation with the upstream model name", async () => {
    const r = await post("/v1/images/generations", await makeKey(), { model: "Mock/dall-e-x", prompt: "a cat", size: "256x256" });
    expect(r.status).toBe(200);
    expect((await r.json()).data[0].url).toContain("cat.png");
    expect(imageBody).toMatchObject({ model: "dall-e-x", prompt: "a cat", size: "256x256" });
  });
  it("returns speech audio as binary", async () => {
    const r = await post("/v1/audio/speech", await makeKey(), { model: "Mock/tts-x", input: "hello", voice: "alloy" });
    expect(r.headers.get("content-type")).toBe("audio/mpeg");
    expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([1, 2, 3, 4]);
  });
  it("forwards a transcription upload with the model rewritten", async () => {
    const form = new FormData();
    form.append("model", "Mock/whisper-x");
    form.append("file", new File([new Uint8Array([9, 9])], "clip.wav", { type: "audio/wav" }));
    const r = await app.request("/v1/audio/transcriptions", { method: "POST", headers: { authorization: `Bearer ${await makeKey()}` }, body: form });
    expect(r.status).toBe(200);
    expect((await r.json()).text).toBe("hello world");
    expect(lastForm).toEqual({ model: "whisper-x", file: "clip.wav" });
  });
  it("explains when nothing can serve it", async () => {
    const r = await post("/v1/images/generations", await makeKey(), { prompt: "x" });
    expect(r.status).toBe(400);
  });
});
