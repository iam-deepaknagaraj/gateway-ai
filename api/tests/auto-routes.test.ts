import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "44".repeat(32);

let app: typeof import("../src/app.js").app;
let tick: typeof import("../src/gateway/auto-routes.js").autoRoutesTick;
let upstream: ReturnType<typeof serve>;
let base = "";
let listed = ["qwen3-coder-32b", "deepseek-r1", "llama-70b"];
let failing = new Set<string>();
let limited = new Set<string>();

const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const settings = { enabled: true, mode: "heuristic", categories: ["coding", "chat"], per: 3, strategy: "priority", testNew: "free" };

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) => c.json({ data: listed.map((id) => ({ id, pricing: { prompt: "0", completion: "0" } })) }));
  mock.post("/v1/chat/completions", async (c) => {
    const { model, tools } = await c.req.json();
    if (tools && !failing.has(model)) return c.json({ id: "x", choices: [{ message: { content: '<tool_call>{"name":"read_file","arguments":{}}</tool_call>' }, finish_reason: "stop" }] });
    if (limited.has(model)) return c.json({ error: { message: "Rate limit exceeded" } }, 429);
    if (failing.has(model)) return c.json({ error: { message: "model gone" } }, 400);
    return c.json({ id: "x", choices: [{ message: { content: "pong" } }] });
  });
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  ({ autoRoutesTick: tick } = await import("../src/gateway/auto-routes.js"));
});
afterAll(() => upstream.close());

type Route = { id: number; alias: string; auto: boolean; targets: { upstreamModel: string }[] };
const routesNow = async () => (await (await app.request("/api/routes")).json()) as Route[];
const route = async (alias: string) => (await routesNow()).find((r) => r.alias === alias)!;
const models = async (alias: string) => (await route(alias)).targets.map((t) => t.upstreamModel);
/** A route of your own, for the tests of how requests are routed (there is no admin endpoint for making routes any more). */
const ensureCoding = async () => {
  if ((await routesNow()).some((r) => r.alias === "coding")) return;
  const [p] = (await (await app.request("/api/providers")).json()) as { id: number }[];
  await app.request("/api/routes", j({ alias: "coding", strategy: "priority", targets: [{ providerId: p.id, upstreamModel: "llama-70b" }] }));
};

describe("keeping the model list current", () => {
  let accId = 0;
  let providerId = 0;

  it("tests new models, then ranks the working ones into the auto route", async () => {
    const p = await (await app.request("/api/providers", j({ name: "Mock", baseUrl: `${base}/v1` }))).json();
    providerId = p.id;
    accId = (await (await app.request("/api/accounts", j({ providerId: p.id, label: "a", apiKey: "k" }))).json()).id;
    expect(await tick()).toBe(true);
    expect(await models("auto")).toHaveLength(3);
    expect((await route("auto")).auto).toBe(true);
    expect((await models("auto"))[0]).toBe("llama-70b"); // the strongest name leads
  });

  it("picks up a new model after a sync, and drops one that stops working", async () => {
    listed = [...listed, "devstral-70b"];
    await app.request(`/api/accounts/${accId}/sync`, { method: "POST" });
    await tick();
    expect(await models("auto")).toContain("devstral-70b"); // tested automatically, then used

    failing = new Set(["qwen3-coder-32b"]);
    await (await import("../src/gateway/model-check.js")).checkAccount(accId, { apply: true });
    await tick();
    expect(await models("auto")).not.toContain("qwen3-coder-32b");
  });

  it("leaves a rate-limited new model untested instead of switching it off", async () => {
    limited = new Set(["kimi-k2"]);
    listed = [...listed, "kimi-k2"];
    await app.request(`/api/accounts/${accId}/sync`, { method: "POST" });
    await tick();
    const d = (await (await app.request(`/api/accounts/${accId}/models`)).json()).details.find((m: { id: string }) => m.id === "kimi-k2");
    expect(d).toMatchObject({ enabled: true, testStatus: null });
  });

  it("never changes a route of that name that you made", async () => {
    const auto = await route("auto");
    await app.request(`/api/routes/${auto.id}`, j({ auto: false, targets: [{ providerId, upstreamModel: "llama-70b" }] }, "PATCH"));
    await tick();
    expect(await models("auto")).toEqual(["llama-70b"]);
    await app.request(`/api/routes/${auto.id}`, { method: "DELETE" });
  });
});

