import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "aa".repeat(32);

let upstream: ReturnType<typeof serve>;
let app: typeof import("../src/app.js").app;
let gw = "";
const pid: Record<string, number> = {};
const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  const up = new Hono();
  up.post("/:name/v1/chat/completions", (c) => c.json({ id: "x", object: "chat.completion", model: "m", choices: [{ index: 0, message: { role: "assistant", content: "from " + c.req.param("name") }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  upstream = serve({ fetch: up.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  const port = (upstream.address() as AddressInfo).port;
  await (await import("../src/db/migrate.js")).migrateDb();
  app = (await import("../src/app.js")).app;
  for (const n of ["A", "B"]) {
    const p = await (await app.request("/api/providers", j({ name: n, baseUrl: `http://127.0.0.1:${port}/${n}/v1` }))).json();
    await app.request("/api/accounts", j({ providerId: p.id, label: n, apiKey: "k", planKind: "free" }));
    pid[n] = p.id;
  }
  gw = (await (await app.request("/api/keys", j({ name: "t" }))).json()).key;
});
afterAll(() => upstream?.close());

describe("unified groups API", () => {
  it("creates, lists, edits and deletes a group", async () => {
    const made = await app.request("/api/groups", j({ slug: "GLM-4.7", members: [{ providerId: pid.A, model: "m" }, { providerId: pid.A, model: "M" }, { providerId: pid.B, model: "m" }] }));
    expect(made.status).toBe(201);
    const g = await made.json();
    expect(g.slug).toBe("glm-4.7");
    expect(g.members.map((m: { providerName: string }) => m.providerName)).toEqual(["A", "B"]); // the repeat is dropped
    expect(((await (await app.request("/api/groups")).json()) as { groups: unknown[] }).groups).toHaveLength(1);
    const edited = await (await app.request(`/api/groups/${g.id}`, j({ displayName: "GLM", members: [{ providerId: pid.B, model: "m" }] }, "PUT"))).json();
    expect(edited.displayName).toBe("GLM");
    expect(edited.members).toHaveLength(1);
    expect((await app.request(`/api/groups/${g.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await app.request(`/api/groups/${g.id}`, { method: "DELETE" })).status).toBe(404);
  });
  it("refuses reserved names, repeats, route names and unknown providers", async () => {
    expect((await app.request("/api/groups", j({ slug: "auto" }))).status).toBe(400);
    expect((await app.request("/api/groups", j({ slug: "auto:x" }))).status).toBe(400);
    expect((await app.request("/api/groups", j({ slug: "has space" }))).status).toBe(400);
    await app.request("/api/groups", j({ slug: "dup" }));
    expect((await app.request("/api/groups", j({ slug: "dup" }))).status).toBe(409);
    expect((await app.request("/api/groups", j({ slug: "bad", members: [{ providerId: 99999, model: "m" }] }))).status).toBe(400);
  });
  it("a request for the group goes only to its members (Adaptive engine)", async () => {
    await app.request("/api/routing-engine", j({ engine: "bandit" }, "PUT"));
    await app.request("/api/groups", j({ slug: "only-b", members: [{ providerId: pid.B, model: "m" }] }));
    const r = await app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${gw}` }, body: JSON.stringify({ model: "only-b", messages: [{ role: "user", content: "hi" }] }) });
    expect(r.status).toBe(200);
    expect(JSON.stringify(await r.json())).toContain("from B");
  });
});
