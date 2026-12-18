import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "33".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let base = "";
const seen: Record<string, Record<string, string | undefined>> = {};
let oauthBody: any = null;

const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const hdr = (c: { req: { header: (k: string) => string | undefined } }) => ({ authorization: c.req.header("authorization"), "api-key": c.req.header("api-key"), "x-api-key": c.req.header("x-api-key") });

beforeAll(async () => {
  const mock = new Hono();
  for (const name of ["bearer", "apikey", "xkey", "open"]) {
    mock.get(`/${name}/v1/models`, (c) => {
      seen[name] = hdr(c);
      return c.json({ data: [{ id: "m1" }] });
    });
    mock.post(`/${name}/v1/chat/completions`, (c) => {
      seen[`${name}-chat`] = hdr(c);
      return c.json({ id: "x", choices: [{ message: { content: "ok" } }] });
    });
  }
  mock.get("/anth/v1/models", (c) => {
    seen.anth = hdr(c);
    return c.json({ data: [{ id: "claude-x" }] });
  });
  // pretend OpenRouter
  mock.post("/or/api/v1/auth/keys", async (c) => {
    oauthBody = await c.req.json();
    if (oauthBody.code === "bad") return c.json({ error: { message: "bad code" } }, 400);
    return c.json({ key: "sk-or-minted" });
  });
  mock.get("/or/api/v1/models", (c) => {
    seen.or = hdr(c);
    return c.json({ data: [{ id: "openai/gpt-x", pricing: { prompt: "0", completion: "0" } }] });
  });
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
});
afterAll(() => upstream.close());

const provider = async (body: object) => (await app.request("/api/providers", j(body))).json();

describe("sign-in options", () => {
  it("every preset offers at least one option, keyless ones offer no-sign-in plus an optional key", async () => {
    const presets = await (await app.request("/api/provider-presets")).json();
    for (const p of presets) expect(p.auth.length).toBeGreaterThan(0);
    const kilo = presets.find((p: { id: string }) => p.id === "kilo");
    expect(kilo.auth.map((o: { method: string }) => o.method)).toEqual(["none", "bearer"]);
    expect(kilo.auth[1].optional).toBe(true);
    const groq = presets.find((p: { id: string }) => p.id === "groq");
    expect(groq.auth).toHaveLength(1);
    const or = presets.find((p: { id: string }) => p.id === "openrouter");
    expect(or.auth.map((o: { id: string }) => o.id)).toEqual(["key", "oauth"]);
    const an = presets.find((p: { id: string }) => p.id === "anthropic");
    expect(an.auth.map((o: { method: string }) => o.method)).toEqual(["x-api-key", "bearer"]);
  });

  it("a custom provider offers every way of sending a credential", async () => {
    const p = await provider({ name: "Custom", baseUrl: `${base}/bearer/v1` });
    const list = await (await app.request("/api/providers")).json();
    expect(list.find((x: { id: number }) => x.id === p.id).auth.map((o: { method: string }) => o.method)).toEqual(["bearer", "api-key", "x-api-key", "none"]);
  });
});

