import { beforeAll, beforeEach, describe, expect, it } from "vitest";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "55".repeat(32);

const T = { providerId: 1, model: "m1", accountId: 10 };
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOON = Date.UTC(2026, 11, 18, 12, 0, 0); // 2026-12-18 12:00 UTC = 04:00 in Los Angeles (UTC-8)
const NEXT_PACIFIC_MIDNIGHT = Date.UTC(2026, 11, 19, 8, 0, 0);

let ledger: typeof import("../src/gateway/quota/ledger.js");
let leases: typeof import("../src/gateway/quota/leases.js");
let pools: typeof import("../src/gateway/quota/pools.js");
let cd: typeof import("../src/gateway/quota/cooldowns.js");
let learn: typeof import("../src/gateway/quota/learn.js");
let probe: typeof import("../src/gateway/quota/probe.js");
let classify: typeof import("../src/gateway/quota/classify.js");
let dbm: typeof import("../src/db/client.js");
let schema: typeof import("../src/db/schema.js");

beforeAll(async () => {
  await (await import("../src/db/migrate.js")).migrateDb();
  dbm = await import("../src/db/client.js");
  schema = await import("../src/db/schema.js");
  ledger = await import("../src/gateway/quota/ledger.js");
  leases = await import("../src/gateway/quota/leases.js");
  pools = await import("../src/gateway/quota/pools.js");
  cd = await import("../src/gateway/quota/cooldowns.js");
  learn = await import("../src/gateway/quota/learn.js");
  probe = await import("../src/gateway/quota/probe.js");
  classify = await import("../src/gateway/quota/classify.js");
});
beforeEach(async () => {
  await dbm.db.delete(schema.rateLimitUsage);
  await dbm.db.delete(schema.rateLimitCooldowns);
  ledger.resetLedgerMemory();
  ledger.invalidateWindowUsage();
  leases.resetLeases();
  cd.resetCooldownMemory();
  probe.resetProbeState();
  delete process.env.COOLDOWN_PROBE_DISABLED;
});

describe("ledger windows (T3.1)", () => {
  it("counts requests and tokens in the minute and the day, and lets old events fall out", async () => {
    await ledger.recordRequest(T, NOON - 30_000);
    await ledger.recordRequest(T, NOON - 5 * MIN);
    await ledger.recordRequest(T, NOON - 23 * HOUR);
    await ledger.recordRequest(T, NOON - 25 * HOUR); // outside 24 h
    await ledger.recordTokens(T, 400, NOON - 10_000);
    await ledger.recordTokens(T, 600, NOON - 2 * HOUR);
    expect(await ledger.usageCounts(T, NOON)).toEqual({ rpm: 1, rpd: 3, tpm: 400, tpd: 1000 });
  });
  it("keeps targets apart: another model or key has its own windows", async () => {
    await ledger.recordRequest(T, NOON - 1000);
    expect((await ledger.usageCounts({ ...T, model: "m2" }, NOON)).rpm).toBe(0);
    expect((await ledger.usageCounts({ ...T, accountId: 11 }, NOON)).rpm).toBe(0);
  });
  it("blocks at the request limits, saying which window", async () => {
    for (let i = 0; i < 3; i++) await ledger.recordRequest(T, NOON - 1000 * (i + 1));
    expect(await ledger.canMakeRequest(T, { rpm: 3 }, { now: NOON })).toEqual({ ok: false, window: "rpm", used: 3, limit: 3 });
    expect(await ledger.canMakeRequest(T, { rpm: 4 }, { now: NOON })).toEqual({ ok: true });
    expect(await ledger.canMakeRequest(T, { rpd: 3 }, { now: NOON })).toMatchObject({ ok: false, window: "rpd" });
    expect(await ledger.canMakeRequest(T, {}, { now: NOON })).toEqual({ ok: true }); // no limit, no block
    expect(await ledger.canMakeRequest(T, { rpm: 3 }, { now: NOON + 2 * MIN })).toEqual({ ok: true }); // the minute rolled over
  });
  it("blocks when the estimate would pass a token limit, not only when it is already passed", async () => {
    await ledger.recordTokens(T, 800, NOON - 1000);
    expect(await ledger.canUseTokens(T, 100, { tpm: 1000 }, { now: NOON })).toEqual({ ok: true });
    expect(await ledger.canUseTokens(T, 300, { tpm: 1000 }, { now: NOON })).toMatchObject({ ok: false, window: "tpm", used: 800, limit: 1000 });
    expect(await ledger.canUseTokens(T, 300, { tpd: 1000 }, { now: NOON })).toMatchObject({ ok: false, window: "tpd" });
  });
  it("measures a Google-style day from midnight Pacific, not 24 hours back", async () => {
    expect(NOON - ledger.pacificMidnight(NOON)).toBe(4 * HOUR); // 04:00 in Los Angeles
    await ledger.recordRequest(T, NOON - 5 * HOUR); // before Pacific midnight, inside 24 h
    await ledger.recordRequest(T, NOON - HOUR);
    expect((await ledger.usageCounts(T, NOON, "rolling")).rpd).toBe(2);
    expect((await ledger.usageCounts(T, NOON, "pacific")).rpd).toBe(1);
    expect(ledger.dayStyleFor("google")).toBe("pacific");
    expect(ledger.dayStyleFor("groq")).toBe("rolling");
    expect(ledger.nextDailyReset(NOON, "pacific")).toBe(NEXT_PACIFIC_MIDNIGHT);
    expect(ledger.nextDailyReset(NOON, "utc")).toBe(Date.UTC(2026, 11, 19));
  });
  it("falls back to memory when the database write fails, and the events still count", async () => {
    const real = dbm.db.insert.bind(dbm.db);
    (dbm.db as any).insert = (t: unknown) => {
      if (t === schema.rateLimitUsage) throw new Error("disk full");
      return real(t as any);
    };
    try {
      await ledger.recordRequest(T, NOON - 1000);
      await ledger.recordTokens(T, 50, NOON - 1000);
    } finally {
      (dbm.db as any).insert = real;
    }
    expect(ledger.memoryEventCount()).toBe(2);
    expect(await ledger.usageCounts(T, NOON)).toMatchObject({ rpm: 1, tpm: 50 });
    expect(await ledger.canMakeRequest(T, { rpm: 1 }, { now: NOON })).toMatchObject({ ok: false, window: "rpm" });
  });
});

