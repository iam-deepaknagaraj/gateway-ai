import { describe, expect, it } from "vitest";
import * as s from "../src/gateway/engine/scoring.js";

describe("reliability", () => {
  it("starts from a uniform prior and counts successes and failures", () => {
    expect(s.reliabilityPosterior(0, 0)).toEqual({ alpha: 1, beta: 1 });
    expect(s.reliabilityPosterior(9, 1)).toEqual({ alpha: 10, beta: 2 });
    expect(s.expectedReliability(s.reliabilityPosterior(0, 0))).toBe(0.5);
    expect(s.expectedReliability(s.reliabilityPosterior(9, 1))).toBeCloseTo(10 / 12, 10);
    expect(s.reliabilityPosterior(-5, -5)).toEqual({ alpha: 1, beta: 1 });
  });
  it("halves a result's weight every two days", () => {
    expect(s.decayWeight(0)).toBe(1);
    expect(s.decayWeight(2)).toBeCloseTo(0.5, 10);
    expect(s.decayWeight(4)).toBeCloseTo(0.25, 10);
    expect(s.decayWeight(-1)).toBe(1);
  });
  it("draws from Beta with the right mean and spread, repeatably for one seed", () => {
    const draw = (a: number, b: number, n = 4000) => {
      const rng = s.seeded(42);
      const xs = Array.from({ length: n }, () => s.sampleBeta(a, b, rng));
      const mean = xs.reduce((x, y) => x + y, 0) / n;
      const variance = xs.reduce((x, y) => x + (y - mean) ** 2, 0) / n;
      return { mean, variance, min: Math.min(...xs), max: Math.max(...xs) };
    };
    for (const [a, b] of [[1, 1], [10, 2], [2, 10], [0.5, 0.5], [30, 30]] as const) {
      const r = draw(a, b);
      expect(r.mean).toBeCloseTo(a / (a + b), 1);
      expect(r.variance).toBeCloseTo((a * b) / ((a + b) ** 2 * (a + b + 1)), 1);
      expect(r.min).toBeGreaterThanOrEqual(0);
      expect(r.max).toBeLessThanOrEqual(1);
    }
    expect(s.sampleBeta(5, 5, s.seeded(7))).toBe(s.sampleBeta(5, 5, s.seeded(7)));
    expect(s.sampleBeta(5, 5, s.seeded(7))).not.toBe(s.sampleBeta(5, 5, s.seeded(8)));
  });
  it("a proven model usually beats an unproven one, but not always (that is the exploring)", () => {
    const rng = s.seeded(1);
    let proven = 0;
    for (let i = 0; i < 1000; i++) if (s.sampleBeta(40, 2, rng) > s.sampleBeta(1, 1, rng)) proven++;
    expect(proven).toBeGreaterThan(700);
    expect(proven).toBeLessThan(1000);
  });
});

describe("speed", () => {
  it("is neutral without data, and uses whatever part is known", () => {
    expect(s.speedScore(null)).toBe(0.6);
    expect(s.speedScore({})).toBe(0.6);
    expect(s.speedScore({ tokPerSec: 60 })).toBeCloseTo(1 - Math.exp(-1), 10);
    expect(s.speedScore({ ttfbMs: 300 })).toBe(1);
    expect(s.speedScore({ ttfbMs: 5000 })).toBe(0);
    expect(s.speedScore({ ttfbMs: 9000 })).toBe(0);
    expect(s.speedScore({ ttfbMs: 100 })).toBe(1);
  });
  it("blends throughput 60 and first-token 40, and rises with both", () => {
    expect(s.speedScore({ tokPerSec: 60, ttfbMs: 300 })).toBeCloseTo(0.6 * (1 - Math.exp(-1)) + 0.4, 10);
    expect(s.speedScore({ tokPerSec: 120, ttfbMs: 300 })).toBeGreaterThan(s.speedScore({ tokPerSec: 30, ttfbMs: 300 }));
    expect(s.speedScore({ tokPerSec: 60, ttfbMs: 300 })).toBeGreaterThan(s.speedScore({ tokPerSec: 60, ttfbMs: 3000 }));
    expect(s.speedScore({ tokPerSec: 0, ttfbMs: 5000 })).toBe(0);
  });
});

