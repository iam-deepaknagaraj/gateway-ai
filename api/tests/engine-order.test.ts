import { describe, expect, it } from "vitest";
import { orderBandit, orderKeys, scoreModels, type Entry } from "../src/gateway/engine/order.js";
import { seeded } from "../src/gateway/engine/scoring.js";
import { aggregateModel, type KeyStats } from "../src/gateway/engine/stats.js";

const st = (accountId: number, successes: number, failures: number, extra: Partial<KeyStats> = {}): KeyStats => ({ accountId, model: "m", successes, failures, keyFailures: 0, samples: Math.round(successes + failures), tokPerSec: 50, ttfbMs: 800, ...extra });
const e = (id: string, o: Partial<Entry> = {}): Entry => ({ id, providerId: 1, model: id, accountId: 1, position: 0, tier: "Large", rank: 5, stats: st(1, 50, 1), ...o });
const ids = (r: { ordered: Entry[] }) => r.ordered.map((x) => x.id);

describe("ordering models", () => {
  it("balanced prefers a reliable model, smartest a stronger one, fastest a quicker one", () => {
    const strong = e("strong", { tier: "Frontier", rank: 1, stats: st(1, 20, 6, { tokPerSec: 20, ttfbMs: 3000 }) });
    const quick = e("quick", { tier: "Small", rank: 50, stats: st(2, 40, 2, { tokPerSec: 200, ttfbMs: 300 }), accountId: 2 });
    const steady = e("steady", { tier: "Medium", rank: 10, stats: st(3, 400, 1, { tokPerSec: 60, ttfbMs: 1500 }), accountId: 3 });
    const pool = [strong, quick, steady];
    const run = (strategy: any) => ids(orderBandit(pool, { strategy, rng: seeded(3), degraded: true }));
    expect(run("smartest")[0]).toBe("strong");
    expect(run("fastest")[0]).toBe("quick");
    expect(run("reliable")[0]).toBe("steady");
  });
  it("custom weights are honoured", () => {
    const a = e("a", { tier: "Frontier", rank: 1, stats: st(1, 5, 5, { tokPerSec: 5, ttfbMs: 4000 }) });
    const b = e("b", { tier: "Small", rank: 90, stats: st(2, 99, 1, { tokPerSec: 300, ttfbMs: 300 }), accountId: 2 });
    expect(ids(orderBandit([a, b], { strategy: "custom", weights: { rel: 0, speed: 0, intel: 1 }, degraded: true }))[0]).toBe("a");
    expect(ids(orderBandit([a, b], { strategy: "custom", weights: { rel: 1, speed: 0, intel: 0 }, degraded: true }))[0]).toBe("b");
  });
  it("priority keeps the user's order, and decision uses the preset it is given", () => {
    const x = e("x", { position: 2 });
    const y = e("y", { position: 0, stats: st(2, 0, 30), accountId: 2 }); // a poor record, but the user put it first
    expect(ids(orderBandit([x, y], { strategy: "priority", rng: seeded(1) }))).toEqual(["y", "x"]);
    const q = e("q", { tier: "Small", rank: 80, stats: st(3, 40, 2, { tokPerSec: 300, ttfbMs: 300 }), accountId: 3 });
    const s2 = e("s2", { tier: "Frontier", rank: 1, stats: st(4, 40, 2, { tokPerSec: 10, ttfbMs: 4500 }), accountId: 4 });
    expect(ids(orderBandit([q, s2], { strategy: "decision", decisionPreset: "fastest", degraded: true }))[0]).toBe("q");
    expect(ids(orderBandit([q, s2], { strategy: "decision", decisionPreset: "smartest", degraded: true }))[0]).toBe("s2");
  });
  it("a model close to its limit is dimmed but a model that is far ahead stays ahead", () => {
    const top = e("top", { tier: "Frontier", rank: 1, windowUsed: 0.5 });
    const alt = e("alt", { tier: "Small", rank: 80, stats: st(2, 10, 5), accountId: 2 });
    expect(ids(orderBandit([top, alt], { strategy: "balanced", degraded: true }))[0]).toBe("top");
    const nearly = { ...top, windowUsed: 0.99 };
    expect(ids(orderBandit([nearly, alt], { strategy: "balanced", degraded: true }))[0]).toBe("alt");
    const lowMonth = { ...top, monthlyRemaining: 0.01 };
    expect(ids(orderBandit([lowMonth, alt], { strategy: "balanced", degraded: true }))[0]).toBe("alt");
  });
  it("a penalty from rate limiting sends a model down, and an override of 0 removes its score", () => {
    const a = e("a");
    const b = e("b", { accountId: 2, stats: st(2, 50, 1) });
    expect(ids(orderBandit([{ ...a, penalty: 10 }, b], { strategy: "balanced", degraded: true }))[0]).toBe("b");
    expect(ids(orderBandit([{ ...a, override: 2 }, b], { strategy: "balanced", degraded: true }))[0]).toBe("a");
    expect(ids(orderBandit([{ ...a, override: 0 }, b], { strategy: "balanced", degraded: true }))[0]).toBe("b");
  });
  it("match_tier is the outer sort key: an exact match goes first whatever the scores say", () => {
    const strong = e("strong", { tier: "Frontier", rank: 1 });
    const weak = e("weak", { tier: "Small", rank: 99, stats: st(2, 0, 20), accountId: 2, matchTier: 1 });
    expect(ids(orderBandit([strong, weak], { strategy: "smartest", degraded: true }))).toEqual(["weak", "strong"]);
  });
  it("sampling gives a model with a short record a chance, but a proven one wins most of the time; degraded mode never rolls dice", () => {
    const proven = e("proven", { stats: st(1, 30, 3, { tokPerSec: null, ttfbMs: null }), tier: "Large", rank: 5 }); // same neutral speed as the unknown one, so only reliability differs
    const fresh = e("fresh", { accountId: 2, stats: null, tier: "Large", rank: 5 });
    let provenFirst = 0;
    const rng = seeded(11);
    for (let i = 0; i < 400; i++) if (ids(orderBandit([proven, fresh], { strategy: "balanced", rng }))[0] === "proven") provenFirst++;
    expect(provenFirst).toBeGreaterThan(240);
    expect(provenFirst).toBeLessThan(400);
    const firsts = new Set(Array.from({ length: 50 }, (_, i) => ids(orderBandit([proven, fresh], { strategy: "balanced", rng: seeded(i), degraded: true }))[0]));
    expect(firsts.size).toBe(1);
  });
  it("exploring (opt in) sometimes tries a model with almost no history first", () => {
    const proven = e("proven", { stats: st(1, 300, 0) });
    const fresh = e("fresh", { accountId: 2, stats: st(2, 1, 0) });
    const rng = seeded(5);
    let freshFirst = 0;
    for (let i = 0; i < 1000; i++) if (ids(orderBandit([proven, fresh], { strategy: "reliable", rng, explore: true }))[0] === "fresh") freshFirst++;
    const rng2 = seeded(5);
    let without = 0;
    for (let i = 0; i < 1000; i++) if (ids(orderBandit([proven, fresh], { strategy: "reliable", rng: rng2 }))[0] === "fresh") without++;
    expect(freshFirst).toBeGreaterThan(without + 40);
    const degraded = Array.from({ length: 200 }, (_, i) => ids(orderBandit([proven, fresh], { strategy: "reliable", rng: seeded(i), explore: true, degraded: true }))[0]);
    expect(new Set(degraded).size).toBe(1);
  });
  it("is empty for no entries, and scores report why", () => {
    expect(orderBandit([], { strategy: "balanced" })).toEqual({ ordered: [], scores: [] });
    const r = orderBandit([e("a"), e("b", { accountId: 2 })], { strategy: "balanced", degraded: true });
    expect(r.scores).toHaveLength(2);
    expect(r.scores[0]!.score).toBeGreaterThanOrEqual(r.scores[1]!.score);
  });
  it("two keys of one model stay together, each model's keys following it", () => {
    const k1 = e("m1", { accountId: 1 });
    const k2 = e("m1", { accountId: 2, stats: st(2, 50, 1) });
    const other = e("m2", { accountId: 3, stats: st(3, 5, 5), tier: "Small", rank: 80 });
    const r = orderBandit([other, k1, k2], { strategy: "balanced", degraded: true });
    expect(r.ordered.map((x) => `${x.model}:${x.accountId}`).slice(0, 2).every((s) => s.startsWith("m1"))).toBe(true);
    expect(r.ordered).toHaveLength(3);
  });
});

