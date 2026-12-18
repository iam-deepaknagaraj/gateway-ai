import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "11".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let gwKey = "";
const hits: Record<string, number> = {};
const mode: Record<string, number> = {}; // upstream name -> status to return (200 = ok)
const ids: Record<string, number> = {}; // provider name -> account id

const j = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const chat = (model: string, extra: object = {}) =>
  app.request("/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${gwKey}` },
    body: JSON.stringify({ model, messages: [], ...extra }),
  });
const patchAcc = (id: number, body: object) => app.request(`/api/accounts/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  const mock = new Hono();
  mock.post("/:name/v1/chat/completions", async (c) => {
    const n = c.req.param("name");
    hits[n] = (hits[n] ?? 0) + 1;
    const s = mode[n] ?? 200;
    if (s !== 200) return c.json({ error: { message: `${n} says ${s}` } }, s as 400, s === 429 ? { "retry-after": "30" } : {});
    return c.json({ id: n, choices: [{ message: { content: n } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  });
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  const port = (upstream.address() as AddressInfo).port;

  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);

  for (const [name, plan] of [["A", "paid"], ["B", "paid"], ["F", "free"]] as const) {
    const p = await (await app.request("/api/providers", j({ name, baseUrl: `http://127.0.0.1:${port}/${name}/v1` }))).json();
    const a = await (await app.request("/api/accounts", j({ providerId: p.id, label: name, apiKey: "k-" + name, planKind: plan }))).json();
    ids[name] = a.id;
    ids["p" + name] = p.id;
  }
  const t = (n: string) => ({ providerId: ids["p" + n], upstreamModel: "m" });
  await app.request("/api/routes", j({ alias: "smart", strategy: "priority", targets: [t("A"), t("B")] }));
  await app.request("/api/routes", j({ alias: "rr", strategy: "round-robin", targets: [t("A"), t("B")] }));
  await app.request("/api/routes", j({ alias: "cheap", strategy: "free-first", targets: [t("A"), t("F")] }));
  gwKey = (await (await app.request("/api/keys", j({ name: "t" }))).json()).key;
});

beforeEach(async () => {
  for (const k of Object.keys(hits)) delete hits[k];
  for (const k of Object.keys(mode)) delete mode[k];
  const { db } = await import("../src/db/client.js");
  const { usageLogs } = await import("../src/db/schema.js");
  await db.delete(usageLogs);
  for (const n of ["A", "B", "F"]) await patchAcc(ids[n], { clearCooldown: true, rpm: null, rpd: null, enabled: true });
});

afterAll(() => upstream.close());