describe("intelligence", () => {
  it("a higher tier beats a better rank in a lower tier", () => {
    expect(s.intelligenceComposite("Large", 200)).toBeGreaterThan(s.intelligenceComposite("Medium", 1));
    expect(s.intelligenceComposite("Frontier", 900)).toBeGreaterThan(s.intelligenceComposite("Large", 1));
    expect(s.intelligenceComposite("Large", 1)).toBeGreaterThan(s.intelligenceComposite("Large", 2));
    expect(s.intelligenceComposite(null, 1)).toBeLessThan(s.intelligenceComposite("Small", 900));
    expect(s.tierValue("Frontier")).toBe(4);
    expect(s.tierValue(undefined)).toBe(0);
  });
  it("is normalised over the chain: best 1, weakest 0, a lone model neutral", () => {
    const all = [s.intelligenceComposite("Frontier", 1), s.intelligenceComposite("Medium", 5), s.intelligenceComposite("Small", 20)];
    expect(s.intelligenceScore(all[0]!, all)).toBe(1);
    expect(s.intelligenceScore(all[2]!, all)).toBe(0);
    expect(s.intelligenceScore(all[1]!, all)).toBeGreaterThan(0);
    expect(s.intelligenceScore(all[1]!, all)).toBeLessThan(1);
    expect(s.intelligenceScore(5, [5])).toBe(0.5);
    expect(s.intelligenceScore(5, [5, 5])).toBe(0.5);
  });
});

describe("guardrails", () => {
  it("headroom is 1 until 20 % is left, then falls to the 0.1 floor", () => {
    expect(s.headroomFactor(1)).toBe(1);
    expect(s.headroomFactor(0.2)).toBe(1);
    expect(s.headroomFactor(0.1)).toBeCloseTo(0.1 + 0.9 * 0.5, 10);
    expect(s.headroomFactor(0)).toBeCloseTo(0.1, 10);
    expect(s.headroomFactor(-0.5)).toBeCloseTo(0.1, 10);
    expect(s.headroomFactor(null)).toBe(1);
    expect(s.headroomFactor(undefined)).toBe(1);
  });
  it("the window factor ramps on what is left of the tightest window, and null means no limits", () => {
    expect(s.rateWindowHeadroomFactor(null)).toBe(1);
    expect(s.rateWindowHeadroomFactor(0.5)).toBe(1);
    expect(s.rateWindowHeadroomFactor(0.95)).toBeCloseTo(0.1 + 0.9 * (0.05 / 0.2), 10);
    expect(s.rateWindowHeadroomFactor(1)).toBeCloseTo(0.1, 10);
    expect(s.rateWindowHeadroomFactor(3)).toBeCloseTo(0.1, 10);
  });
  it("monthly remaining is null without a budget, and the combined headroom is the binding one", () => {
    expect(s.monthlyRemaining(10, null)).toBeNull();
    expect(s.monthlyRemaining(10, 0)).toBeNull();
    expect(s.monthlyRemaining(250, 1000)).toBe(0.75);
    expect(s.combinedHeadroom(0.8, 0.3)).toBe(0.3);
  });
  it("the rate-limit penalty dims by up to 60 % and heals one point every two minutes", () => {
    expect(s.rateLimitFactor(0)).toBe(1);
    expect(s.rateLimitFactor(5)).toBeCloseTo(0.7, 10);
    expect(s.rateLimitFactor(10)).toBeCloseTo(0.4, 10);
    expect(s.rateLimitFactor(50)).toBeCloseTo(0.4, 10);
    expect(s.rateLimitFactor(-3)).toBe(1);
    expect(s.decayedPenalty(6, 0, 4 * 60_000)).toBe(4);
    expect(s.decayedPenalty(6, 0, 4 * 60_000 - 1)).toBe(5);
    expect(s.decayedPenalty(2, 0, 3_600_000)).toBe(0);
  });
});

