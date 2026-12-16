import { describe, expect, it } from "vitest";
import { isSmall, strength } from "../src/gateway/route-planner.js";
import { shortenToolOutput } from "../src/gateway/shorten.js";

const long = "x".repeat(10_000);
const convo = (results: number) => ({ messages: [{ role: "user", content: long }, ...Array.from({ length: results }, () => ({ role: "tool", content: long }))] });
const lengths = (body: Record<string, unknown>) => (body.messages as { content: string }[]).slice(1).map((m) => (m.content.length < 3000 ? "short" : "full"));

describe("shortening old tool output", () => {
  it("leaves short conversations alone", () => {
    const body = convo(7);
    expect(shortenToolOutput(body)).toEqual({ body, savedTokens: 0 });
  });

  it("shortens only older results, keeping the newest and the user's words", () => {
    const { body, savedTokens } = shortenToolOutput(convo(9));
    expect(lengths(body)).toEqual(["short", "short", "short", "short", "full", "full", "full", "full", "full"]);
    expect((body.messages as { content: string }[])[0].content).toBe(long);
    expect(savedTokens).toBeGreaterThan(7000);
  });
});

describe("small models", () => {
  it("are told apart by whole words", () => {
    expect(["poolside/laguna-xs-2.1", "gpt-4o-mini", "llama-3.1-8b-instant"].map(isSmall)).toEqual([true, true, true]);
    expect(["gemini-3-pro", "nemotron-3-ultra-550b", "qwen3-coder-480b"].map(isSmall)).toEqual([false, false, false]);
    expect(strength("gemini-3-pro")).toBeGreaterThan(strength("laguna-xs-2.1"));
  });
});