describe("leases (T3.2)", () => {
  it("count in flight requests and tokens against the limits, and release is idempotent", async () => {
    const a = leases.acquireLease(T, 300);
    leases.acquireLease(T, 200);
    expect(leases.leaseTotals(T)).toEqual({ requests: 2, tokens: 500 });
    expect(await ledger.canMakeRequest(T, { rpm: 2 })).toMatchObject({ ok: false, window: "rpm" });
    expect(await ledger.canUseTokens(T, 600, { tpd: 1000 })).toMatchObject({ ok: false, window: "tpd" });
    leases.releaseLease(a);
    leases.releaseLease(a);
    leases.releaseLease(99999);
    expect(leases.leaseTotals(T)).toEqual({ requests: 1, tokens: 200 });
    expect(await ledger.canMakeRequest(T, { rpm: 2 })).toEqual({ ok: true });
  });
  it("ten callers arriving together cannot all pass a limit of five", async () => {
    const passed: number[] = [];
    for (let i = 0; i < 10; i++) {
      if ((await ledger.canMakeRequest(T, { rpm: 5 })).ok) passed.push(leases.acquireLease(T, 0));
    }
    expect(passed).toHaveLength(5);
  });
  it("a leaked lease ages out; the age is at least 30 minutes and follows twice the provider timeout plus 2 minutes", () => {
    expect(leases.maxLeaseAgeMs(null)).toBe(30 * MIN);
    expect(leases.maxLeaseAgeMs(10 * MIN)).toBe(30 * MIN); // 22 min is less than the floor
    expect(leases.maxLeaseAgeMs(20 * MIN)).toBe(42 * MIN);
    expect(leases.maxLeaseAgeMs(0)).toBe(Infinity);
    leases.acquireLease(T, 1, NOON - 40 * MIN);
    leases.acquireLease(T, 1, NOON - MIN);
    expect(leases.expireLeases(30 * MIN, NOON)).toBe(1);
    expect(leases.openLeaseCount()).toBe(1);
  });
  it("an optional cap on simultaneous requests per key, with a per-provider override", () => {
    expect(leases.canUseConcurrency(1, 10, "groq")).toBe(true); // no cap set
    process.env.MAX_CONCURRENT_REQUESTS_PER_KEY = "2";
    process.env.MAX_CONCURRENT_REQUESTS_PER_KEY_GROQ = "1";
    try {
      leases.acquireLease(T, 0);
      expect(leases.canUseConcurrency(1, 10, "openrouter")).toBe(true);
      leases.acquireLease(T, 0);
      expect(leases.canUseConcurrency(1, 10, "openrouter")).toBe(false);
      expect(leases.canUseConcurrency(1, 10, "groq")).toBe(false);
      expect(leases.canUseConcurrency(1, 11, "groq")).toBe(true); // another key
    } finally {
      delete process.env.MAX_CONCURRENT_REQUESTS_PER_KEY;
      delete process.env.MAX_CONCURRENT_REQUESTS_PER_KEY_GROQ;
    }
  });
});

