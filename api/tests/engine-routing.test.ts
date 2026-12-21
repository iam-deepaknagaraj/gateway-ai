import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "66".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let gwKey = "";
const hits: Record<string, number> = {};
const mode: Record<string, number> = {};
const ids: Record<string, number> = {}; // account ids by name, and "p<name>" for providers

const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const chat = (model: string, extra: object = {}, headers: Record<string, string> = {}) =>
  app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${gwKey}`, ...headers }, body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }], ...extra }) });
const setEngine = (engine: "classic" | "bandit") => app.request("/api/routing-engine", j({ engine }, "PUT"));
const reset = async () => {
  const { db } = await import("../src/db/client.js");
  const s = await import("../src/db/schema.js");
  await db.delete(s.usageLogs);
  await db.delete(s.rateLimitUsage);
  await db.delete(s.rateLimitCooldowns);
  await db.delete(s.modelLimits);
  await db.delete(s.fallbackConfig);
  await db.delete(s.profiles);
  (await import("../src/gateway/quota/ledger.js")).resetLedgerMemory();
  (await import("../src/gateway/quota/ledger.js")).invalidateWindowUsage();
  (await import("../src/gateway/quota/cooldowns.js")).resetCooldownMemory();
  (await import("../src/gateway/quota/leases.js")).resetLeases();
  (await import("../src/gateway/engine/outcome.js")).resetOutcomeMemory();
  for (const n of ["A", "B", "C"]) await app.request(`/api/accounts/${ids[n]}`, j({ clearCooldown: true, rpm: null, rpd: null, enabled: true }, "PATCH"));
};

beforeAll(async () => {
  const mock = new Hono();
  mock.post("/:name/v1/chat/completions", async (c) => {
    const n = c.req.param("name");
    hits[n] = (hits[n] ?? 0) + 1;
    const s = mode[n] ?? 200;
    if (s !== 200) return c.json({ error: { message: s === 429 ? "Too many requests, slow down" : `${n} says ${s}` } }, s as 400, s === 429 ? { "retry-after": "30" } : {});
    return c.json({ id: n, choices: [{ message: { content: n } }], usage: { prompt_tokens: 3, completion_tokens: 4 } });
  });
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  const port = (upstream.address() as AddressInfo).port;
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  for (const name of ["A", "B", "C"]) {
    const p = await (await app.request("/api/providers", j({ name, baseUrl: `http://127.0.0.1:${port}/${name}/v1` }))).json();
    const a = await (await app.request("/api/accounts", j({ providerId: p.id, label: name, apiKey: "k-" + name, planKind: "free" }))).json();
    ids[name] = a.id;
    ids["p" + name] = p.id;
  }
  const t = (n: string) => ({ providerId: ids["p" + n], upstreamModel: "m" });
  await app.request("/api/routes", j({ alias: "smart", strategy: "priority", targets: [t("A"), t("B"), t("C")] }));
  gwKey = (await (await app.request("/api/keys", j({ name: "t" }))).json()).key;
});
beforeEach(async () => {
  for (const k of Object.keys(hits)) delete hits[k];
  for (const k of Object.keys(mode)) delete mode[k];
  await setEngine("classic");
  await reset();
});
afterAll(async () => {
  await setEngine("classic");
  upstream.close();
});

describe("the engine switch", () => {
  it("classic is the default and does not understand the new chain names", async () => {
    expect((await (await app.request("/api/routing-engine")).json()).engine).toBe("classic");
    expect((await chat("auto:smart")).status).toBe(400);
    const r = await chat("smart");
    expect(r.status).toBe(200);
    expect(r.headers.get("x-fallback-trail")).toBeNull(); // no new headers, no new bookkeeping
    expect(r.headers.get("x-routed-via")).toBeNull();
    const { db } = await import("../src/db/client.js");
    const { rateLimitUsage } = await import("../src/db/schema.js");
    expect((await db.select().from(rateLimitUsage)).length).toBe(0);
  });
});

