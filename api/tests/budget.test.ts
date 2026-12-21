import { describe, expect, it } from "vitest";
import { BUDGET_INPUT_ERROR, effectiveMonthlyBudget, monthlyBudgetScore, normalizeBudgetInput, parseBudget } from "../src/lib/budget.js";

describe("parseBudget", () => {
  it("reads a plain monthly label, and takes the upper end of a range", () => {
    expect(parseBudget("~120M")).toBe(120_000_000);
    expect(parseBudget("~50-100M")).toBe(100_000_000);
    expect(parseBudget("~500K")).toBe(500_000);
    expect(parseBudget("~1-2M")).toBe(2_000_000);
  });
  it("multiplies a daily allowance by 30", () => {
    expect(parseBudget("free · 500K tokens/day")).toBe(15_000_000);
    expect(parseBudget("free · 1M tokens/24h")).toBe(30_000_000);
    expect(parseBudget("free · 20k tok/day")).toBe(600_000);
  });
  it("does not treat a monthly figure that mentions a daily one as daily", () => {
    expect(parseBudget("~120M/mo, 1M/day max")).toBe(120_000_000);
  });
  it("gives 0 for requests, rates, credits and empty labels", () => {
    expect(parseBudget("free · 14.4K rpd")).toBe(0);
    expect(parseBudget("1K calls/mo shared")).toBe(0);
    expect(parseBudget("free · 40 RPM")).toBe(0);
    expect(parseBudget("credits-based")).toBe(0);
    expect(parseBudget("promo (trial)")).toBe(0);
    expect(parseBudget("")).toBe(0);
    expect(parseBudget(null)).toBe(0);
  });
  it("ignores a side note in brackets", () => {
    expect(parseBudget("~2M (60-100/hr)")).toBe(2_000_000);
  });
});

describe("effectiveMonthlyBudget", () => {
  it("prefers the label, then the daily token limit times 30, then 0", () => {
    expect(effectiveMonthlyBudget({ monthlyTokenBudget: "~6M", tpd: 200_000 })).toBe(6_000_000);
    expect(effectiveMonthlyBudget({ monthlyTokenBudget: "", tpd: 200_000 })).toBe(6_000_000);
    expect(effectiveMonthlyBudget({ monthlyTokenBudget: "credits-based", tpd: null })).toBe(0);
    expect(effectiveMonthlyBudget({})).toBe(0);
  });
});

describe("normalizeBudgetInput", () => {
  it("turns a plain number into the K/M form", () => {
    expect(normalizeBudgetInput("30000000")).toBe("30M");
    expect(normalizeBudgetInput("30,000,000")).toBe("30M");
    expect(normalizeBudgetInput("500000")).toBe("500K");
  });
  it("keeps text that already parses, blanks stay blank, and rejects what is not a token budget", () => {
    expect(normalizeBudgetInput("500K/day")).toBe("500K/day");
    expect(normalizeBudgetInput("  ")).toBe("");
    expect(normalizeBudgetInput("40 RPM")).toBeNull();
    expect(normalizeBudgetInput("0")).toBeNull();
    expect(BUDGET_INPUT_ERROR).toContain("30M");
  });
});

describe("monthlyBudgetScore", () => {
  it("uses the daily token limit first, and ranks unlimited above any number", () => {
    expect(monthlyBudgetScore({ monthlyTokenBudget: "~1M", tpd: 100_000 })).toBe(3_000_000);
    expect(monthlyBudgetScore({ monthlyTokenBudget: "unlimited" })).toBe(Infinity);
    expect(monthlyBudgetScore({ monthlyTokenBudget: "~6M" })).toBe(6_000_000);
    expect(monthlyBudgetScore({})).toBe(0);
  });
});