describe("provider-wide pools (T3.3)", () => {
  it("builds in only the figures read from the providers' pages", () => {
    expect(pools.poolCapsFor("openrouter")).toEqual([expect.objectContaining({ kind: "dailyRequests", cap: 50 })]);
    expect(pools.poolCapsFor("openrouter", { openrouterCredits: true })[0]).toMatchObject({ cap: 1000 });
    expect(pools.poolCapsFor("cloudflare")).toEqual([expect.objectContaining({ kind: "dailyNeurons", cap: 9000 })]);
    for (const p of ["groq", "nvidia", "modelscope", "requesty", "navyai", "unknown", null]) expect(pools.poolCapsFor(p as string)).toEqual([]); // nothing invented
  });
  it("lets the environment set, change or turn off a cap", () => {
    const env = { PROVIDER_DAILY_REQUEST_CAP_OPENROUTER: "0", PROVIDER_MINUTE_REQUEST_CAP_NVIDIA: "40", PROVIDER_DAILY_TOKEN_CAP_MY_RELAY: "150000", CLOUDFLARE_DAILY_NEURON_CAP: "5000" } as NodeJS.ProcessEnv;
    expect(pools.poolCapsFor("openrouter", { env })).toEqual([]);
    expect(pools.poolCapsFor("nvidia", { env })).toEqual([expect.objectContaining({ kind: "minuteRequests", cap: 40 })]);
    expect(pools.poolCapsFor("my-relay", { env })).toEqual([expect.objectContaining({ kind: "dailyTokens", cap: 150000 })]);
    expect(pools.poolCapsFor("cloudflare", { env })[0]).toMatchObject({ cap: 5000 });
    expect(pools.poolCapsFor("nvidia", { env: { PROVIDER_MINUTE_REQUEST_CAP_NVIDIA: "lots" } as NodeJS.ProcessEnv })).toEqual([]);
  });
  it("adds up every model of one key since UTC midnight, and does not mix keys", async () => {
    const caps = pools.poolCapsFor("openrouter");
    for (let i = 0; i < 30; i++) await ledger.recordRequest({ ...T, model: "a:free" }, NOON - 1000 * (i + 1));
    for (let i = 0; i < 20; i++) await ledger.recordRequest({ ...T, model: "b:free" }, NOON - 1000 * (i + 1));
    expect(await pools.canUsePool(1, 10, caps, 0, NOON)).toMatchObject({ ok: false, kind: "dailyRequests", used: 50, cap: 50 });
    expect(await pools.canUsePool(1, 11, caps, 0, NOON)).toEqual({ ok: true });
    await ledger.recordRequest({ ...T, accountId: 12 }, NOON - 13 * HOUR); // yesterday in UTC: not counted
    expect((await pools.poolUsage(1, 12, NOON)).dailyRequests).toBe(0);
  });
  it("stops a token pool when the estimate would pass it, and a minute pool at its cap, and counts leases", async () => {
    const env = { PROVIDER_DAILY_TOKEN_CAP_X: "1000", PROVIDER_MINUTE_REQUEST_CAP_X: "2" } as NodeJS.ProcessEnv;
    const caps = pools.poolCapsFor("x", { env });
    await ledger.recordTokens({ ...T, providerId: 5 }, 900, NOON - 1000);
    expect(await pools.canUsePool(5, 10, caps, 50, NOON)).toEqual({ ok: true });
    expect(await pools.canUsePool(5, 10, caps, 200, NOON)).toMatchObject({ ok: false, kind: "dailyTokens" });
    leases.acquireLease({ ...T, providerId: 5 }, 0, NOON);
    leases.acquireLease({ ...T, providerId: 5, model: "other" }, 0, NOON);
    expect(await pools.canUsePool(5, 10, caps, 0, NOON)).toMatchObject({ ok: false, kind: "minuteRequests", cap: 2 });
  });
  it("meters Cloudflare neurons that the caller supplies", async () => {
    const caps = pools.poolCapsFor("cloudflare");
    await pools.recordNeurons(7, "m", 1, 4000, NOON - 1000);
    await pools.recordNeurons(7, "n", 1, 4999, NOON - 1000);
    expect(await pools.canUsePool(7, 1, caps, 0, NOON)).toEqual({ ok: true });
    await pools.recordNeurons(7, "n", 1, 1, NOON - 500);
    expect(await pools.canUsePool(7, 1, caps, 0, NOON)).toMatchObject({ ok: false, kind: "dailyNeurons", used: 9000 });
  });
});