describe("bandit engine, end to end", () => {
  beforeEach(async () => void (await setEngine("bandit")));

  it("answers, says who answered, and writes the request and its tokens in the ledger", async () => {
    const r = await chat("smart");
    expect(r.status).toBe(200);
    expect((await r.json()).id).toBe("A");
    expect(r.headers.get("x-routed-via")).toBe("A%2Fm");
    await new Promise((x) => setTimeout(x, 50));
    const { usageCounts } = await import("../src/gateway/quota/ledger.js");
    expect(await usageCounts({ providerId: ids.pA, model: "m", accountId: ids.A })).toMatchObject({ rpm: 1, tpm: 7 });
  });

  it("fails over on 429, rests the model with its reason, leaves a trail, and does not call it again", async () => {
    mode.A = 429;
    const r = await chat("smart");
    expect(r.status).toBe(200);
    expect((await r.json()).id).toBe("B");
    expect(r.headers.get("x-fallback-trail")).toBe(`A/m key${ids.A}=rate_limited`);
    expect(r.headers.get("x-routed-via")).toBe("B%2Fm");
    const { cooldownExpiry } = await import("../src/gateway/quota/cooldowns.js");
    const rest = await cooldownExpiry({ providerId: ids.pA, model: "m", accountId: ids.A });
    expect(rest).not.toBeNull();
  });

  it("a local endpoint (like these test servers on 127.0.0.1) rests only 5 seconds, as a machine on your own network is back quickly", async () => {
    mode.A = 429;
    await chat("smart");
    const { cooldownExpiry } = await import("../src/gateway/quota/cooldowns.js");
    const rest = await cooldownExpiry({ providerId: ids.pA, model: "m", accountId: ids.A });
    expect(rest!.source).toBe("heuristic");
    expect(rest!.expiresAt - Date.now()).toBeLessThanOrEqual(5000);
  });

  it("skips a resting model without calling it, and comes back to it when the rest is over", async () => {
    mode.A = 429;
    await chat("smart");
    expect(hits.A).toBe(1);
    mode.A = 200;
    await app.request(`/api/accounts/${ids.A}`, j({ clearCooldown: true }, "PATCH")); // the classic rest is cleared; the engine's own stays
    const r2 = await chat("smart");
    expect((await r2.json()).id).toBe("B");
    expect(hits.A).toBe(1);
    const { clearCooldownEarly } = await import("../src/gateway/quota/cooldowns.js");
    await clearCooldownEarly({ providerId: ids.pA, model: "m", accountId: ids.A });
    const { db } = await import("../src/db/client.js");
    const { modelLimits } = await import("../src/db/schema.js");
    await db.delete(modelLimits);
    expect((await (await chat("smart")).json()).id).toBe("A");
  });

  it("402 rests the whole key, not only the model, for 24 hours with the reason 'credit' (checked for a remote provider)", async () => {
    mode.A = 402;
    const r = await chat("smart");
    expect((await r.json()).id).toBe("B"); // the live request moved on to the next provider
    const { recordFailure } = await import("../src/gateway/engine/outcome.js");
    const { cooldownExpiry } = await import("../src/gateway/quota/cooldowns.js");
    const remote = { providerId: ids.pB, model: "m", accountId: ids.B, platform: null, local: false, limits: {}, allAccountIds: [ids.B] };
    await recordFailure(remote, { status: 402, body: "payment required" }, { otherKeysLeft: false });
    const rest = await cooldownExpiry({ providerId: ids.pB, model: "any-other-model", accountId: ids.B });
    expect(rest?.source).toBe("credit");
    expect(rest!.expiresAt - Date.now()).toBeGreaterThan(23 * 3600_000);
    expect(await cooldownExpiry({ providerId: ids.pB, model: "m", accountId: ids.C })).toBeNull(); // another key is untouched
  });

  it("a provider that errors is skipped for the rest of that request (a 500 rests the provider's other models too)", async () => {
    mode.A = 500;
    const r = await chat("smart");
    expect((await r.json()).id).toBe("B");
    expect(hits.A).toBe(1);
  });

  it("stops at the end of the list with the last provider's own error and a trail of every hop", async () => {
    mode.A = 429;
    mode.B = 500;
    mode.C = 429;
    const r = await chat("smart");
    expect(r.status).toBe(429);
    expect(r.headers.get("x-fallback-trail")).toContain("rate_limited");
    expect(r.headers.get("x-fallback-trail")).toContain("upstream_error");
  });

  it("when the engine has rested everything it answers 429 with a plain summary and no provider or key names", async () => {
    const { setCooldown } = await import("../src/gateway/quota/cooldowns.js");
    for (const n of ["A", "B", "C"]) await setCooldown({ providerId: ids["p" + n]!, model: "m", accountId: ids[n]! }, 120_000, "heuristic");
    const r = await chat("smart");
    expect(r.status).toBe(429);
    const msg = (await r.json()).error.message as string;
    expect(msg).toMatch(/^All models exhausted: 3 routes checked \(3 rate-limited or on cooldown\)/);
    expect(msg).toMatch(/Soonest reset ~2m\./);
    expect(msg).not.toMatch(/k-A|key\d/i);
    expect(hits.A ?? 0).toBe(0);
  });

  it("a model at its request limit is not tried, the next is", async () => {
    await app.request(`/api/accounts/${ids.A}`, j({ rpm: 2 }, "PATCH"));
    const { recordRequest } = await import("../src/gateway/quota/ledger.js");
    await recordRequest({ providerId: ids.pA, model: "m", accountId: ids.A });
    await recordRequest({ providerId: ids.pA, model: "m", accountId: ids.A });
    const r = await chat("smart");
    expect((await r.json()).id).toBe("B");
    expect(hits.A ?? 0).toBe(0);
  });

  it("follows the global fallback chain for `auto:smart`, and a named profile for `auto:<name>`", async () => {
    await app.request("/api/fallback", j({ models: [{ providerId: ids.pC, model: "m" }, { providerId: ids.pB, model: "m" }] }, "PUT"));
    expect((await (await chat("auto:smart")).json()).id).toBeOneOf(["C", "B"]);
    const made = await (await app.request("/api/profiles", j({ name: "coding", models: [{ providerId: ids.pB, model: "m" }] }))).json();
    expect(made.name).toBe("coding");
    for (let i = 0; i < 5; i++) expect((await (await chat("auto:coding")).json()).id).toBe("B");
    expect((await chat("auto:nosuchprofile")).status).toBe(400);
  });

  it("an empty chain says what to do, and the active profile is what plain `auto:balanced` follows", async () => {
    const r = await chat("auto:balanced");
    expect(r.status).toBe(503);
    expect((await r.json()).error.message).toMatch(/Fallback chain or Profiles/);
    const p = await (await app.request("/api/profiles", j({ name: "mine", models: [{ providerId: ids.pA, model: "m" }] }))).json();
    await app.request(`/api/profiles/${p.id}`, j({ active: true }, "PUT"));
    expect((await (await chat("auto:balanced")).json()).id).toBe("A");
  });

  it("a unified group serves only its own members, and a request for it never goes to another model", async () => {
    const { db } = await import("../src/db/client.js");
    const { unifiedGroups, unifiedGroupMembers } = await import("../src/db/schema.js");
    const [g] = await db.insert(unifiedGroups).values({ slug: "glm-test", displayName: "GLM" }).returning();
    await db.insert(unifiedGroupMembers).values([{ groupId: g!.id, providerId: ids.pB, model: "m" }, { groupId: g!.id, providerId: ids.pC, model: "m" }]);
    mode.B = 500;
    const r = await chat("glm-test");
    expect((await r.json()).id).toBe("C");
    expect(hits.A ?? 0).toBe(0);
    mode.C = 500;
    const dead = await chat("glm-test");
    expect(dead.status).toBe(500);
    expect(hits.A ?? 0).toBe(0); // never a different model
    await db.delete(unifiedGroups);
  });

  it("releases the in-flight lease when the answer is done, so leases do not pile up", async () => {
    await chat("smart");
    mode.A = 500;
    await chat("smart");
    await new Promise((x) => setTimeout(x, 50));
    expect((await import("../src/gateway/quota/leases.js")).openLeaseCount()).toBe(0);
  });

  it("switching back to classic restores the old behaviour at once", async () => {
    await setEngine("classic");
    mode.A = 429;
    const r = await chat("smart");
    expect((await r.json()).id).toBe("B");
    expect(r.headers.get("x-fallback-trail")).toBeNull();
  });
});