describe("routing", () => {
  it("priority route uses the first target", async () => {
    const r = await chat("smart");
    expect((await r.json()).id).toBe("A");
    expect(r.headers.get("x-ai-routes-fallbacks")).toBe("0");
  });

  it("falls back on 429, rests that model, then skips it next time", async () => {
    mode.A = 429;
    const r = await chat("smart");
    expect(r.status).toBe(200);
    expect((await r.json()).id).toBe("B");
    expect(r.headers.get("x-ai-routes-fallbacks")).toBe("1");
    expect(hits.A).toBe(1);

    await chat("smart");
    expect(hits.A).toBe(1); // that model on A is resting, not retried
    expect(hits.B).toBe(2);

    const accs = await (await app.request("/api/accounts")).json();
    const a = accs.find((x: { id: number }) => x.id === ids.A);
    expect(a.cooldownUntil).toBeNull(); // the account itself stays in service
    expect(a.resting).toMatchObject([{ model: "m", status: 429 }]);
    expect(new Date(a.resting[0].until).getTime()).toBeGreaterThan(Date.now() + 20_000);
  });

  it("keeps the account's other models in service, unless several hit the same limit", async () => {
    mode.A = 429;
    const direct = (m: string) => chat(`A/${m}`);
    await direct("one");
    await direct("two");
    mode.A = undefined as never;
    expect((await direct("one")).status).toBe(429); // still resting
    expect((await direct("fine")).status).toBe(200);
    mode.A = 429;
    await direct("three");
    mode.A = undefined as never;
    expect((await direct("fine")).status).toBe(429); // three limited models: the limit is the account's
  });

  it("stops using an account at its daily token limit", async () => {
    const { db } = await import("../src/db/client.js");
    const { usageLogs } = await import("../src/db/schema.js");
    await db.insert(usageLogs).values({ accountId: ids.A, model: "smart", status: 200, latencyMs: 1, tokensIn: 900, tokensOut: 100 });
    await patchAcc(ids.A, { tpd: 1000 });
    expect((await (await chat("smart")).json()).id).toBe("B");
    await patchAcc(ids.A, { tpd: null });
  });

  it("falls back on 5xx", async () => {
    mode.A = 503;
    expect((await (await chat("smart")).json()).id).toBe("B");
  });

  it("does NOT fall back on a client error (400)", async () => {
    mode.A = 400;
    const r = await chat("smart");
    expect(r.status).toBe(400);
    expect(hits.B ?? 0).toBe(0);
  });

  it("when everything fails, returns the last upstream error", async () => {
    mode.A = 429;
    mode.B = 500;
    const r = await chat("smart");
    expect(r.status).toBe(500);
    expect(r.headers.get("x-ai-routes-fallbacks")).toBe("1");
    const again = await chat("smart"); // both cooling down now
    expect(again.status).toBe(429);
  });

  it("round-robin alternates accounts", async () => {
    const seen = [];
    for (let i = 0; i < 4; i++) seen.push((await (await chat("rr")).json()).id);
    expect(new Set(seen)).toEqual(new Set(["A", "B"]));
    expect(seen[0]).not.toBe(seen[1]);
  });

  it("keeps a conversation on the model that answered it, whatever the strategy", async () => {
    const turn = async (opening: string, followUp = false) => {
      const messages = [{ role: "user", content: opening }, ...(followUp ? [{ role: "assistant", content: "sure" }, { role: "user", content: "go on" }] : [])];
      const r = await app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${gwKey}` }, body: JSON.stringify({ model: "rr", messages }) });
      return (await r.json()).id as string;
    };
    const first = await turn("refactor the parser");
    const other = first === "A" ? "B" : "A";
    expect([await turn("refactor the parser", true), await turn("refactor the parser", true)]).toEqual([first, first]);
    // new conversations are still spread over the route
    expect(new Set([await turn("one"), await turn("two")]).size).toBe(2);
    // when its model is resting another takes over, and the conversation then stays with that one
    mode[first] = 429;
    expect(await turn("refactor the parser", true)).toBe(other);
    delete mode[first];
    for (const n of ["A", "B"]) await patchAcc(ids[n], { clearCooldown: true });
    expect([await turn("refactor the parser", true), await turn("refactor the parser", true)]).toEqual([other, other]);
  });

  it("free-first prefers the free account", async () => {
    expect((await (await chat("cheap")).json()).id).toBe("F");
  });

  it("respects rpm limits per account", async () => {
    await patchAcc(ids.A, { rpm: 2 });
    const used = [];
    for (let i = 0; i < 4; i++) used.push((await (await chat("smart")).json()).id);
    expect(used).toEqual(["A", "A", "B", "B"]);
  });

  it("skips disabled accounts", async () => {
    await patchAcc(ids.A, { enabled: false });
    expect((await (await chat("smart")).json()).id).toBe("B");
  });

  it("direct provider/model still works, and logs show fallback_count", async () => {
    expect((await (await chat("B/m")).json()).id).toBe("B");
    mode.A = 429;
    await chat("smart");
    const logs = await (await app.request("/api/logs")).json();
    expect(logs.some((l: { status: number; fallbackCount: number }) => l.status === 200 && l.fallbackCount === 1)).toBe(true);
  });

  it("rejects duplicate aliases and unknown routes", async () => {
    expect((await app.request("/api/routes", j({ alias: "smart", targets: [{ providerId: ids.pA, upstreamModel: "m" }] }))).status).toBe(409);
    expect((await chat("nothing")).status).toBe(400);
  });

  it("lists aliases in /v1/models", async () => {
    const m = await (await app.request("/v1/models", { headers: { authorization: `Bearer ${gwKey}` } })).json();
    expect(m.data.map((x: { id: string }) => x.id)).toContain("smart");
  });
});
