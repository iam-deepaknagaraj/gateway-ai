import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "ff".repeat(32);

let upstream: ReturnType<typeof serve>;
let app: typeof import("../src/app.js").app;
let seen: { messages: { role: string; content: string }[] } | null = null;
const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const chat = (key: string, messages: unknown[]) => app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ model: "U/m", messages }) });

beforeAll(async () => {
  const up = new Hono();
  up.post("/v1/chat/completions", async (c) => {
    seen = await c.req.json();
    return c.json({ id: "x", object: "chat.completion", model: "m", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  });
  upstream = serve({ fetch: up.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  const port = (upstream.address() as AddressInfo).port;
  await (await import("../src/db/migrate.js")).migrateDb();
  app = (await import("../src/app.js")).app;
  const p = await (await app.request("/api/providers", j({ name: "U", baseUrl: `http://127.0.0.1:${port}/v1` }))).json();
  await app.request("/api/accounts", j({ providerId: p.id, label: "k", apiKey: "k" }));
});
afterAll(() => upstream?.close());

describe("client profiles", () => {
  it("withClientPrompt puts the prompt first, once", async () => {
    const { withClientPrompt } = await import("../src/gateway/client-profile.js");
    const body = { messages: [{ role: "user", content: "hi" }] };
    const a = withClientPrompt(body, "  Be brief.  ") as typeof body;
    expect(a.messages).toEqual([{ role: "system", content: "Be brief." }, { role: "user", content: "hi" }]);
    expect(withClientPrompt(a, "Be brief.")).toBe(a);
    expect(withClientPrompt(body, "")).toBe(body);
    expect(withClientPrompt({}, "x")).toEqual({});
  });
  it("a key with a prompt adds it to what the model receives; a key without one adds nothing", async () => {
    const withP = await (await app.request("/api/keys", j({ name: "bot", systemPrompt: "You are the support bot." }))).json();
    const plain = await (await app.request("/api/keys", j({ name: "plain" }))).json();
    expect((await chat(withP.key, [{ role: "user", content: "hello" }])).status).toBe(200);
    expect(seen!.messages[0]).toEqual({ role: "system", content: "You are the support bot." });
    expect(seen!.messages).toHaveLength(2);
    expect((await chat(plain.key, [{ role: "user", content: "hello" }])).status).toBe(200);
    expect(seen!.messages).toHaveLength(1);
  });
  it("can be changed and removed", async () => {
    const k = await (await app.request("/api/keys", j({ name: "edit" }))).json();
    const set = await (await app.request(`/api/keys/${k.id}`, j({ systemPrompt: "Answer in French." }, "PATCH"))).json();
    expect(set.systemPrompt).toBe("Answer in French.");
    const gone = await (await app.request(`/api/keys/${k.id}`, j({ systemPrompt: "   " }, "PATCH"))).json();
    expect(gone.systemPrompt).toBeNull();
    const listed = (await (await app.request("/api/keys")).json()) as { id: number; systemPrompt: string | null }[];
    expect(listed.find((x) => x.id === k.id)?.systemPrompt).toBeNull();
  });
});
