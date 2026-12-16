import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "22".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let gwKey = "";
let anthropicReq: { headers: Record<string, string>; body: any } | null = null;
let anthropicStatus = 200;
let ollamaAuth: string | undefined = "unset";
let base = "";
let syncModels = ["m-a", "m-b", "broken"];
let brokenFixed = false;

const j = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const chat = (model: string, extra: object = {}) =>
  app.request("/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${gwKey}` },
    body: JSON.stringify({ model, messages: [{ role: "system", content: "sys" }, { role: "user", content: "hi" }], ...extra }),
  });

beforeAll(async () => {
  const mock = new Hono();
  mock.post("/an/v1/messages", async (c) => {
    const body = await c.req.json();
    anthropicReq = { headers: Object.fromEntries(c.req.raw.headers), body };
    if (anthropicStatus !== 200) return c.json({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, anthropicStatus as 400, { "retry-after": "5" });
    if (body.stream) {
      const ev = (e: string, d: object) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`;
      return new Response(
        ev("message_start", { type: "message_start", message: { id: "m1", usage: { input_tokens: 4 } } }) +
          ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) +
          ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "yo" } }) +
          ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } }),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    return c.json({ id: "m1", model: body.model, content: [{ type: "text", text: "from claude" }], stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 6 } });
  });
  mock.get("/an/v1/models", (c) => c.json({ data: [{ id: "claude-x" }] }));
  mock.get("/ke/v1/models", (c) => (c.req.header("authorization") === "Bearer good-key" ? c.json({ data: [{ id: "zeta" }, { id: "alpha" }] }) : c.json({ error: { message: "bad key" } }, 401)));
  mock.get("/or/v1/models", (c) => c.json({ data: [{ id: "big-model", pricing: { prompt: "0.000002", completion: "0.000006" } }, { id: "small-model:free", pricing: { prompt: "0", completion: "0" } }, { id: "tiny", pricing: { prompt: "0", completion: "0" } }] }));
  mock.post("/or/v1/chat/completions", (c) => c.json({ id: "or", choices: [{ message: { content: "from or" } }] }));
  mock.get("/sync/v1/models", (c) => c.json({ data: syncModels.map((id) => ({ id })) }));
  mock.post("/sync/v1/chat/completions", async (c) => {
    const b = await c.req.json();
    if (b.model === "broken" && !brokenFixed) return c.json({ error: { message: "model is broken" } }, 400);
    return c.json({ id: "s", choices: [{ message: { content: `pong from ${b.model}` } }], usage: { prompt_tokens: 3, completion_tokens: 2 } });
  });
  mock.get("/cfnolist/compat/models", (c) => c.json({ error: "nope" }, 404));
  mock.get("/cfauth/compat/models", (c) => c.json({ error: "nope" }, 401));
  mock.post("/cfnolist/compat/chat/completions", async (c) => {
    const b = await c.req.json();
    return c.json({ choices: [{ message: { content: `auth=${c.req.header("authorization")} cf=${c.req.header("cf-aig-authorization")} model=${b.model}` } }] });
  });
  mock.get("/kl/v1/models", (c) => c.json({ data: [{ id: "a/free-one", isFree: true }, { id: "b/alias:free", isFree: false }, { id: "c/paid" }] }));
  mock.post("/kl/v1/chat/completions", (c) =>
    c.req.header("authorization") ? c.json({ error: "INVALID_TOKEN" }, 401) : c.json({ choices: [{ message: { content: "anon ok" } }] }),
  );
  mock.get("/judge/v1/models", (c) => c.json({ data: ["big-coder-70b", "tiny-8b-instruct", "deepseek-r1", "pixtral-vision-12b", "general-chat-32b"].map((id) => ({ id })) }));
  // A pretend strong model: reads the numbered list in the prompt and answers with JSON, plus one made-up index.
  mock.post("/judge/v1/chat/completions", async (c) => {
    const b = await c.req.json();
    const prompt: string = b.messages[0].content;
    const idx = (re: RegExp) => prompt.split("\n").filter((l) => /^\d+\|/.test(l) && re.test(l.split("|")[1])).map((l) => Number(l.split("|")[0]));
    const out = { categories: { coding: [...idx(/coder/), 9999], reasoning: idx(/-r1/), fast: idx(/tiny/), vision: idx(/vision/) } };
    return c.json({ choices: [{ message: { content: "```json\n" + JSON.stringify(out) + "\n```" } }] });
  });
  mock.get("/cfw/ai/v1/models", (c) => c.json({ errors: [{ message: "GET not supported" }] }, 405));
  mock.get("/zen/v1/models", (c) => c.json({ data: [{ id: "free-one", cost: { text: { input: { price: 0 }, output: { price: 0 } } } }, { id: "paid-one", cost: { text: { input: { price: 2 }, output: { price: 10 } } } }] }));
  mock.get("/dead/v1/models", (c) => c.text("boom", 500));
  mock.post("/oa/v1/chat/completions", (c) => c.json({ id: "oa", choices: [{ message: { content: "from openai-compat" } }] }));
  mock.post("/ol/v1/chat/completions", (c) => {
    ollamaAuth = c.req.header("authorization");
    return c.json({ id: "ol", choices: [{ message: { content: "from ollama" } }] });
  });
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;

  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));

  const mk = async (provider: object, apiKey?: string) => {
    const p = await (await app.request("/api/providers", j(provider))).json();
    const r = await app.request("/api/accounts", j({ providerId: p.id, label: "a", ...(apiKey ? { apiKey } : {}) }));
    return { p, r };
  };
  const an = await mk({ preset: "anthropic", name: "Claude", baseUrl: `${base}/an/v1` }, "sk-ant-secret");
  const oa = await mk({ name: "OA", baseUrl: `${base}/oa/v1` }, "sk-oa");
  await mk({ name: "Ollama", type: "ollama", baseUrl: `${base}/ol/v1` });
  await app.request("/api/routes", j({ alias: "mixed", strategy: "priority", targets: [{ providerId: an.p.id, upstreamModel: "claude-x" }, { providerId: oa.p.id, upstreamModel: "gpt" }] }));
  gwKey = (await (await app.request("/api/keys", j({ name: "t" }))).json()).key;
});

afterAll(() => upstream.close());

describe("presets", () => {
  it("lists presets and creates a provider from one", async () => {
    const presets = await (await app.request("/api/provider-presets")).json();
    expect(presets.map((p: { id: string }) => p.id)).toEqual(expect.arrayContaining(["groq", "openrouter", "cerebras", "gemini", "anthropic", "llm7", "mistral"]));
    const p = await (await app.request("/api/providers", j({ preset: "groq" }))).json();
    expect(p).toMatchObject({ name: "Groq", baseUrl: "https://api.groq.com/openai/v1", type: "openai-compat" });
  });
  it("validates presets and required fields", async () => {
    expect((await app.request("/api/providers", j({ preset: "nope" }))).status).toBe(400);
    expect((await app.request("/api/providers", j({}))).status).toBe(400);
  });
  it("requires a key for keyed providers but not for Ollama", async () => {
    const list = await (await app.request("/api/providers")).json();
    const groq = list.find((p: { name: string }) => p.name === "Groq");
    expect((await app.request("/api/accounts", j({ providerId: groq.id, label: "x" }))).status).toBe(400);
  });
});

describe("anthropic adapter end-to-end", () => {
  it("translates a non-stream request and response, sending x-api-key", async () => {
    const r = await chat("Claude/claude-x");
    const out = await r.json();
    expect(out.choices[0].message.content).toBe("from claude");
    expect(out.usage).toEqual({ prompt_tokens: 5, completion_tokens: 6, total_tokens: 11 });
    expect(anthropicReq!.headers["x-api-key"]).toBe("sk-ant-secret");
    expect(anthropicReq!.headers["anthropic-version"]).toBe("2023-06-01");
    expect(anthropicReq!.headers.authorization).toBeUndefined();
    expect(anthropicReq!.body).toMatchObject({ model: "claude-x", system: "sys", max_tokens: 4096 });
  });

  it("streams as OpenAI SSE and logs token usage", async () => {
    const r = await chat("Claude/claude-x", { stream: true });
    const text = await r.text();
    expect(text).toContain('"content":"yo"');
    expect(text.trim().endsWith("data: [DONE]")).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    const logs = await (await app.request("/api/logs")).json();
    expect(logs[0]).toMatchObject({ status: 200, tokensIn: 4, tokensOut: 9 });
  });

  it("lists models via the adapter", async () => {
    const m = await (await app.request("/v1/models?all=1", { headers: { authorization: `Bearer ${gwKey}` } })).json();
    expect(m.data.map((x: { id: string }) => x.id)).toContain("Claude/claude-x");
  });

  it("maps Anthropic errors to OpenAI shape and falls back across adapter types", async () => {
    anthropicStatus = 529;
    const r = await chat("mixed");
    expect(r.status).toBe(200);
    expect((await r.json()).choices[0].message.content).toBe("from openai-compat");
    expect(r.headers.get("x-ai-routes-fallbacks")).toBe("1");

    const direct = await chat("Claude/claude-x"); // account now cooling down -> clear OpenAI-style error
    expect(direct.status).toBe(429);
    expect((await direct.json()).error.message).toContain("cooling down");
  });
});

describe("ollama (keyless)", () => {
  it("works without an API key and sends no auth header", async () => {
    const r = await chat("Ollama/llama3");
    expect(r.status).toBe(200);
    expect((await r.json()).choices[0].message.content).toBe("from ollama");
    expect(ollamaAuth).toBeUndefined();
  });
});

describe("preset catalog", () => {
  it("is internally consistent: unique ids/names, https everywhere, keyless ones are hosted", async () => {
    const { PRESETS } = await import("../src/providers/presets.js");
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
    expect(new Set(PRESETS.map((p) => p.name.toLowerCase())).size).toBe(PRESETS.length);
    for (const p of PRESETS) {
      if (p.category === "local") {
        expect(new URL(p.baseUrl).hostname).toBe("localhost"); // runs on your own machine, no key
        expect(p.requiresKey).toBe(false);
        continue;
      }
      expect(new URL(p.baseUrl).protocol).toBe("https:");
      expect(["localhost", "127.0.0.1"]).not.toContain(new URL(p.baseUrl).hostname);
      expect(p.requiresKey).toBe(p.category !== "keyless");
    }
    expect(PRESETS.filter((p) => !p.requiresKey).length).toBeGreaterThanOrEqual(3);
    expect(PRESETS.length).toBeGreaterThanOrEqual(30);
  });

  it("a keyless online preset needs no key (LLM7 sends its documented dummy token, others send none)", async () => {
    const r = await app.request("/api/providers", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ preset: "llm7", baseUrl: `${base}/ol/v1` }) });
    expect(r.status).toBe(201);
    const list = await (await app.request("/api/providers")).json();
    const p = list.find((x: { name: string }) => x.name === "LLM7");
    expect(p).toMatchObject({ type: "keyless-token", requiresKey: false });
    const acc = await app.request("/api/accounts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ providerId: p.id, label: "anon", planKind: "free" }) });
    expect(acc.status).toBe(201);
    ollamaAuth = "unset";
    const { getAdapter } = await import("../src/providers/registry.js");
    await getAdapter("keyless-token").chat({ baseUrl: `${base}/ol/v1`, apiKey: "", model: "m", body: { messages: [] } as never, signal: AbortSignal.timeout(5000) });
    expect(ollamaAuth).toBe("Bearer unused");
    ollamaAuth = "unset";
    await getAdapter("keyless").chat({ baseUrl: `${base}/ol/v1`, apiKey: "", model: "m", body: { messages: [] } as never, signal: AbortSignal.timeout(5000) });
    expect(ollamaAuth).toBeUndefined();
  });
});

describe("test before add, then list models", () => {
  let provId = 0;
  const post = (path: string, body: unknown) => app.request(path, j(body));
  it("tests draft credentials without saving anything", async () => {
    provId = (await (await post("/api/providers", { name: "Keyed", baseUrl: `${base}/ke/v1` })).json()).id;
    const before = (await (await app.request("/api/accounts")).json()).length;

    const bad = await (await post("/api/accounts/test", { providerId: provId, apiKey: "wrong" })).json();
    expect(bad).toMatchObject({ ok: false, message: "Key rejected (HTTP 401): bad key" });

    const missing = await (await post("/api/accounts/test", { providerId: provId, apiKey: "" })).json();
    expect(missing).toMatchObject({ ok: false });
    expect(missing.message).toContain("needs an API key");

    const good = await (await post("/api/accounts/test", { providerId: provId, apiKey: "good-key" })).json();
    expect(good).toMatchObject({ ok: true, models: ["alpha", "zeta"] }); // sorted

    expect((await (await app.request("/api/accounts")).json()).length).toBe(before); // nothing stored
    expect((await post("/api/accounts/test", { providerId: 99999, apiKey: "x" })).status).toBe(404);
  });

  it("reports an unreachable or erroring provider clearly", async () => {
    const dead = (await (await post("/api/providers", { name: "Dead", baseUrl: `${base}/dead/v1` })).json()).id;
    const r = await (await post("/api/accounts/test", { providerId: dead, apiKey: "k" })).json();
    expect(r.ok).toBe(false);
    expect(r.message).toContain("HTTP 500");
    const down = (await (await post("/api/providers", { name: "Down", baseUrl: "http://127.0.0.1:1/v1" })).json()).id;
    expect((await (await post("/api/accounts/test", { providerId: down, apiKey: "k" })).json()).message).toContain("Unreachable");
  });

  it("lists the models available to a saved account, and its details", async () => {
    const acc = await (await post("/api/accounts", { providerId: provId, label: "mine", apiKey: "good-key" })).json();
    const m = await (await app.request(`/api/accounts/${acc.id}/models`)).json();
    expect(m).toMatchObject({ ok: true, provider: "Keyed", models: ["alpha", "zeta"] });
    const d = await (await app.request(`/api/accounts/${acc.id}`)).json();
    expect(d).toMatchObject({ label: "mine", providerName: "Keyed", requiresKey: true });
    expect(JSON.stringify(d)).not.toContain("good-key");
    expect(JSON.stringify(d)).not.toContain("encryptedCredential");
    expect((await app.request("/api/accounts/99999/models")).status).toBe(404);
  });
});

describe("model access (free / paid / any)", () => {
  const post = (path: string, body: unknown) => app.request(path, j(body));
  let provId = 0;
  const mkAcc = async (label: string, extra: object) => (await (await post("/api/accounts", { providerId: provId, label, apiKey: "k", ...extra })).json()) as { id: number };
  const setAccess = (id: number, modelAccess: string) => app.request(`/api/accounts/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ modelAccess }) });

  it("detects free models from pricing and the :free suffix", async () => {
    provId = (await (await post("/api/providers", { name: "Priced", baseUrl: `${base}/or/v1` })).json()).id;
    const t = await (await post("/api/accounts/test", { providerId: provId, apiKey: "k" })).json();
    expect(Object.fromEntries(t.details.map((d: { id: string; free: boolean }) => [d.id, d.free]))).toEqual({ "big-model": false, "small-model:free": true, tiny: true });
    // providers that publish no pricing say null
    const u = await (await post("/api/accounts/test", { providerId: provId === 0 ? 1 : (await (await post("/api/providers", { name: "NoPrice", baseUrl: `${base}/ke/v1` })).json()).id, apiKey: "good-key" })).json();
    expect(u.details.every((d: { free: boolean | null }) => d.free === null)).toBe(true);
  });

  it("enforces free-only and paid-only when routing", async () => {
    const acc = await mkAcc("paidplan", { planKind: "paid", modelAccess: "free" });
    const { clearModelInfoCache } = await import("../src/gateway/model-access.js");
    clearModelInfoCache();
    expect((await chat("Priced/small-model:free")).status).toBe(200);
    const blocked = await chat("Priced/big-model");
    expect(blocked.status).toBe(403);
    expect((await blocked.json()).error.message).toContain("limited to free");

    await setAccess(acc.id, "paid");
    expect((await chat("Priced/big-model")).status).toBe(200);
    expect((await chat("Priced/tiny")).status).toBe(403);

    await setAccess(acc.id, "any");
    expect((await chat("Priced/tiny")).status).toBe(200);
    expect((await chat("Priced/big-model")).status).toBe(200);
  });

  it("filters /v1/models by the account's setting", async () => {
    const list = async () => ((await (await app.request("/v1/models?all=1", { headers: { authorization: `Bearer ${gwKey}` } })).json()).data as { id: string }[]).map((m) => m.id).filter((id) => id.startsWith("Priced/"));
    const accs = await (await app.request("/api/accounts")).json();
    const acc = accs.find((a: { label: string }) => a.label === "paidplan");
    await setAccess(acc.id, "free");
    expect(await list()).toEqual(["Priced/small-model:free", "Priced/tiny"]);
    await setAccess(acc.id, "paid");
    expect(await list()).toEqual(["Priced/big-model"]);
  });

  it("falls back to the plan when the provider publishes no pricing", async () => {
    const free = await (await post("/api/providers", { name: "Plain", baseUrl: `${base}/ke/v1` })).json();
    const a = await (await post("/api/accounts", { providerId: free.id, label: "plainfree", apiKey: "good-key", planKind: "free", modelAccess: "free" })).json();
    const m = (await (await app.request(`/api/accounts/${a.id}/models`)).json()).details as { free: boolean | null }[];
    expect(m.every((d) => d.free === null)).toBe(true);
    const { modelAllowed } = await import("../src/gateway/model-access.js");
    const prov = { type: "openai-compat", baseUrl: `${base}/ke/v1` };
    const row = { id: a.id, modelAccess: "free", planKind: "free", encryptedCredential: (await (await import("../src/lib/crypto.js")).encrypt("good-key")) };
    expect(await modelAllowed(row, prov, "alpha")).toBe(true);
    expect(await modelAllowed({ ...row, planKind: "paid" }, prov, "alpha")).toBe(false);
    expect(await modelAllowed({ ...row, modelAccess: "paid", planKind: "paid", id: 9999 }, prov, "alpha")).toBe(true);
  });
});