describe("a model that rejects the request", () => {
  it("is skipped by a route, but its error still reaches a direct call", async () => {
    failing = new Set(["llama-70b"]);
    const providerId = (await (await app.request("/api/providers")).json())[0].id;
    await app.request("/api/routes", j({ alias: "fallthrough", strategy: "priority", targets: [{ providerId, upstreamModel: "llama-70b" }, { providerId, upstreamModel: "deepseek-r1" }] }));
    const key = (await (await app.request("/api/keys", j({ name: "t" }))).json()).key;
    const call = (model: string) => app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }) });
    await app.request(`/api/accounts/1/models`, j({ models: ["llama-70b", "deepseek-r1"], enabled: true }, "PATCH"));
    const viaRoute = await call("fallthrough");
    expect(viaRoute.status).toBe(200);
    expect(viaRoute.headers.get("x-ai-routes-model")).toBe("deepseek-r1");
    const direct = await call("Mock/llama-70b");
    expect(direct.status).toBe(400);
    expect((await direct.json()).error.message).toBe("model gone");
  });
});

describe("a bad model list", () => {
  it("keeps the current models instead of marking them all gone", async () => {
    const before = (await (await app.request("/api/accounts/1/models")).json()).details.length;
    const real = listed;
    listed = [];
    const r = await app.request("/api/accounts/1/sync", { method: "POST" });
    listed = real;
    expect(await r.json()).toMatchObject({ ok: false, removed: 0 });
    const after = (await (await app.request("/api/accounts/1/models")).json()).details;
    expect(after).toHaveLength(before);
    expect(after.filter((m: { available?: boolean }) => m.available === false)).toHaveLength(0);
  });
});

describe("Claude apps", () => {
  it("lists routes under claude- names, or the key's own models, and accepts those names", async () => {
    failing = new Set();
    const make = async (body: object) => (await (await app.request("/api/keys", j(body))).json()).key as string;
    const list = async (key: string) => (await (await app.request("/v1/models", { headers: { authorization: `Bearer ${key}`, "anthropic-version": "2023-06-01" } })).json()).data as { id: string; display_name: string }[];
    const open = await list(await make({ name: "c1" }));
    expect(open.map((m) => m.id)).toContain("claude-fallthrough");
    const plain = async (path: string) => ((await (await app.request(path, { headers: { authorization: `Bearer ${await make({ name: "c3" })}` } })).json()).data as { id: string }[]).map((m) => m.id);
    const routesOnly = await plain("/v1/models");
    expect(routesOnly.every((id) => !id.includes("/"))).toBe(true);
    expect((await plain("/v1/models?all=1")).some((id) => id.includes("/"))).toBe(true);
    const limitedKey = await make({ name: "c2", allowedModels: ["fallthrough"] });
    expect((await list(limitedKey)).map((m) => m.display_name)).toEqual(["fallthrough"]);
    const r = await app.request("/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": limitedKey, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: "claude-fallthrough", max_tokens: 32, messages: [{ role: "user", content: "hi" }] }) });
    expect(r.status).toBe(200);
    expect((await r.json()).model).toBe("claude-fallthrough");
  });
});

