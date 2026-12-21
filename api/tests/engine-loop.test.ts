import { afterEach, describe, expect, it, vi } from "vitest";
import { AttemptLoop, DEFAULT_BUDGET_MS, MAX_ATTEMPTS, formatDetail, formatTrail, outcomeOf, summarizeExhaustion, type Hop } from "../src/gateway/engine/loop.js";
import { degradedConfig, degradationStatus, healthOf, isDegraded, resetDegradation, updateDegradation } from "../src/gateway/engine/degraded.js";

describe("attempt loop", () => {
  it("allows 20 attempts and no more", () => {
    const l = new AttemptLoop({ startedAt: 0 });
    expect(MAX_ATTEMPTS).toBe(20);
    expect(l.next(19, 0)).toEqual({ stop: false });
    expect(l.next(20, 0)).toEqual({ stop: true, reason: "attempts" });
  });
  it("stops starting attempts after the time budget, but attempts 0 and 1 always run", () => {
    const l = new AttemptLoop({ startedAt: 0, budgetMs: 45_000 });
    expect(DEFAULT_BUDGET_MS).toBe(45_000);
    expect(l.next(0, 999_999)).toEqual({ stop: false });
    expect(l.next(1, 999_999)).toEqual({ stop: false }); // the first retry is always allowed
    expect(l.next(2, 44_999)).toEqual({ stop: false });
    expect(l.next(2, 45_000)).toEqual({ stop: true, reason: "budget" });
    expect(l.remaining(40_000)).toBe(5000);
    expect(l.remaining(99_000)).toBe(0);
  });
  it("a budget of 0 switches the budget off", () => {
    const l = new AttemptLoop({ startedAt: 0, budgetMs: 0 });
    expect(l.next(10, 9e9)).toEqual({ stop: false });
    expect(l.remaining(1)).toBe(Infinity);
  });
  it("the circuit breaker trips after N failures in a row and a success resets it; 0 = off", () => {
    const l = new AttemptLoop({ startedAt: 0, maxConsecutiveFails: 3 });
    l.failed();
    l.failed();
    expect(l.next(2, 0)).toEqual({ stop: false });
    l.failed();
    expect(l.next(3, 0)).toEqual({ stop: true, reason: "breaker" });
    l.succeeded();
    expect(l.next(3, 0)).toEqual({ stop: false });
    const off = new AttemptLoop({ startedAt: 0 });
    for (let i = 0; i < 50; i++) off.failed();
    expect(off.next(5, 0)).toEqual({ stop: false });
  });
});

describe("trail and exhaustion messages", () => {
  const hops: Hop[] = [
    { provider: "groq", model: "llama-70b", key: 2, outcome: "rate_limited", startMs: 0, durationMs: 1205, message: "429 Quota exceeded for sk-abcdefghijklmnop12345 today" },
    { provider: "google", model: "gemini-pro", key: 1, outcome: "upstream_error", startMs: 1205, durationMs: 3450, message: "503 Service unavailable" },
  ];
  it("names each hop and its outcome", () => {
    expect(formatTrail(hops)).toBe("groq/llama-70b key2=rate_limited, google/gemini-pro key1=upstream_error");
  });
  it("the detail adds timings, redacts anything key-like, and keeps within its limits", () => {
    const d = formatDetail(hops);
    expect(d).toContain("t=0+1205ms");
    expect(d).toContain("t=1205+3450ms");
    expect(d).not.toContain("abcdefghijklmnop12345");
    expect(d).toContain("[redacted]");
    const many = Array.from({ length: 14 }, (_, i) => ({ ...hops[0]!, key: i, message: "x".repeat(500) }));
    const long = formatDetail(many);
    expect(long.length).toBeLessThanOrEqual(2048);
    expect(long).toMatch(/\+4 more$|\+4 more/);
    expect(formatDetail(Array.from({ length: 14 }, (_, i) => ({ ...hops[0]!, key: i, message: undefined }))).endsWith("; +4 more")).toBe(true);
  });
  it("only prints characters that are safe in a header", () => {
    expect(formatTrail([{ ...hops[0]!, model: "mödel\nx" }])).not.toMatch(/[\n\u00f6]/);
  });
  it("classifies a status into the word shown in the trail", () => {
    expect(outcomeOf(429)).toBe("rate_limited");
    expect(outcomeOf(504)).toBe("timeout");
    expect(outcomeOf("transport")).toBe("timeout");
    expect(outcomeOf(502)).toBe("upstream_error");
    expect(outcomeOf(401)).toBe("auth");
    expect(outcomeOf(402)).toBe("payment");
    expect(outcomeOf(403)).toBe("forbidden");
    expect(outcomeOf("empty")).toBe("empty");
    expect(outcomeOf(400)).toBe("skipped");
  });
  it("summarises exhaustion without naming a provider or a key", () => {
    const msg = summarizeExhaustion([
      { provider: "a", model: "m", reason: "cooldown", retryInMs: 120_000 },
      { provider: "b", model: "m", reason: "rpd", retryInMs: 600_000 },
      { provider: "c", model: "m", reason: "provider_cap" },
      { provider: "d", model: "m", reason: "no_key" },
      { provider: "e", model: "m", reason: "no_key" },
    ]);
    expect(msg).toBe("All models exhausted: 5 routes checked (3 rate-limited or on cooldown, 2 no usable key configured). Add more API keys or wait for rate limits to reset. Soonest reset ~2m.");
    expect(msg).not.toMatch(/key\d|sk-/);
    expect(summarizeExhaustion([{ provider: "a", model: "m", reason: "tpm", retryInMs: 30_000 }], { timedOut: true, budgetMs: 45_000 })).toContain("(stopped early: retry time budget 45s exceeded)");
    expect(summarizeExhaustion([])).toContain("0 routes checked");
  });
});