describe("cooldown ladder (T3.4)", () => {
  const d = (i: Parameters<typeof cd.cooldownDecision>[0]) => cd.cooldownDecision(i);
  it("climbs 2 min, 10 min, 1 h, 24 h and stays there", () => {
    const steps = [0, 1, 2, 3, 4, 9].map((hits) => d({ reason: "transient", hits, countersHealthy: false }).durationMs);
    expect(steps).toEqual([2 * MIN, 10 * MIN, HOUR, DAY, DAY, DAY]);
    expect(d({ reason: "transient", hits: 0, countersHealthy: false }).ladderStep).toBe(true);
  });
  it("a burst (healthy daily counters) rests 90 s and does not climb", () => {
    expect(d({ reason: "transient", hits: 3, countersHealthy: true })).toEqual({ durationMs: 90_000, source: "heuristic", ladderStep: false });
  });
  it("unknown daily limits never rest longer than 10 minutes on a guess, and need two 429s in the hour to escalate", () => {
    expect(d({ reason: "transient", hits: 3, unknownDailyLimit: true, recent429s: 1 })).toMatchObject({ durationMs: 90_000, ladderStep: false });
    expect(d({ reason: "transient", hits: 3, unknownDailyLimit: true, recent429s: 2 })).toMatchObject({ durationMs: 10 * MIN, ladderStep: true });
    expect(d({ reason: "transient", hits: 0, unknownDailyLimit: true, recent429s: 2 }).durationMs).toBe(2 * MIN);
  });
  it("a local endpoint rests 5 seconds whatever happened, and never climbs", () => {
    for (const reason of ["transient", "server", "daily", "auth", "credit"] as const) expect(d({ reason, local: true, hits: 5 })).toEqual({ durationMs: 5000, source: "heuristic", ladderStep: false });
  });
  it("the provider's longer Retry-After wins and is a fact; a shorter one leaves our guess standing", () => {
    expect(d({ reason: "transient", hits: 0, countersHealthy: false, retryAfterMs: 30 * MIN })).toMatchObject({ durationMs: 30 * MIN, source: "authoritative" });
    expect(d({ reason: "transient", hits: 0, countersHealthy: false, retryAfterMs: 20_000 })).toMatchObject({ durationMs: 2 * MIN, source: "heuristic" });
    expect(d({ reason: "transient", countersHealthy: true, retryAfterMs: 10 * DAY }).durationMs).toBe(DAY); // never past 24 h
  });
  it("402 is a 24 h credit rest, 403 on a model a 24 h tier rest, auth 5 minutes, a suspended account 24 h", () => {
    expect(d({ reason: "credit" })).toMatchObject({ durationMs: DAY, source: "credit", ladderStep: false });
    expect(d({ reason: "tier" })).toMatchObject({ durationMs: DAY, source: "tier" });
    expect(d({ reason: "auth" })).toMatchObject({ durationMs: 5 * MIN, source: "heuristic" });
    expect(d({ reason: "suspended" })).toMatchObject({ durationMs: DAY, source: "authoritative" });
  });
  it("an exhausted day rests until the reset: Retry-After if given, else next UTC midnight; Gemini next Pacific midnight, never shorter than Retry-After", () => {
    const toUtc = Date.UTC(2026, 11, 19) - NOON;
    expect(d({ reason: "daily", now: NOON, dayStyle: "utc" })).toMatchObject({ durationMs: toUtc, source: "authoritative" });
    expect(d({ reason: "daily", now: NOON, dayStyle: "utc", retryAfterMs: HOUR }).durationMs).toBe(HOUR);
    const toPac = NEXT_PACIFIC_MIDNIGHT - NOON; // 20 hours
    expect(d({ reason: "daily", now: NOON, dayStyle: "pacific" }).durationMs).toBe(toPac);
    expect(d({ reason: "daily", now: NOON, dayStyle: "pacific", retryAfterMs: HOUR }).durationMs).toBe(toPac); // shorter wait than the reset: the reset wins
    expect(d({ reason: "daily", now: NOON, dayStyle: "pacific", retryAfterMs: 22 * HOUR }).durationMs).toBe(22 * HOUR); // a longer wait wins
  });
  it("remembers ladder steps for a rolling 24 hours, per model and key, and a success clears them", async () => {
    await cd.applyFailureCooldown(T, { reason: "transient", countersHealthy: false, now: NOON });
    expect(cd.ladderHits(T, NOON)).toBe(1);
    const second = await cd.applyFailureCooldown(T, { reason: "transient", countersHealthy: false, now: NOON + 3 * MIN });
    expect(second.durationMs).toBe(10 * MIN);
    expect(cd.ladderHits({ ...T, accountId: 11 }, NOON + 3 * MIN)).toBe(0);
    expect(cd.ladderHits(T, NOON + 25 * HOUR)).toBe(0); // fell out of the 24 h window
    cd.clearLadder(T);
    expect(cd.ladderHits(T, NOON + 4 * MIN)).toBe(0);
  });
  it("stores a cooldown with its source, reports when it ends, and never shortens a longer one", async () => {
    await cd.setCooldown(T, 10 * MIN, "heuristic", NOON);
    expect(await cd.cooldownExpiry(T, NOON + MIN)).toEqual({ expiresAt: NOON + 10 * MIN, source: "heuristic" });
    await cd.setCooldown(T, MIN, "authoritative", NOON);
    expect((await cd.cooldownExpiry(T, NOON + MIN))?.expiresAt).toBe(NOON + 10 * MIN);
    expect(await cd.isOnCooldown(T, NOON + 11 * MIN)).toBe(false);
    expect(await cd.isOnCooldown({ ...T, model: "m2" }, NOON + MIN)).toBe(false);
    expect(await cd.soonestCooldownExpiry([T, { ...T, accountId: 11 }], NOON + MIN)).toBe(NOON + 10 * MIN);
  });
  it("keeps resting from memory when the database cannot be read", async () => {
    await cd.setCooldown(T, 10 * MIN, "heuristic", NOON);
    const real = dbm.db.select.bind(dbm.db);
    (dbm.db as any).select = () => {
      throw new Error("down");
    };
    try {
      expect(await cd.isOnCooldown(T, NOON + MIN)).toBe(true);
    } finally {
      (dbm.db as any).select = real;
    }
  });
});