describe("model sync, switches and per-model tests", () => {
  const post = (path: string, body: unknown) => app.request(path, j(body));
  const patch = (path: string, body: unknown) => app.request(path, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const models = async (id: number, q = "") => (await app.request(`/api/accounts/${id}/models${q}`)).json();
  let accId = 0;

  it("fills the model list when the account is created (nothing flagged new)", async () => {
    const prov = await (await post("/api/providers", { name: "Syncer", baseUrl: `${base}/sync/v1` })).json();
    accId = (await (await post("/api/accounts", { providerId: prov.id, label: "sync", apiKey: "k" })).json()).id;
    const m = await models(accId);
    expect(m.details.map((d: { id: string }) => d.id)).toEqual(["broken", "m-a", "m-b"]);
    expect(m.details.every((d: { enabled: boolean; isNew: boolean }) => d.enabled && !d.isNew)).toBe(true);
    expect(m.syncedAt).toBeTruthy();
  });

  it("sync adds new models (flagged), flags dropped ones unavailable, and keeps switches", async () => {
    await patch(`/api/accounts/${accId}/models`, { models: ["m-b"], enabled: false });
    syncModels = ["m-a", "m-b", "m-new"]; // "broken" disappears, "m-new" appears
    const r = await (await app.request(`/api/accounts/${accId}/sync`, { method: "POST" })).json();
    expect(r).toMatchObject({ ok: true, added: 1, removed: 1, total: 3 });
    const m = await models(accId);
    const by = Object.fromEntries(m.details.map((d: { id: string }) => [d.id, d]));
    expect(Object.keys(by)).toEqual(["m-a", "m-b", "m-new"]);
    expect(by["m-new"]).toMatchObject({ enabled: true, isNew: true });
    expect(by["m-b"].enabled).toBe(false); // the user's switch survived the sync
    syncModels = ["m-a", "m-b", "broken"]; // comes back: keeps working, not re-flagged
    await app.request(`/api/accounts/${accId}/sync`, { method: "POST" });
    expect((await models(accId)).details.map((d: { id: string }) => d.id)).toContain("broken");
  });

  it("gateway skips switched-off models and /v1/models hides them", async () => {
    expect((await chat("Syncer/m-a")).status).toBe(200);
    const off = await chat("Syncer/m-b");
    expect(off.status).toBe(403);
    expect((await off.json()).error.message).toContain("switched off");
    const list = ((await (await app.request("/v1/models?all=1", { headers: { authorization: `Bearer ${gwKey}` } })).json()).data as { id: string }[]).map((x) => x.id);
    expect(list).toContain("Syncer/m-a");
    expect(list).not.toContain("Syncer/m-b");
    await patch(`/api/accounts/${accId}/models`, { models: ["m-b"], enabled: true });
    expect((await chat("Syncer/m-b")).status).toBe(200);
  });

  it("tests a single model directly and reports failures with the provider's message", async () => {
    const ok = await (await post(`/api/accounts/${accId}/test-model`, { model: "m-a", prompt: "hi" })).json();
    expect(ok).toMatchObject({ ok: true, reply: "pong from m-a", tokensIn: 3, tokensOut: 2 });
    const bad = await (await post(`/api/accounts/${accId}/test-model`, { model: "broken" })).json();
    expect(bad).toMatchObject({ ok: false, status: 400, message: "model is broken" });
    expect((await post("/api/accounts/99999/test-model", { model: "x" })).status).toBe(404);
  });

  it("background sync updates auto-sync accounts and skips the ones switched off", async () => {
    const { syncAllAutoAccounts } = await import("../src/gateway/model-sync.js");
    syncModels = ["m-a", "m-b", "broken", "m-late"];
    await patch(`/api/accounts/${accId}`, { autoSync: false });
    await syncAllAutoAccounts();
    expect((await models(accId)).models).not.toContain("m-late");
    await patch(`/api/accounts/${accId}`, { autoSync: true });
    await syncAllAutoAccounts();
    expect((await models(accId)).models).toContain("m-late");
  });

  it("checks the models, switches off the failing ones, and switches them back on once they pass", async () => {
    const r = await (await post(`/api/accounts/${accId}/check`, { apply: true })).json();
    expect(r).toMatchObject({ ok: 3, failed: 1, disabled: 1 }); // m-a, m-b, m-late pass; "broken" fails
    const m = await models(accId);
    const broken = m.details.find((d: { id: string }) => d.id === "broken");
    expect(broken).toMatchObject({ enabled: false, autoDisabled: true, testStatus: "fail" });
    expect(broken.testError).toContain("model is broken");
    expect(m.details.find((d: { id: string }) => d.id === "m-a")).toMatchObject({ enabled: true, testStatus: "ok" });
    expect((await chat("Syncer/broken")).status).toBe(403); // gateway skips it now
    brokenFixed = true;
    const again = await (await post(`/api/accounts/${accId}/check`, { apply: true })).json();
    expect(again).toMatchObject({ failed: 0, enabled: 1 });
    expect((await models(accId)).details.find((d: { id: string }) => d.id === "broken")).toMatchObject({ enabled: true, autoDisabled: false });
  });

  it("check-all runs in the background and reports progress", async () => {
    brokenFixed = false;
    const start = await (await post("/api/check-all", { apply: true })).json();
    expect(start.started).toBe(true);
    let st = start;
    for (let i = 0; i < 100 && st.running; i++) {
      await new Promise((r) => setTimeout(r, 100));
      st = await (await app.request("/api/check-status")).json();
    }
    expect(st.running).toBe(false);
    expect(st.summary.failed).toBeGreaterThanOrEqual(1);
    expect((await models(accId)).details.find((d: { id: string }) => d.id === "broken")).toMatchObject({ enabled: false, testStatus: "fail" });
  });

  it("sync + check with a scope tests only that kind, enables the models that pass and switches off those that fail", async () => {
    const run = async (body: object) => {
      let st = await (await post("/api/check-all", { apply: true, ...body })).json();
      for (let i = 0; i < 100 && st.running; i++) {
        await new Promise((r) => setTimeout(r, 100));
        st = await (await app.request("/api/check-status")).json();
      }
      return st;
    };
    const state = async (id: string) => (await models(accId)).details.find((d: { id: string }) => d.id === id);
    await patch(`/api/accounts/${accId}`, { planKind: "paid" });
    await patch(`/api/accounts/${accId}/models`, { models: ["m-b"], enabled: false });
    brokenFixed = false;
    syncModels = ["m-a", "m-b", "broken", "m-late", "m-fresh"];

    const free = await run({ scope: "free", sync: true });
    expect(free.summary.added).toBeGreaterThanOrEqual(1); // the refresh found m-fresh
    expect((await state("m-b")).enabled).toBe(false); // a paid model is left alone by a free-only run

    const paid = await run({ scope: "paid" });
    expect(paid.scope).toBe("paid");
    expect(paid.summary.enabled).toBeGreaterThanOrEqual(1);
    expect(await state("m-b")).toMatchObject({ enabled: true, testStatus: "ok" }); // was off, now tested and on
    expect(await state("broken")).toMatchObject({ enabled: false, testStatus: "fail" });
    await patch(`/api/accounts/${accId}`, { planKind: "free" });
  });

  it("a check can be stopped and then leaves the untested models alone", async () => {
    await patch(`/api/accounts/${accId}/models`, { models: ["m-a"], enabled: false });
    const started = await (await post("/api/check-all", { apply: true, scope: "all" })).json();
    expect(started.started).toBe(true);
    expect((await (await post("/api/check-stop", {})).json()).stopping).toBe(true);
    let st = started;
    for (let i = 0; i < 100 && st.running; i++) {
      await new Promise((r) => setTimeout(r, 100));
      st = await (await app.request("/api/check-status")).json();
    }
    expect(st.running).toBe(false);
    expect(st.summary.stopped).toBe(true);
    expect((await (await post("/api/check-stop", {})).json()).stopping).toBe(false); // nothing running
  });

  it("Cloudflare AI Gateway: builds the URL from the IDs, validates them, falls back to common models, sends both auth headers", async () => {
    const bad = await post("/api/providers", { preset: "cloudflare-aig", params: { account_id: "../x", gateway_id: "gw" } });
    expect(bad.status).toBe(400);
    expect((await post("/api/providers", { preset: "cloudflare-aig" })).status).toBe(400);
    const ok = await (await post("/api/providers", { preset: "cloudflare-aig", name: "CF Real", params: { account_id: "abc123", gateway_id: "my-gw" } })).json();
    expect(ok).toMatchObject({ type: "cloudflare-aig", baseUrl: "https://gateway.ai.cloudflare.com/v1/abc123/my-gw/compat" });

    const nolist = await (await post("/api/providers", { name: "CF Mock", type: "cloudflare-aig", baseUrl: `${base}/cfnolist/compat` })).json();
    const t = await (await post("/api/accounts/test", { providerId: nolist.id, apiKey: "tok" })).json();
    expect(t.ok).toBe(true);
    expect(t.models).toContain("openai/gpt-4o-mini");
    expect(t.message).toContain("no model list");
    const acc = await (await post("/api/accounts", { providerId: nolist.id, label: "cf", apiKey: "tok" })).json();
    const one = await (await post(`/api/accounts/${acc.id}/test-model`, { model: "openai/gpt-4o-mini" })).json();
    expect(one.reply).toBe("auth=Bearer tok cf=Bearer tok model=openai/gpt-4o-mini");

    const rejected = await (await post("/api/providers", { name: "CF Auth", type: "cloudflare-aig", baseUrl: `${base}/cfauth/compat` })).json();
    const r = await (await post("/api/accounts/test", { providerId: rejected.id, apiKey: "bad" })).json();
    expect(r.ok).toBe(false);
    expect(r.message).toContain("rejected");
  });

  it("anonymous providers send no Authorization header, and isFree beats a :free suffix", async () => {
    const prov = await (await post("/api/providers", { name: "Anon", type: "keyless", baseUrl: `${base}/kl/v1` })).json();
    const t = await (await post("/api/accounts/test", { providerId: prov.id, apiKey: "" })).json();
    expect(t.ok).toBe(true);
    const free = Object.fromEntries(t.details.map((d: { id: string; free: boolean | null }) => [d.id, d.free]));
    expect(free).toEqual({ "a/free-one": true, "b/alias:free": false, "c/paid": null });
    const acc = await (await post("/api/accounts", { providerId: prov.id, label: "anon", apiKey: "", modelAccess: "free" })).json();
    const r = await (await post(`/api/accounts/${acc.id}/test-model`, { model: "a/free-one" })).json();
    expect(r).toMatchObject({ ok: true, reply: "anon ok" }); // a dummy "Bearer unused" would have been rejected
  });

  it("auto-builds routes from the enabled models: AI judge, heuristic mode, fallback, and apply", async () => {
    const prov = await (await post("/api/providers", { name: "Judge", baseUrl: `${base}/judge/v1` })).json();
    const judgeAcc = await (await post("/api/accounts", { providerId: prov.id, label: "judge", apiKey: "k", planKind: "paid" })).json();
    // Routes are only built from tested models: with nothing tested yet the planner says so instead of guessing
    const before = await (await app.request("/api/routes-auto/categories")).json();
    expect(before.untested).toBeGreaterThan(5);
    const untestedRun = await (await post("/api/routes-auto/suggest", { mode: "heuristic", categories: ["coding", "reasoning", "fast"] })).json();
    const picked = untestedRun.categories.flatMap((x: { targets: { model: string }[] }) => x.targets.map((t) => t.model));
    expect(picked).not.toContain("big-coder-70b"); // never tested, so not used
    expect(picked).not.toContain("deepseek-r1");
    await post(`/api/accounts/${judgeAcc.id}/check`, { apply: true });
    const accs = await (await app.request("/api/accounts")).json();
    for (const a of accs) if (a.id !== judgeAcc.id && a.enabled) await post(`/api/accounts/${a.id}/check`, { apply: true });
    const cats = await (await app.request("/api/routes-auto/categories")).json();
    expect(cats.categories.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining(["coding", "reasoning", "chat", "fast", "vision"]));
    expect(cats.poolSize).toBeGreaterThan(5);

    const ai = await (await post("/api/routes-auto/suggest", { mode: "ai", categories: ["coding", "reasoning", "fast", "vision"], judge: { providerId: prov.id, model: "big-coder-70b" } })).json();
    expect(ai.mode).toBe("ai");
    expect(ai.judge).toMatchObject({ model: "big-coder-70b", providerName: "Judge" });
    const get = (r: { categories: { id: string; targets: { model: string }[] }[] }, id: string) => r.categories.find((x) => x.id === id)!.targets.map((t) => t.model);
    expect(get(ai, "coding")).toEqual(["big-coder-70b"]); // the invented index 9999 was dropped
    expect(get(ai, "reasoning")).toEqual(["deepseek-r1"]);
    expect(get(ai, "fast")).toEqual(["tiny-8b-instruct"]);
    expect(get(ai, "vision")).toEqual(["pixtral-vision-12b"]);

    const heur = await (await post("/api/routes-auto/suggest", { mode: "heuristic", categories: ["coding", "reasoning", "fast"] })).json();
    expect(heur.mode).toBe("heuristic");
    expect(get(heur, "coding")[0]).toBe("big-coder-70b");
    expect(get(heur, "reasoning")[0]).toBe("deepseek-r1");
    expect(get(heur, "fast")[0]).toMatch(/8b|tiny|mini|flash|small/);

    const custom = await (await post("/api/routes-auto/suggest", { mode: "ai", categories: [], custom: [{ alias: "summarize", description: "Summarising long text" }], judge: { providerId: prov.id, model: "big-coder-70b" } })).json();
    expect(custom.categories[0]).toMatchObject({ alias: "summarize" });

    const broken = await (await post("/api/routes-auto/suggest", { mode: "ai", categories: ["coding"], judge: { providerId: (await (await app.request("/api/providers")).json()).find((p: { name: string }) => p.name === "Syncer").id, model: "m-a" } })).json();
    expect(broken.mode).toBe("heuristic");
    expect(broken.note).toContain("AI judge failed");
    expect((await post("/api/routes-auto/suggest", { categories: [] })).status).toBe(400);

    const routes1 = [{ alias: "coding", strategy: "priority", targets: ai.categories.find((x: { id: string }) => x.id === "coding").targets.map((t: { providerId: number; model: string }) => ({ providerId: t.providerId, upstreamModel: t.model })) }];
    expect(await (await post("/api/routes-auto/apply", { routes: routes1 })).json()).toMatchObject({ created: ["coding"], skipped: [] });
    expect(await (await post("/api/routes-auto/apply", { routes: routes1 })).json()).toMatchObject({ created: [], skipped: ["coding"] });
    expect(await (await post("/api/routes-auto/apply", { routes: routes1, replace: true })).json()).toMatchObject({ replaced: ["coding"] });
    const saved = (await (await app.request("/api/routes")).json()).find((r: { alias: string }) => r.alias === "coding");
    expect(saved.targets.map((t: { upstreamModel: string }) => t.upstreamModel)).toEqual(["big-coder-70b"]);
  });

  it("Workers AI falls back to common models on 405; per-model prices flag free models; new presets exist", async () => {
    const ok = await (await post("/api/providers", { preset: "cloudflare-workers", params: { account_id: "acc123" } })).json();
    expect(ok.baseUrl).toBe("https://api.cloudflare.com/client/v4/accounts/acc123/ai/v1");
    const cfw = await (await post("/api/providers", { name: "CFW Mock", type: "cloudflare-workers", baseUrl: `${base}/cfw/ai/v1` })).json();
    const t = await (await post("/api/accounts/test", { providerId: cfw.id, apiKey: "tok" })).json();
    expect(t.models).toContain("@cf/meta/llama-3.3-70b-instruct-fp8-fast");
    expect(t.message).toContain("no model list");
    const zen = await (await post("/api/providers", { name: "ZenMock", baseUrl: `${base}/zen/v1` })).json();
    const z = await (await post("/api/accounts/test", { providerId: zen.id, apiKey: "k" })).json();
    expect(Object.fromEntries(z.details.map((d: { id: string; free: boolean }) => [d.id, d.free]))).toEqual({ "free-one": true, "paid-one": false });
    const presets = await (await app.request("/api/provider-presets")).json();
    expect(presets.map((p: { id: string }) => p.id)).toEqual(expect.arrayContaining(["zhipu", "opencode", "cloudflare-workers"]));
  });

  it("preset catalog sanity: unique ids and names, https URLs, placeholders all have params", async () => {
    const presets = await (await app.request("/api/provider-presets")).json();
    const ids = presets.map((p: { id: string }) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(presets.map((p: { name: string }) => p.name)).size).toBe(ids.length);
    for (const p of presets) {
      expect(p.baseUrl.startsWith(p.category === "local" ? "http://localhost" : "https://")).toBe(true);
      const holes = [...p.baseUrl.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      expect(holes.sort()).toEqual((p.params ?? []).map((x: { key: string }) => x.key).sort());
    }
  });

  it("every preset has a description, an https website, and a key page when it needs a key", async () => {
    const presets = await (await app.request("/api/provider-presets")).json();
    for (const p of presets) {
      expect(p.description?.length, p.id).toBeGreaterThan(30);
      expect(p.website, p.id).toMatch(/^https:\/\//);
      if (p.requiresKey) expect(p.keyUrl, p.id).toMatch(/^https:\/\//);
    }
  });

  it("auto-build can split each use case into high / medium / low tiers", async () => {
    const r = await (await post("/api/routes-auto/suggest", { mode: "heuristic", categories: ["best"], per: 2, tiers: ["high", "medium", "low"] })).json();
    const ids = r.categories.map((x: { alias: string }) => x.alias);
    expect(ids).toEqual(["best:high", "best:medium", "best:low"]);
    const first = (alias: string) => r.categories.find((x: { alias: string }) => x.alias === alias).targets[0].model as string;
    const { strength } = await import("../src/gateway/route-planner.js");
    expect(strength(first("best:high"))).toBeGreaterThanOrEqual(strength(first("best:medium")));
    expect(strength(first("best:medium"))).toBeGreaterThanOrEqual(strength(first("best:low")));
    const all = await (await post("/api/routes-auto/suggest", { mode: "heuristic", categories: ["best"], tiers: ["all", "high"] })).json();
    expect(all.categories.map((x: { alias: string }) => x.alias)).toEqual(["best", "best:high"]);
    const { sliceTier } = await import("../src/gateway/route-planner.js");
    expect(sliceTier([1, 2, 3, 4, 5, 6], "high", 5)).toEqual([1, 2]);
    expect(sliceTier([1, 2, 3, 4, 5, 6], "low", 5)).toEqual([5, 6]);
    expect(sliceTier([1], "low", 5)).toEqual([]);
  });

  it("presets carry catalog metadata: popular, added date and capabilities", async () => {
    const presets = await (await app.request("/api/provider-presets")).json();
    for (const p of presets) {
      expect(p.added, p.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(p.caps, p.id).toContain("text");
    }
    const by = (id: string) => presets.find((p: { id: string }) => p.id === id);
    expect(by("openai").popular).toBe(true);
    expect(by("openai").caps).toEqual(expect.arrayContaining(["reasoning", "vision", "image", "video"]));
    expect(by("pollinations").caps).toContain("image");
    expect(presets.filter((p: { popular: boolean }) => p.popular).length).toBeGreaterThan(10);
    expect(presets.some((p: { requiresKey: boolean }) => !p.requiresKey)).toBe(true);
  });

  it("lists every enabled, non-failing model across providers", async () => {
    const list = await (await app.request("/api/models/working")).json();
    expect(list.length).toBeGreaterThan(5);
    for (const m of list) {
      expect(m.name).toBe(`${m.providerName}/${m.model}`);
      expect(["ok", "untested"]).toContain(m.status);
      expect(m.accounts).toBeGreaterThan(0);
    }
    const keys = list.map((m: { providerId: number; model: string }) => `${m.providerId}:${m.model}`);
    expect(new Set(keys).size).toBe(keys.length); // one row per provider + model
    // the candidate pool (used by Auto-build) is a subset of it, minus non-chat models
    const pool = await (await app.request("/api/routes-auto/categories")).json();
    expect(list.length).toBeGreaterThanOrEqual(pool.poolSize);
  });
});

describe("what counts as free", () => {
  it("isn't fooled by a zero per-token price on a model billed another way", async () => {
    const { fetchModelInfos } = await import("../src/providers/types.js");
    const real = globalThis.fetch;
    const zero = { prompt: "0", completion: "0" };
    globalThis.fetch = (async () => new Response(JSON.stringify({ data: [{ id: "speech", pricing: { ...zero, input_character: "110e-6" } }, { id: "video", pricing: { ...zero, per_second: { "720p": "0.17" } } }, { id: "gratis", pricing: { ...zero, image: "0" } }, { id: "says-paid", free: false, pricing: zero }] }))) as typeof fetch;
    try {
      const free = Object.fromEntries((await fetchModelInfos("http://x.test", {})).map((m) => [m.id, m.free]));
      expect(free).toEqual({ speech: false, video: false, gratis: true, "says-paid": false });
    } finally {
      globalThis.fetch = real;
    }
  });
});