describe("benching and learning", () => {
  it("three failures on a model across keys within 15 minutes bench it on all keys for 10 minutes, and the probe may end it", async () => {
    const { noteModelFailure, BENCH_MS } = await import("../src/gateway/engine/outcome.js");
    const { cooldownExpiry } = await import("../src/gateway/quota/cooldowns.js");
    const now = Date.now();
    expect(await noteModelFailure(ids.pA, "m", ids.A, [ids.A, 999], now)).toBe(false);
    expect(await noteModelFailure(ids.pA, "m", 999, [ids.A, 999], now + 1000)).toBe(false);
    expect(await noteModelFailure(ids.pA, "m", ids.A, [ids.A, 999], now + 2000)).toBe(true);
    for (const id of [ids.A, 999]) {
      const r = await cooldownExpiry({ providerId: ids.pA, model: "m", accountId: id }, now + 3000);
      expect(r?.source).toBe("heuristic");
      expect(r!.expiresAt).toBe(now + 2000 + BENCH_MS);
    }
    // failures more than 15 minutes apart do not add up
    const later = now + 60 * 60_000;
    expect(await noteModelFailure(ids.pB, "m", ids.B, [ids.B], later)).toBe(false);
    expect(await noteModelFailure(ids.pB, "m", ids.B, [ids.B], later + 16 * 60_000)).toBe(false);
    expect(await noteModelFailure(ids.pB, "m", ids.B, [ids.B], later + 17 * 60_000)).toBe(false);
  });
  it("an empty answer is forgiven twice and rests the model on the third in a row; a success clears the count", async () => {
    const { recordFailure, recordSuccess } = await import("../src/gateway/engine/outcome.js");
    const { isOnCooldown } = await import("../src/gateway/quota/cooldowns.js");
    const t = { providerId: ids.pC, model: "m", accountId: ids.C, platform: null, limits: {}, allAccountIds: [ids.C] };
    for (let i = 0; i < 2; i++) await recordFailure(t, { status: "empty" }, { otherKeysLeft: false });
    expect(await isOnCooldown(t)).toBe(false);
    await recordSuccess(t, { in: 1, out: 1 });
    for (let i = 0; i < 2; i++) await recordFailure(t, { status: "empty" }, { otherKeysLeft: false });
    expect(await isOnCooldown(t)).toBe(false);
    await recordFailure(t, { status: "empty" }, { otherKeysLeft: false });
    expect(await isOnCooldown(t)).toBe(true);
  });
  it("a model's record is only dented when no other key of it is left, and a penalty heals", async () => {
    const o = await import("../src/gateway/engine/outcome.js");
    const t = { providerId: ids.pC, model: "pen", accountId: ids.C, platform: null, limits: {}, allAccountIds: [ids.C] };
    await o.recordFailure(t, { status: 429, body: "slow down" }, { otherKeysLeft: true });
    expect(o.penaltyOf(ids.C, "pen")).toBe(0);
    await o.recordFailure(t, { status: 429, body: "slow down" }, { otherKeysLeft: false });
    expect(o.penaltyOf(ids.C, "pen")).toBe(3);
    expect(o.penaltyOf(ids.C, "pen", Date.now() + 4 * 60_000)).toBe(1);
  });
  it("learns a limit named in the error and keeps it only if it tightens", async () => {
    const { recordFailure } = await import("../src/gateway/engine/outcome.js");
    const { db } = await import("../src/db/client.js");
    const { modelCatalog } = await import("../src/db/schema.js");
    const t = { providerId: ids.pC, model: "learned-model", accountId: ids.C, platform: "groq", limits: {}, allAccountIds: [ids.C] };
    const r = await recordFailure(t, { status: 413, body: "Request too large on tokens per minute (TPM): Limit 30000, Requested 33476" }, { otherKeysLeft: false });
    expect(r.learned).toEqual({ column: "tpm", limit: 30000 });
    expect((await db.select().from(modelCatalog)).find((x) => x.modelId === "learned-model")?.tpm).toBe(30000);
  });
});