describe("learning limits from errors (T3.5)", () => {
  it("reads the Groq message", () => {
    const msg = "Request too large for model `llama-3.3-70b` in organization `org_x` on tokens per minute (TPM): Limit 30000, Requested 33476, please reduce your message size";
    expect(learn.parseProviderLimit(msg)).toEqual({ kind: "tpm", limit: 30000 });
  });
  it("needs both a limit and a confident axis, and prefers day over minute and tokens over requests", () => {
    expect(learn.parseProviderLimit("Rate limit reached for requests per day (RPD): Limit 1,000, Used 1000")).toEqual({ kind: "rpd", limit: 1000 });
    expect(learn.parseProviderLimit("Limit 500 on tokens per day (TPD) and tokens per minute (TPM)")).toEqual({ kind: "tpd", limit: 500 });
    expect(learn.parseProviderLimit("tokens per minute and requests per minute: Limit 20")).toEqual({ kind: "tpm", limit: 20 });
    expect(learn.parseProviderLimit("input tokens per minute (ITPM): Limit 40000")).toEqual({ kind: "itpm", limit: 40000 });
    expect(learn.parseProviderLimit("Too many requests, slow down")).toBeNull();
    expect(learn.parseProviderLimit("Rate limited on tokens per minute")).toBeNull(); // no number
    expect(learn.parseProviderLimit("Limit 20 reached")).toBeNull(); // no axis: no guessing
  });
  it("only tightens: fills an empty limit or lowers one, never raises", () => {
    expect(learn.tightenLimit(null, 30000)).toBe(30000);
    expect(learn.tightenLimit(undefined, 30000)).toBe(30000);
    expect(learn.tightenLimit(60000, 30000)).toBe(30000);
    expect(learn.tightenLimit(30000, 60000)).toBeNull();
    expect(learn.tightenLimit(30000, 30000)).toBeNull();
  });
  it("stores a learned limit on the catalog row, creating a derived one if needed, and never raises it afterwards", async () => {
    const { eq, and } = await import("drizzle-orm");
    const row = async () => (await dbm.db.select().from(schema.modelCatalog).where(and(eq(schema.modelCatalog.platform, "groq"), eq(schema.modelCatalog.modelId, "learn-m"))))[0];
    expect(await learn.learnLimitFromError("groq", "learn-m", "on tokens per minute (TPM): Limit 30000, Requested 33476")).toEqual({ column: "tpm", limit: 30000 });
    expect(await row()).toMatchObject({ tpm: 30000, source: "derived" });
    expect(await learn.learnLimitFromError("groq", "learn-m", "tokens per minute (TPM): Limit 60000")).toBeNull();
    expect(await learn.learnLimitFromError("groq", "learn-m", "tokens per minute (TPM): Limit 20000")).toEqual({ column: "tpm", limit: 20000 });
    expect((await row())?.tpm).toBe(20000);
    expect(await learn.learnLimitFromError("groq", "learn-m", "output tokens per minute (OTPM): Limit 5")).toBeNull(); // no column for it
    expect(await learn.learnLimitFromError("groq", "learn-m", "slow down")).toBeNull();
  });
});