describe("degraded mode", () => {
  afterEach(() => {
    resetDegradation();
    vi.restoreAllMocks();
  });
  const cfg = degradedConfig({} as NodeJS.ProcessEnv);
  it("has the documented defaults and can be tuned", () => {
    expect(cfg).toEqual({ healthyRatio: 0.5, minProviders: 3, entryGraceMs: 60_000, exitGraceMs: 120_000 });
    expect(degradedConfig({ DEGRADED_HEALTHY_RATIO: "0.8", DEGRADED_ENTRY_GRACE_MS: "10" } as NodeJS.ProcessEnv)).toMatchObject({ healthyRatio: 0.8, entryGraceMs: 10 });
    expect(degradedConfig({ DEGRADED_MIN_PROVIDERS: "x" } as NodeJS.ProcessEnv).minProviders).toBe(3);
    expect(healthOf(0, 0).ratio).toBe(1);
  });
  it("enters after a minute below the threshold, and leaves after two minutes above it", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const bad = healthOf(1, 4);
    const good = healthOf(4, 4);
    updateDegradation(bad, 0, cfg);
    expect(isDegraded()).toBe(false);
    updateDegradation(bad, 59_000, cfg);
    expect(isDegraded()).toBe(false);
    updateDegradation(bad, 60_000, cfg);
    expect(isDegraded()).toBe(true);
    expect(degradationStatus()).toMatchObject({ state: "degraded", degradedAt: 60_000, healthyProviders: 1, totalProviders: 4 });
    updateDegradation(good, 61_000, cfg);
    updateDegradation(good, 150_000, cfg);
    expect(isDegraded()).toBe(true); // not yet two minutes
    updateDegradation(good, 181_000, cfg);
    expect(isDegraded()).toBe(false);
  });
  it("a brief dip does not count, and a relapse while recovering restarts the wait", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    updateDegradation(healthOf(1, 4), 0, cfg);
    updateDegradation(healthOf(4, 4), 30_000, cfg); // recovered before the minute
    updateDegradation(healthOf(1, 4), 70_000, cfg);
    expect(isDegraded()).toBe(false);
    updateDegradation(healthOf(1, 4), 130_000, cfg);
    expect(isDegraded()).toBe(true);
    updateDegradation(healthOf(4, 4), 200_000, cfg);
    updateDegradation(healthOf(1, 4), 250_000, cfg); // relapse
    updateDegradation(healthOf(4, 4), 260_000, cfg);
    updateDegradation(healthOf(4, 4), 370_000, cfg); // only 110 s since the relapse ended
    expect(isDegraded()).toBe(true);
    updateDegradation(healthOf(4, 4), 380_000, cfg);
    expect(isDegraded()).toBe(false);
  });
  it("never flaps with fewer than three providers", () => {
    updateDegradation(healthOf(0, 2), 0, cfg);
    updateDegradation(healthOf(0, 2), 10 * 60_000, cfg);
    expect(isDegraded()).toBe(false);
  });
});