describe("credentials are sent the way the account says", () => {
  it("bearer, api-key header, x-api-key header and none", async () => {
    const cases: [string, string, string, Record<string, string | undefined>][] = [
      ["bearer", "bearer", "k1", { authorization: "Bearer k1" }],
      ["apikey", "api-key", "k2", { "api-key": "k2" }],
      ["xkey", "x-api-key", "k3", { "x-api-key": "k3" }],
    ];
    for (const [path, method, key, expected] of cases) {
      const p = await provider({ name: `P-${path}`, baseUrl: `${base}/${path}/v1` });
      const t = await (await app.request("/api/accounts/test", j({ providerId: p.id, apiKey: key, authMethod: method }))).json();
      expect(t.ok).toBe(true);
      expect(seen[path]).toMatchObject(expected);
      if (method !== "bearer") expect(seen[path].authorization).toBeUndefined();
      const a = await app.request("/api/accounts", j({ providerId: p.id, label: "a", apiKey: key, authMethod: method }));
      expect(a.status).toBe(201);
      expect((await a.json()).authMethod).toBe(method);
    }
    // saved account: the stored method is used for the real chat call too
    const gw = (await (await app.request("/api/keys", j({ name: "t" }))).json()).key;
    const r = await app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${gw}` }, body: JSON.stringify({ model: "P-apikey/m1", messages: [{ role: "user", content: "hi" }] }) });
    expect(r.status).toBe(200);
    expect(seen["apikey-chat"]).toMatchObject({ "api-key": "k2" });
    expect(seen["apikey-chat"].authorization).toBeUndefined();
  });

  it("'none' sends nothing, even if a key was typed", async () => {
    const p = await provider({ name: "P-open", baseUrl: `${base}/open/v1` });
    const a = await app.request("/api/accounts", j({ providerId: p.id, label: "a", apiKey: "ignored", authMethod: "none" }));
    expect(a.status).toBe(201);
    const t = await (await app.request(`/api/accounts/${(await a.json()).id}/test`, { method: "POST" })).json();
    expect(t.ok).toBe(true);
    expect(seen.open).toEqual({ authorization: undefined, "api-key": undefined, "x-api-key": undefined });
  });

  it("requires a key unless 'none' is chosen, and rejects a method the provider does not offer", async () => {
    const p = await provider({ preset: "groq" });
    expect((await app.request("/api/accounts", j({ providerId: p.id, label: "a" }))).status).toBe(400);
    const bad = await app.request("/api/accounts", j({ providerId: p.id, label: "a", apiKey: "k", authMethod: "api-key" }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toContain("does not support");
  });

  it("Anthropic can use an Authorization token instead of x-api-key", async () => {
    const p = await provider({ name: "Claude-proxy", type: "anthropic", baseUrl: `${base}/anth/v1` });
    await app.request("/api/accounts/test", j({ providerId: p.id, apiKey: "tok", authMethod: "bearer" }));
    expect(seen.anth).toMatchObject({ authorization: "Bearer tok" });
    expect(seen.anth["x-api-key"]).toBeUndefined();
    await app.request("/api/accounts/test", j({ providerId: p.id, apiKey: "sk-ant" }));
    expect(seen.anth).toMatchObject({ "x-api-key": "sk-ant" }); // default is unchanged
  });
});

describe("older clients that send only a key", () => {
  it("a key sent to an anonymous-first provider is kept, not dropped", async () => {
    const p = await provider({ name: "Ollama-ish", type: "ollama", baseUrl: `${base}/bearer/v1` });
    const a = await (await app.request("/api/accounts", j({ providerId: p.id, label: "a", apiKey: "kept" }))).json();
    expect(a.authMethod).toBe("bearer");
    await app.request(`/api/accounts/${a.id}/test`, { method: "POST" });
    expect(seen.bearer).toMatchObject({ authorization: "Bearer kept" });
  });
});

describe("Sign in with OpenRouter", () => {
  it("swaps the one-time code for a key, checks it and saves the account", async () => {
    process.env.OPENROUTER_API_BASE = `${base}/or/api/v1`;
    const p = await provider({ preset: "openrouter", baseUrl: `${base}/or/api/v1` });
    const bad = await app.request("/api/oauth/openrouter/connect", j({ providerId: p.id, code: "bad", verifier: "v".repeat(43) }));
    expect(bad.status).toBe(400);
    const ok = await app.request("/api/oauth/openrouter/connect", j({ providerId: p.id, code: "good", verifier: "v".repeat(43) }));
    expect(ok.status).toBe(201);
    const acc = await ok.json();
    expect(acc).toMatchObject({ authMethod: "bearer", label: "OpenRouter (signed in)" });
    expect(JSON.stringify(acc)).not.toContain("sk-or-minted"); // never echoed back
    expect(oauthBody).toMatchObject({ code: "good", code_verifier: "v".repeat(43), code_challenge_method: "S256" });
    expect(seen.or).toMatchObject({ authorization: "Bearer sk-or-minted" });
    const other = await provider({ name: "Plain", baseUrl: `${base}/bearer/v1` });
    expect((await app.request("/api/oauth/openrouter/connect", j({ providerId: other.id, code: "x", verifier: "v".repeat(43) }))).status).toBe(400);
  });
});