describe("cooldown probe (T3.6)", () => {
  const seed = async (accountId: number, model: string, setAt: number, durationMs: number, source: "heuristic" | "authoritative" = "heuristic") =>
    dbm.db.insert(schema.rateLimitCooldowns).values({ providerId: 1, model, accountId, setAt: new Date(setAt), expiresAt: new Date(setAt + durationMs), source });
  it("a cooldown is ripe once half served with a minute or more left", () => {
    const c = { setAt: NOON, expiresAt: NOON + 10 * MIN };
    expect(probe.isRipe(c, NOON + 4 * MIN)).toBe(false); // not half served
    expect(probe.isRipe(c, NOON + 5 * MIN)).toBe(true);
    expect(probe.isRipe(c, NOON + 9 * MIN + 1)).toBe(false); // under a minute left
    expect(probe.isRipe({ setAt: NOON, expiresAt: NOON + 90_000 }, NOON + 45_000)).toBe(false); // 45 s left
  });
  it("probes ripe keys only, clears all of that key's guessed rests when it answers, and leaves provider-dictated rests", async () => {
    await seed(10, "a", NOON, 10 * MIN);
    await seed(10, "b", NOON, 20 * MIN);
    await seed(10, "c", NOON, 10 * MIN, "authoritative");
    await seed(11, "a", NOON, 10 * MIN);
    const asked: number[] = [];
    const r = await probe.runCooldownProbePass(async (k) => (asked.push(k.accountId), k.accountId === 10), { now: NOON + 5 * MIN, jitter: () => 0 });
    expect(asked.sort()).toEqual([10, 11]);
    expect(r.recovered).toEqual([{ providerId: 1, accountId: 10, cleared: 2 }]);
    expect(r.failed).toBe(1);
    const left = await cd.activeCooldowns(NOON + 5 * MIN);
    expect(left.map((x) => `${x.accountId}:${x.model}:${x.source}`).sort()).toEqual(["10:c:authoritative", "11:a:heuristic"]);
  });
  it("never probes a rest that is not ripe or not heuristic", async () => {
    await seed(10, "a", NOON, 10 * MIN);
    await seed(12, "x", NOON - 20 * MIN, 60 * MIN, "authoritative");
    const asked: number[] = [];
    await probe.runCooldownProbePass(async (k) => (asked.push(k.accountId), true), { now: NOON + MIN, jitter: () => 0 });
    expect(asked).toEqual([]);
  });
  it("backs off 2, 4, 8, then 15 minutes after failed probes, leaving the rest as it was", async () => {
    await seed(10, "a", NOON, 3 * HOUR);
    let t = NOON + 2 * HOUR; // ripe, with an hour left
    const count: number[] = [];
    const run = async () => count.push((await probe.runCooldownProbePass(async () => false, { now: t, jitter: () => 0 })).probed);
    await run(); // probe 1
    t += MIN;
    await run(); // inside the 2 minute backoff
    t += MIN;
    await run(); // probe 2 (2 min after probe 1)
    t += 3 * MIN;
    await run(); // inside the 4 minute backoff
    t += MIN + 1;
    await run(); // probe 3
    expect(count).toEqual([1, 0, 1, 0, 1]);
    expect((await cd.activeCooldowns(t)).length).toBe(1); // still resting
    expect(probe.BACKOFF_MS).toEqual([2 * MIN, 4 * MIN, 8 * MIN, 15 * MIN]);
  });
  it("spreads first probes with a delay after first sighting, and limits a pass to three", async () => {
    for (let a = 20; a < 26; a++) await seed(a, "m", NOON, 3 * HOUR);
    const now = NOON + 2 * HOUR;
    expect((await probe.runCooldownProbePass(async () => true, { now, jitter: () => 30_000 })).probed).toBe(0); // all wait their slot
    const r = await probe.runCooldownProbePass(async () => true, { now: now + 31_000, jitter: () => 0 });
    expect(r.probed).toBe(3);
    expect(r.recovered).toHaveLength(3);
  });
  it("is switched off by COOLDOWN_PROBE_DISABLED", async () => {
    await seed(10, "a", NOON, 10 * MIN);
    process.env.COOLDOWN_PROBE_DISABLED = "1";
    expect((await probe.runCooldownProbePass(async () => true, { now: NOON + 5 * MIN, jitter: () => 0 })).probed).toBe(0);
  });
  it("a probe that throws counts as a failure, not a crash", async () => {
    await seed(10, "a", NOON, 10 * MIN);
    const r = await probe.runCooldownProbePass(
      async () => {
        throw new Error("network");
      },
      { now: NOON + 5 * MIN, jitter: () => 0 },
    );
    expect(r).toMatchObject({ probed: 1, failed: 1 });
  });
});

