import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "93".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let key = "";
let seen: any = null;

const send = (path: string, body: unknown, method = "POST", bearer = key) => app.request(path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` }, body: JSON.stringify(body) });
const json = async (path: string, body: unknown, method = "POST") => (await send(path, body, method)).json();
const get = async (path: string) => (await app.request(path)).json();
const mark = { cache_control: { type: "ephemeral" } };
const claude = (model: string) => send("/v1/messages", { model, max_tokens: 100, system: [{ type: "text", text: "You are helpful.", ...mark }], messages: [{ role: "user", content: [{ type: "text", text: "hi", ...mark }] }] });

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) => c.json({ data: [{ id: "m" }] }));
  mock.post("/v1/chat/completions", async (c) => ((seen = await c.req.json()), c.json({ choices: [{ message: { content: "short summary" } }], usage: { prompt_tokens: 50, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 40 } } })));
  mock.post("/v1/messages", async (c) => ((seen = await c.req.json()), c.json({ id: "x", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 5, cache_read_input_tokens: 90, cache_creation_input_tokens: 5, output_tokens: 1 } })));
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  const baseUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`;
  for (const [name, type] of [["Open", "openai-compat"], ["Claude", "anthropic"]]) {
    const providerId = (await json("/api/providers", { name, baseUrl, type })).id;
    const accountId = (await json("/api/accounts", { providerId, label: name, apiKey: "sk", planKind: "paid" })).id;
    await get(`/api/accounts/${accountId}/models?refresh=1`);
  }
  key = (await json("/api/keys", { name: "t" })).key;
});
afterAll(() => upstream.close());

describe("prompt caching", () => {
  it("passes the marks to a provider that understands them and reports what was read from cache", async () => {
    const res = await claude("Claude/m");
    expect(res.status).toBe(200);
    expect(seen.system).toEqual([{ type: "text", text: "You are helpful.", ...mark }]);
    expect(seen.messages[0].content).toEqual([{ type: "text", text: "hi", ...mark }]);
    expect((await res.json()).usage).toEqual({ input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 90 });
    expect((await get("/api/logs"))[0].cachedTokens).toBe(90);
  });

  it("removes them for every other provider, which gets plain text", async () => {
    expect((await claude("Open/m")).status).toBe(200);
    expect(JSON.stringify(seen)).not.toContain("cache_control");
    expect(seen.messages).toEqual([{ role: "system", content: "You are helpful." }, { role: "user", content: "hi" }]);
  });
});

describe("opt-in savings", () => {
  const tool = (name: string, description: string) => ({ type: "function", function: { name, description, parameters: { type: "object", properties: {} } } });
  const tools = [...Array.from({ length: 30 }, (_, i) => tool(`calendar_thing_${i}`, "Manage meetings")), ...Array.from({ length: 9 }, (_, i) => tool(`read_file_${i}`, "Open a document"))];
  const chat = (body: object) => send("/v1/chat/completions", { model: "Open/m", ...body });

  it("sends the whole tool list until switched on, then only the likely ones", async () => {
    await chat({ tools, messages: [{ role: "user", content: "fix the parser" }] });
    expect(seen.tools).toHaveLength(39);
    await json("/api/saver", { selectTools: true }, "PUT");
    await chat({ tools, messages: [{ role: "user", content: "fix the parser please" }] });
    expect(seen.tools).toHaveLength(9);
  });

  it("caps a title request that set no limit", async () => {
    await json("/api/saver", { capShortTasks: true }, "PUT");
    await chat({ messages: [{ role: "user", content: "Write a title for this chat" }] });
    expect(seen.max_tokens).toBe(1000);
  });

  it("summarises old turns above the size you set, keeping the newest", async () => {
    await json("/api/routes", { alias: "auto", targets: [{ providerId: 1, upstreamModel: "m" }] });
    await json("/api/saver", { summarizeOverTokens: 2000 }, "PUT");
    const messages = Array.from({ length: 21 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `${i} ${"word ".repeat(200)}` }));
    await chat({ messages });
    expect(seen.messages.length).toBeLessThan(21);
    expect(seen.messages[0].content).toContain("short summary");
    expect(seen.messages.at(-1)).toEqual(messages.at(-1));
  });

  it("keeps a saved answer across a restart only when asked", async () => {
    await json("/api/saver", { cacheToDisk: true, summarizeOverTokens: null }, "PUT");
    const ask = { temperature: 0, messages: [{ role: "user", content: "same again" }] };
    await (await chat(ask)).text();
    const cache = await import("../src/lib/response-cache.js");
    await new Promise((r) => setTimeout(r, 300));
    const { db } = await import("../src/db/client.js");
    const { responseCacheRows } = await import("../src/db/schema.js");
    const rows = await db.select().from(responseCacheRows);
    expect(rows).toHaveLength(1);
    expect(rows[0].data).not.toContain("short summary"); // encrypted
    expect((await cache.cachedFromDisk(rows[0].key))?.body).toContain("short summary");
  });
});
