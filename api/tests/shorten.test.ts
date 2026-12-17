import { describe, expect, it } from "vitest";
import { isSmall, strength } from "../src/gateway/route-planner.js";
import { dropRepeats, shortenToolOutput } from "../src/gateway/shorten.js";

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

describe("repeated tool results", () => {
  const msgs = (texts: string[]) => ({ messages: [{ role: "user", content: "go" }, ...texts.map((content) => ({ role: "tool", content }))] });
  const contents = (b: Record<string, unknown>) => (b.messages as { content: string }[]).slice(1).map((m) => (m.content.startsWith("[Same result") ? "pointer" : m.content.length > 400 ? "full" : "short"));
  const file = "f".repeat(2000);

  it("replaces an older copy of an identical result and keeps the first and the newest", () => {
    const texts = [file, "a".repeat(500), file, "b".repeat(500), "c".repeat(500), "d".repeat(500), "e".repeat(500), file, "g".repeat(500), "h".repeat(500), "i".repeat(500), "j".repeat(500)];
    const { body, savedTokens } = dropRepeats(msgs(texts));
    expect(contents(body).slice(0, 3)).toEqual(["full", "full", "pointer"]);
    expect(contents(body).slice(-4)).toEqual(["full", "full", "full", "full"]);
    expect(savedTokens).toBeGreaterThan(300);
  });

  it("leaves short results, unique results and short conversations alone", () => {
    const few = msgs([file, file]);
    expect(dropRepeats(few)).toEqual({ body: few, savedTokens: 0 });
    const unique = msgs(Array.from({ length: 12 }, (_, i) => `${i}`.repeat(2000)));
    expect(dropRepeats(unique)).toEqual({ body: unique, savedTokens: 0 });
    const small = msgs(Array.from({ length: 12 }, () => "ok"));
    expect(dropRepeats(small)).toEqual({ body: small, savedTokens: 0 });
  });
});

describe("small models", () => {
  it("are told apart by whole words", () => {
    expect(["poolside/laguna-xs-2.1", "gpt-4o-mini", "llama-3.1-8b-instant"].map(isSmall)).toEqual([true, true, true]);
    expect(["gemini-3-pro", "nemotron-3-ultra-550b", "qwen3-coder-480b"].map(isSmall)).toEqual([false, false, false]);
    expect(strength("gemini-3-pro")).toBeGreaterThan(strength("laguna-xs-2.1"));
  });
});