describe("window utilization (T3.7)", () => {
  it("is the worst of the four windows on the key with the most room", async () => {
    const lim = { rpm: 10, rpd: 100, tpm: 1000, tpd: 10000 };
    for (let i = 0; i < 5; i++) await ledger.recordRequest(T, NOON - 1000 * (i + 1)); // 50 % of rpm
    await ledger.recordTokens(T, 9000, NOON - HOUR); // 90 % of tpd
    for (let i = 0; i < 2; i++) await ledger.recordRequest({ ...T, accountId: 11 }, NOON - 1000 * (i + 1)); // key 11: 20 % of rpm
    expect(await ledger.windowUsedFraction(1, "m1", [10], lim, { now: NOON })).toBeCloseTo(0.9, 5);
    ledger.invalidateWindowUsage();
    expect(await ledger.windowUsedFraction(1, "m1", [10, 11], lim, { now: NOON })).toBeCloseTo(0.2, 5);
  });
  it("is null with no limits, no key, and 1 at most", async () => {
    expect(await ledger.windowUsedFraction(1, "m1", [10], {}, { now: NOON })).toBeNull();
    expect(await ledger.windowUsedFraction(1, "m1", [], { rpm: 5 }, { now: NOON })).toBeNull();
    for (let i = 0; i < 9; i++) await ledger.recordRequest(T, NOON - 1000 * (i + 1));
    ledger.invalidateWindowUsage();
    expect(await ledger.windowUsedFraction(1, "m1", [10], { rpm: 5 }, { now: NOON })).toBe(1);
    expect(await ledger.windowUsedFraction(1, "never-used", [10], { rpm: 5 }, { now: NOON })).toBe(0);
  });
  it("reads a snapshot up to 5 seconds old, then looks again; recording drops the snapshot", async () => {
    expect(await ledger.windowUsedFraction(1, "m1", [10], { rpm: 10 }, { now: NOON })).toBe(0);
    await dbm.db.insert(schema.rateLimitUsage).values({ providerId: 1, model: "m1", accountId: 10, kind: "request", tokens: 0, createdAt: new Date(NOON - 1000) }); // behind the ledger's back
    expect(await ledger.windowUsedFraction(1, "m1", [10], { rpm: 10 }, { now: NOON + 2000 })).toBe(0); // still the snapshot
    expect(await ledger.windowUsedFraction(1, "m1", [10], { rpm: 10 }, { now: NOON + 6000 })).toBeCloseTo(0.1, 5);
    await ledger.recordRequest(T, NOON + 6500);
    expect(await ledger.windowUsedFraction(1, "m1", [10], { rpm: 10 }, { now: NOON + 7000 })).toBeCloseTo(0.2, 5);
  });
  it("counts a Google-style day from Pacific midnight", async () => {
    await ledger.recordRequest(T, NOON - 5 * HOUR); // before Pacific midnight
    await ledger.recordRequest(T, NOON - HOUR);
    expect(await ledger.windowUsedFraction(1, "m1", [10], { rpd: 10 }, { now: NOON, style: "rolling" })).toBeCloseTo(0.2, 5);
    ledger.invalidateWindowUsage();
    expect(await ledger.windowUsedFraction(1, "m1", [10], { rpd: 10 }, { now: NOON, style: "pacific" })).toBeCloseTo(0.1, 5);
  });
});

