import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";
import { maskRequest, restoreReply } from "../src/gateway/masking.js";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "95".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let providerId = 0;
let accountId = 0;
let seen: any = null;
let hook: any = null;

const json = async (path: string, body: unknown, method = "POST") => (await app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
const get = async (path: string) => (await app.request(path)).json();
const chat = (key: string, body: object) => app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(body) });

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) => c.json({ data: [{ id: "a" }, { id: "b" }] }));
  mock.post("/v1/chat/completions", async (c) => {
    seen = await c.req.json();
    // says back what it was sent; a stream splits the placeholder in two
    const text = String(seen.messages.at(-1).content);
    if (!seen.stream) return c.json({ choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 600, completion_tokens: 400 } });
    const half = text.indexOf("MASK") + 2;
    const chunk = (content: string, finish: string | null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: finish }] })}\n\n`;
    return c.body(chunk(text.slice(0, half), null) + chunk(text.slice(half), "stop") + "data: [DONE]\n\n", 200, { "content-type": "text/event-stream" });
  });
  mock.post("/hook", async (c) => ((hook = await c.req.json()), c.json({})));
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  providerId = (await json("/api/providers", { name: "Up", baseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`, type: "openai-compat" })).id;
  accountId = (await json("/api/accounts", { providerId, label: "u", apiKey: "sk", planKind: "paid" })).id;
  await get(`/api/accounts/${accountId}/models?refresh=1`);
});
afterAll(() => upstream.close());

const secret = "gsk_abcdefghij1234567890XYZ";

describe("masking", () => {
  it("hides secrets and personal data, and leaves ordinary code alone", () => {
    const content = `key ${secret} mail jo@example.com card 4111 1111 1111 1111 order 1234 5678 9012 3456 password="hunter22x" db postgres://u:pw12@host token = getToken()`;
    const out = maskRequest({ messages: [{ role: "user", content }] }, { secrets: true, personal: true });
    const text = out.body.messages[0].content as string;
    for (const hidden of [secret, "jo@example.com", "4111 1111", "hunter22x", "pw12"]) expect(text).not.toContain(hidden);
    expect(text).toContain("1234 5678 9012 3456"); // not a card number
    expect(text).toContain("token = getToken()");
    expect(maskRequest({ messages: [{ role: "user", content }] }, { secrets: false, personal: false }).originals).toEqual([]);
  });

  it("puts values back inside tool arguments, escaped", async () => {
    const res = new Response(JSON.stringify({ choices: [{ message: { tool_calls: [{ function: { arguments: '{"k":"[[MASKED_1]]"}' } }] } }] }), { headers: { "content-type": "application/json" } });
    const j = await (await restoreReply(res, ['a"b'])).json();
    expect(JSON.parse(j.choices[0].message.tool_calls[0].function.arguments)).toEqual({ k: 'a"b' });
  });

  it("sends the placeholder to the provider and the real value back, streamed or not", async () => {
    await json("/api/masking", { secrets: true }, "PUT");
    const key = (await json("/api/keys", { name: "m" })).key;
    const ask = { model: "Up/a", messages: [{ role: "user", content: `use ${secret} now` }] };
    const plain = await (await chat(key, ask)).json();
    expect(seen.messages[0].content).toBe("use [[MASKED_1]] now");
    expect(plain.choices[0].message.content).toBe(`use ${secret} now`);
    const stream = await (await chat(key, { ...ask, stream: true })).text();
    const said = stream.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)).choices?.[0]?.delta?.content ?? "").join("");
    expect(said).toBe(`use ${secret} now`);
    await json("/api/masking", { secrets: false }, "PUT");
  });
});

describe("projects, alerts and prompts", () => {
  it("gives a key its own meaning of auto, and a report", async () => {
    const { id, key } = await json("/api/keys", { name: "proj", defaultModel: "Up/b" });
    expect((await chat(key, { model: "auto", messages: [{ role: "user", content: "hi" }] })).status).toBe(200);
    expect(seen.model).toBe("b");
    const report = await get(`/api/keys/${id}/report`);
    expect(report).toEqual([expect.objectContaining({ model: "b", requests: 1, tokens: 1000 })]);
  });

  it("raises an alert near a limit and posts it once", async () => {
    await json("/api/keys", { name: "small", dailyTokens: 1000 }).then(({ key }) => chat(key, { model: "Up/a", messages: [{ role: "user", content: "hi" }] }));
    const alerts = await get("/api/alerts");
    expect(alerts).toEqual([expect.objectContaining({ level: "critical", title: "Project token limit reached" })]);
    const url = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/hook`;
    expect(await json("/api/alert-settings", { webhookUrl: url }, "PUT")).toEqual({ webhookHost: new URL(url).host });
    const { sendNewAlerts } = await import("../src/gateway/alerts.js");
    await sendNewAlerts();
    expect(hook.text).toContain("Project token limit reached");
    hook = null;
    await sendNewAlerts();
    expect(hook).toBeNull();
  });

  it("keeps saved prompts", async () => {
    await json("/api/prompts", [{ name: "short", text: "Be brief." }], "PUT");
    expect(await get("/api/prompts")).toEqual([{ name: "short", text: "Be brief." }]);
  });
});
