import { describe, expect, it } from "vitest";
import { catalogSchema, modelLimits, providerNote } from "../src/providers/free-limits.js";
import { PRESETS } from "../src/providers/presets.js";

describe("free-tier catalog", () => {
  it("gives a model its own published row, with the page it came from", () => {
    const l = modelLimits("https://api.groq.com/openai/v1", "openai/gpt-oss-120b");
    expect(l).toMatchObject({ rpm: 10, rpd: 100, tpm: 8000, scope: "model" });
    expect(l?.source).toMatch(/^https:\/\//);
  });

  it("falls back to the account-wide limit when a provider only publishes that", () => {
    expect(modelLimits("https://openrouter.ai/api/v1", "any/model:free")).toMatchObject({ rpm: 20, rpd: 50, scope: "account" });
  });

  it("says nothing about models or providers it has no source for", () => {
    expect(modelLimits("https://api.groq.com/openai/v1", "unlisted-model")).toBeNull();
    expect(modelLimits("https://example.com/v1", "x")).toBeNull();
  });

  it("explains providers whose free API access ended, and no longer lists them as free", () => {
    expect(providerNote("https://api.cerebras.ai/v1")?.note).toMatch(/trial/i);
    expect(providerNote("https://api.mistral.ai/v1")?.note).toMatch(/402/);
    expect(providerNote("https://router.huggingface.co/v1")?.note).toMatch(/credit/i);
    expect(providerNote("https://generativelanguage.googleapis.com/v1beta/openai")?.note).toMatch(/AI Studio/);
    for (const id of ["cerebras", "mistral", "huggingface"]) expect(PRESETS.find((p) => p.id === id)?.freeTier).toBeFalsy();
  });

  it("rejects a malformed downloaded catalog", () => {
    expect(catalogSchema.safeParse({ version: 1, updated: "x", providers: [{ match: "a", source: "not a url", checked: "x" }] }).success).toBe(false);
  });
});