describe("failure classification (T3.8)", () => {
  type Row = [string, Parameters<typeof classify.classifyFailure>[0], Record<string, unknown>];
  const rows: Row[] = [
    ["401 invalid key", { status: 401, body: "Incorrect API key provided" }, { kind: "key-invalid", skip: "key-all-models", cooldown: "auth", penalty: 0, learn: false }],
    ["403 that says the key is invalid", { status: 403, body: "The API key is invalid" }, { kind: "key-invalid", cooldown: "auth", penalty: 0 }],
    ["402 payment required", { status: 402, body: "" }, { kind: "payment-required", skip: "key-all-models", cooldown: "credit", penalty: 0 }],
    ["429 that is really an empty wallet", { status: 429, body: "Insufficient balance, please top up" }, { kind: "payment-required", cooldown: "credit", penalty: 0 }],
    ["403 empty wallet", { status: 403, body: "You have no credit" }, { kind: "payment-required", cooldown: "credit" }],
    ["403 account suspended", { status: 403, body: "Your account has been suspended" }, { kind: "account-suspended", skip: "key-all-models", cooldown: "suspended", penalty: 0 }],
    ["403 model forbidden", { status: 403, body: "You do not have access to this model" }, { kind: "model-forbidden", skip: "model", cooldown: "tier", penalty: 1, learn: false }],
    ["429 daily exhausted", { status: 429, body: "Rate limit reached for requests per day (RPD): Limit 1000" }, { kind: "daily-exhausted", skip: "key", cooldown: "daily", penalty: 3, learn: true }],
    ["429 free models per day", { status: 429, body: "Rate limit exceeded: free-models-per-day" }, { kind: "daily-exhausted", cooldown: "daily" }],
    ["429 transient", { status: 429, body: "Too many requests, slow down" }, { kind: "rate-limited", skip: "key", cooldown: "transient", penalty: 3, learn: true }],
    ["500 server error", { status: 500, body: "boom" }, { kind: "server-error", skip: "provider", cooldown: "server", penalty: 1, learn: false }],
    ["503", { status: 503 }, { kind: "server-error", skip: "provider", cooldown: "server" }],
    ["timeout", { status: "timeout" }, { kind: "timeout", skip: "provider", cooldown: "server", penalty: 1 }],
    ["transport", { status: "transport" }, { kind: "timeout", skip: "provider", cooldown: "server" }],
    ["empty completion", { status: "empty" }, { kind: "empty-completion", skip: "key", cooldown: null, penalty: 0 }],
    ["context too large", { status: 400, body: "This model's maximum context length is 8192 tokens" }, { kind: "context-too-large", skip: "model", cooldown: null, penalty: 0, learn: true }],
    ["413 with a rate window", { status: 413, body: "Request too large on tokens per minute (TPM): Limit 30000, Requested 33476" }, { kind: "rate-limited", skip: "key", cooldown: "transient", penalty: 3, learn: true }],
    ["413 plain", { status: 413, body: "payload too large" }, { kind: "context-too-large", skip: "model", learn: true }],
    ["response_format ignored", { status: "response_format" }, { kind: "response-format-ignored", skip: "model", cooldown: null, penalty: 0, learn: false }],
    ["404 unknown model", { status: 404 }, { kind: "model-not-found", skip: "model" }],
    ["400 bad request", { status: 400, body: "messages must not be empty" }, { kind: "client-error", skip: "none", cooldown: null, retryable: false }],
  ];
  it.each(rows)("%s", (_name, failure, want) => {
    expect(classify.classifyFailure(failure)).toMatchObject(want);
  });
  it("every failure that rests something maps to a cooldown reason the ladder understands", () => {
    for (const [, f] of rows) {
      const c = classify.classifyFailure(f);
      if (c.cooldown) expect(cd.cooldownDecision({ reason: c.cooldown, countersHealthy: false }).durationMs).toBeGreaterThan(0);
    }
  });
});
