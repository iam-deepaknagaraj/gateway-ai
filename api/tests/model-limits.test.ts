import { describe, expect, it } from "vitest";
import { shortOfTokens, type ModelLimit } from "../src/gateway/model-limits.js";

const limit = (x: Partial<ModelLimit>) => ({ tokLimit: null, tokRemaining: null, tokResetAt: null, ...x }) as ModelLimit;

describe("token allowances", () => {
  it("skips a model whose own figures say the request can't go through", () => {
    const soon = new Date(Date.now() + 30_000);
    expect(shortOfTokens(undefined, 50_000)).toBe(false);
    expect(shortOfTokens(limit({ tokLimit: 8000 }), 50_000)).toBe(true);
    expect(shortOfTokens(limit({ tokLimit: 100_000, tokRemaining: 2000, tokResetAt: soon }), 50_000)).toBe(true);
    expect(shortOfTokens(limit({ tokLimit: 100_000, tokRemaining: 2000, tokResetAt: new Date(Date.now() - 1) }), 50_000)).toBe(false);
  });
});