describe("the auto model through the API", () => {
  it("is listed, answers, stays on one model and records what was sent", async () => {
    failing = new Set();
    // "Manual" keeps the older behaviour: with no route of its own called auto, the model picks one of your routes by what is asked
    await app.request("/api/ranking/strategy", j({ strategy: "manual" }, "PUT"));
    const own = (await routesNow()).find((r) => r.alias === "auto");
    if (own) await app.request(`/api/routes/${own.id}`, { method: "DELETE" });
    const key = (await (await app.request("/api/keys", j({ name: "auto", allowedModels: ["auto"] }))).json()).key as string;
    const headers = { "content-type": "application/json", authorization: `Bearer ${key}` };
    expect(((await (await app.request("/v1/models", { headers })).json()).data as { id: string }[]).map((m) => m.id)).toEqual(["auto"]);
    const send = () => app.request("/v1/chat/completions", { method: "POST", headers, body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "refactor this function" }] }) });
    const [first, second] = [await send(), await send()];
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.headers.get("x-ai-routes-model")).toBe(first.headers.get("x-ai-routes-model"));
    const [row] = (await (await app.request("/api/logs?limit=1")).json()) as { model: string; picked: string; tokenParts: { latest: number } }[];
    expect(row.model).toBe("auto");
    expect(row.picked).toContain("about code");
    expect(row.tokenParts.latest).toBeGreaterThan(0);
    const report = await (await app.request("/api/usage-report?days=1&tz=0")).json();
    expect(report.parts.requests).toBeGreaterThan(0);
  });
});

describe("a model that writes its tool call as text", () => {
  it("still reaches the agent as a tool call, and the log says so", async () => {
    failing = new Set();
    await ensureCoding();
    const key = (await (await app.request("/api/keys", j({ name: "tools" }))).json()).key as string;
    const headers = { "content-type": "application/json", authorization: `Bearer ${key}` };
    const res = await app.request("/v1/chat/completions", {
      method: "POST",
      headers,
      body: JSON.stringify({ model: "coding", messages: [{ role: "user", content: "read it" }], tools: [{ type: "function", function: { name: "read_file" } }] }),
    });
    expect(res.status).toBe(200);
    const reply = (await res.json()) as { choices: { finish_reason: string; message: { tool_calls: { function: { name: string } }[] } }[] };
    expect(reply.choices[0].finish_reason).toBe("tool_calls");
    expect(reply.choices[0].message.tool_calls[0].function.name).toBe("read_file");
    const [row] = (await (await app.request("/api/logs?limit=1")).json()) as { notes: string }[];
    expect(row.notes).toContain("repaired a tool call");
  });
});

describe("a provider deleted while routes were being ranked", () => {
  it("is skipped instead of failing the whole rebuild, and never empties a route", async () => {
    const { replaceTargets } = await import("../src/gateway/auto-routes.js");
    const providerId = (await (await app.request("/api/providers")).json())[0].id;
    const made = await (await app.request("/api/routes", j({ alias: "race", strategy: "priority", targets: [{ providerId, upstreamModel: "llama-70b" }] }))).json();
    const gone = providerId + 1000; // a provider that no longer exists
    expect(await replaceTargets(made.id, [{ providerId: gone, model: "x" }, { providerId, model: "deepseek-r1" }])).toBe(1);
    expect(await models("race")).toEqual(["deepseek-r1"]);
    expect(await replaceTargets(made.id, [{ providerId: gone, model: "x" }])).toBe(0);
    expect(await models("race")).toEqual(["deepseek-r1"]); // left as it was
  });
});

describe("listing models for a key limited to routes", () => {
  it("does not ask the providers for their catalogues", async () => {
    await ensureCoding();
    const { keyMayUseProvider } = await import("../src/routes/v1.js");
    expect(keyMayUseProvider(["auto", "best", "coding"], "Mock")).toBe(false);
    expect(keyMayUseProvider(["Mock/llama-70b"], "Mock")).toBe(true);
    expect(keyMayUseProvider(["Mock/llama-70b"], "Other")).toBe(false);
    expect(keyMayUseProvider(["*"], "Mock")).toBe(true);
    expect(keyMayUseProvider(["mo*"], "Mock")).toBe(true);
    expect(keyMayUseProvider(null, "Mock")).toBe(true);
    const key = (await (await app.request("/api/keys", j({ name: "routes-only", allowedModels: ["auto", "coding", "chat"] }))).json()).key as string;
    const t0 = Date.now();
    const res = await app.request("/v1/models", { headers: { "x-api-key": key, "anthropic-version": "2023-06-01" } });
    const ids = ((await res.json()).data as { id: string }[]).map((m) => m.id).sort();
    expect(ids).toEqual(["claude-auto", "claude-coding"]); // only routes that exist, and no provider models
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});