describe("choosing a key inside a model", () => {
  const k = (accountId: number, o: Partial<Entry> = {}) => e("m", { accountId, ...o });
  it("round-robin takes turns", () => {
    const keys = [k(1), k(2), k(3)];
    const first = (cursor: number) => orderKeys(keys, { strategy: "balanced", keySelection: "round-robin", cursor })[0]!.accountId;
    expect([0, 1, 2, 3].map(first)).toEqual([1, 2, 3, 1]);
  });
  it("auto takes turns when there is one key or no record, and prefers the key with the better record otherwise", () => {
    expect(orderKeys([k(1)], { strategy: "balanced" })).toHaveLength(1);
    const noData = [k(1, { stats: null }), k(2, { stats: null })];
    expect(orderKeys(noData, { strategy: "balanced", cursor: 1 })[0]!.accountId).toBe(2);
    const good = k(1, { stats: st(1, 200, 1, { tokPerSec: 100 }) });
    const bad = k(2, { stats: st(2, 5, 60, { tokPerSec: 5 }) });
    let goodFirst = 0;
    const rng = seeded(9);
    for (let i = 0; i < 200; i++) if (orderKeys([bad, good], { strategy: "balanced", rng })[0]!.accountId === 1) goodFirst++;
    expect(goodFirst).toBeGreaterThan(190);
    expect(orderKeys([bad, good], { strategy: "balanced", degraded: true })[0]!.accountId).toBe(1);
  });
  it("a key that keeps being refused (401/402/403) loses to a clean one", () => {
    const refused = k(1, { stats: st(1, 10, 0, { keyFailures: 40 }) });
    const clean = k(2, { stats: st(2, 10, 0) });
    expect(orderKeys([refused, clean], { strategy: "balanced", degraded: true })[0]!.accountId).toBe(2);
  });
  it("least-remaining prefers the key with the most left, treats unknown as 0.5, and ignores shared pools", () => {
    const a = k(1, { monthlyRemaining: 0.9 });
    const b = k(2, { monthlyRemaining: 0.2 });
    const c = k(3, { monthlyRemaining: null });
    expect(orderKeys([b, c, a], { strategy: "balanced", keySelection: "least-remaining" }).map((x) => x.accountId)).toEqual([1, 3, 2]);
    const s1 = k(1, { sharedPool: true, monthlyRemaining: 0.99 });
    const s2 = k(2, { sharedPool: true, monthlyRemaining: 0.01 });
    expect(orderKeys([s2, s1], { strategy: "balanced", keySelection: "least-remaining" }).map((x) => x.accountId)).toEqual([1, 2]); // equal, so by key id
    const hot = k(1, { windowUsed: 0.95, monthlyRemaining: 0.9 });
    expect(orderKeys([hot, k(2, { monthlyRemaining: 0.5 })], { strategy: "balanced", keySelection: "least-remaining" })[0]!.accountId).toBe(2);
  });
});

describe("model statistics", () => {
  it("adds keys together, leaves key-only failures out, and averages speed by samples", () => {
    const a = st(1, 10, 2, { tokPerSec: 100, ttfbMs: 500, samples: 12, keyFailures: 9 });
    const b = st(2, 30, 0, { tokPerSec: 20, ttfbMs: 1500, samples: 30 });
    const g = aggregateModel([a, b]);
    expect(g.successes).toBe(40);
    expect(g.failures).toBe(2);
    expect(g.tokPerSec).toBeCloseTo((100 * 12 + 20 * 30) / 42, 8);
    expect(g.ttfbMs).toBeCloseTo((500 * 12 + 1500 * 30) / 42, 8);
    expect(aggregateModel([])).toEqual({ successes: 0, failures: 0, samples: 0, tokPerSec: null, ttfbMs: null });
  });
  it("scoreModels returns one score per model", () => {
    expect(scoreModels([e("a"), e("a", { accountId: 2 }), e("b", { accountId: 3 })], { strategy: "balanced", degraded: true }).size).toBe(2);
  });
});