describe("strategies and weights", () => {
  it("each preset sums to 1 and matches the table", () => {
    for (const w of Object.values(s.STRATEGY_WEIGHTS)) expect(w.rel + w.speed + w.intel).toBeCloseTo(1, 10);
    expect(s.STRATEGY_WEIGHTS.balanced).toEqual({ rel: 0.5, speed: 0.25, intel: 0.25 });
    expect(s.STRATEGY_WEIGHTS.smartest).toEqual({ rel: 0.35, speed: 0.1, intel: 0.55 });
    expect(s.STRATEGY_WEIGHTS.fastest).toEqual({ rel: 0.35, speed: 0.55, intel: 0.1 });
    expect(s.STRATEGY_WEIGHTS.reliable).toEqual({ rel: 0.7, speed: 0.15, intel: 0.15 });
  });
  it("custom weights are normalised, and all zero falls back to balanced", () => {
    expect(s.normalizeWeights({ reliability: 50, speed: 25, intelligence: 25 })).toEqual({ rel: 0.5, speed: 0.25, intel: 0.25 });
    const w = s.normalizeWeights({ reliability: 2, speed: 2, intelligence: 4 });
    expect(w.rel).toBeCloseTo(0.25, 10);
    expect(w.intel).toBeCloseTo(0.5, 10);
    expect(s.normalizeWeights({ reliability: 0, speed: 0, intelligence: 0 })).toEqual(s.STRATEGY_WEIGHTS.balanced);
    expect(s.normalizeWeights({ reliability: -5, speed: 10, intelligence: 0 })).toEqual({ rel: 0, speed: 1, intel: 0 });
  });
  it("busy hours move 60 % of the speed weight to reliability, for balanced and smartest only", () => {
    const b = s.peakAdjustedWeights(s.STRATEGY_WEIGHTS.balanced, "balanced", true);
    expect(b.rel).toBeCloseTo(0.5 + 0.15, 10);
    expect(b.speed).toBeCloseTo(0.1, 10);
    expect(b.rel + b.speed + b.intel).toBeCloseTo(1, 10);
    expect(s.peakAdjustedWeights(s.STRATEGY_WEIGHTS.smartest, "smartest", true).speed).toBeCloseTo(0.04, 10);
    expect(s.peakAdjustedWeights(s.STRATEGY_WEIGHTS.fastest, "fastest", true)).toEqual(s.STRATEGY_WEIGHTS.fastest);
    expect(s.peakAdjustedWeights(s.STRATEGY_WEIGHTS.balanced, "balanced", false)).toEqual(s.STRATEGY_WEIGHTS.balanced);
  });
  it("knows busy hours, including a window that wraps midnight, in the chosen time zone", () => {
    const at = (h: number) => Date.UTC(2026, 11, 18, h, 30);
    const p = { enabled: true, startHour: 18, endHour: 6, timezone: "UTC" };
    expect(s.isPeakHours(p, at(18))).toBe(true);
    expect(s.isPeakHours(p, at(23))).toBe(true);
    expect(s.isPeakHours(p, at(5))).toBe(true);
    expect(s.isPeakHours(p, at(6))).toBe(false);
    expect(s.isPeakHours(p, at(12))).toBe(false);
    expect(s.isPeakHours({ ...p, enabled: false }, at(20))).toBe(false);
    expect(s.isPeakHours({ enabled: true, startHour: 9, endHour: 17, timezone: "UTC" }, at(12))).toBe(true);
    expect(s.isPeakHours({ enabled: true, startHour: 9, endHour: 17, timezone: "UTC" }, at(17))).toBe(false);
    expect(s.isPeakHours({ enabled: true, startHour: 9, endHour: 17, timezone: "America/Los_Angeles" }, at(17))).toBe(true); // 09:30 in Los Angeles
    expect(s.isPeakHours({ ...p, timezone: "Not/AZone" }, at(20))).toBe(false);
    expect(s.isPeakHours({ ...p, startHour: 5, endHour: 5 }, at(5))).toBe(false);
  });
  it("combines the parts, and the guardrails only dim, they never lift", () => {
    const w = s.STRATEGY_WEIGHTS.balanced;
    const parts = { reliability: 0.8, speed: 0.6, intelligence: 1, headroom: 1, rateLimit: 1 };
    expect(s.combineScore(w, parts)).toBeCloseTo(0.5 * 0.8 + 0.25 * 0.6 + 0.25, 10);
    expect(s.combineScore(w, { ...parts, headroom: 0.5 })).toBeCloseTo(s.combineScore(w, parts) * 0.5, 10);
    expect(s.combineScore(w, { ...parts, headroom: 3, rateLimit: 3 })).toBeCloseTo(s.combineScore(w, parts), 10);
    expect(s.combineScore(w, { ...parts, rateLimit: 0.4 })).toBeCloseTo(s.combineScore(w, parts) * 0.4, 10);
  });
  it("routing overrides are multipliers from 0 to 2, and a bad value is ignored", () => {
    const m = s.parseRoutingOverrides('{"Groq/llama":0.5,"x/y":9,"bad":"no","neg":-3}');
    expect(m.get("groq/llama")).toBe(0.5);
    expect(m.get("x/y")).toBe(2);
    expect(m.get("neg")).toBe(0);
    expect(m.has("bad")).toBe(false);
    expect(s.parseRoutingOverrides("not json").size).toBe(0);
    expect(s.parseRoutingOverrides(undefined).size).toBe(0);
  });
});