describe("one request, one id: the session header", () => {
  it("x-session-id decides the conversation when it is sent, whatever the first message says", async () => {
    const { conversationId } = await import("../src/gateway/auto-pick.js");
    const a = { messages: [{ role: "user", content: "one" }] };
    const b = { messages: [{ role: "user", content: "two" }] };
    expect(conversationId(1, a)).not.toBe(conversationId(1, b));
    expect(conversationId(1, a, "s-1")).toBe(conversationId(1, b, "s-1"));
    expect(conversationId(1, a, "s-1")).not.toBe(conversationId(1, a, "s-2"));
    expect(conversationId(1, a, "s-1")).not.toBe(conversationId(2, a, "s-1"));
    expect(conversationId(1, a, "  ")).toBe(conversationId(1, a));
  });
});

describe("parity harness: classic and bandit on 200 random situations (T4.11)", () => {
  it("bandit never serves a disabled, resting or over-limit model, and always finds one when classic does", async () => {
    const { resolve } = await import("../src/gateway/router.js");
    const { db } = await import("../src/db/client.js");
    const s = await import("../src/db/schema.js");
    const { seeded } = await import("../src/gateway/engine/scoring.js");
    const { recordRequest } = await import("../src/gateway/quota/ledger.js");
    const { setCooldown } = await import("../src/gateway/quota/cooldowns.js");
    const rng = seeded(2026);
    const names = ["A", "B", "C"] as const;
    let compared = 0;
    let bothOk = 0;
    for (let i = 0; i < 200; i++) {
      await reset();
      const state = names.map((n) => ({ n, off: rng() < 0.2, ledgerFull: rng() < 0.2, rested: rng() < 0.2, limited: rng() < 0.2 }));
      for (const x of state) {
        if (x.off) await app.request(`/api/accounts/${ids[x.n]}`, j({ enabled: false }, "PATCH"));
        if (x.limited) {
          await app.request(`/api/accounts/${ids[x.n]}`, j({ rpm: 1 }, "PATCH"));
          await db.insert(s.usageLogs).values({ accountId: ids[x.n]!, model: "smart", status: 200, latencyMs: 5, upstreamModel: "m" });
        }
      }
      const target = (n: string) => ({ providerId: ids["p" + n]!, model: "m", accountId: ids[n]! });
      for (const x of state) {
        if (x.ledgerFull) {
          await app.request(`/api/accounts/${ids[x.n]}`, j({ rpm: 1 }, "PATCH"));
          await recordRequest(target(x.n));
        }
        if (x.rested) await setCooldown(target(x.n), 600_000, "heuristic");
      }
      await setEngine("classic");
      const classic = await resolve("smart", { tokens: 100 });
      await setEngine("bandit");
      const bandit = await resolve("smart", { tokens: 100 });
      compared++;
      const classicSet = new Set(classic.ok ? classic.candidates.map((c) => c.provider.name) : []);
      if (bandit.ok) {
        for (const c of bandit.candidates) {
          const x = state.find((y) => y.n === c.provider.name)!;
          expect(x.off, `case ${i}: served a disabled account`).toBe(false);
          expect(x.rested, `case ${i}: served a resting model`).toBe(false);
          expect(x.ledgerFull, `case ${i}: served a model over its ledger limit`).toBe(false);
          expect(classicSet.has(c.provider.name), `case ${i}: bandit added a model classic had excluded`).toBe(true);
        }
      }
      const expected = state.filter((x) => !x.off && !x.limited && !x.rested && !x.ledgerFull);
      if (expected.length) {
        expect(bandit.ok, `case ${i}: bandit found nothing although ${expected.map((e) => e.n)} were usable`).toBe(true);
        bothOk++;
      }
      if (classic.ok && expected.length === 0 && state.every((x) => x.off || x.limited || x.ledgerFull || x.rested)) {
        // classic knows nothing of the ledger or the engine's rests, so it may still offer models; bandit must then refuse to
        if (bandit.ok) expect(bandit.candidates.every((c) => !state.find((y) => y.n === c.provider.name)!.rested)).toBe(true);
      }
    }
    expect(compared).toBe(200);
    expect(bothOk).toBeGreaterThan(80);
    await reset();
    await setEngine("classic");
  });
});
