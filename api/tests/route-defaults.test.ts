import { describe, expect, it } from "vitest";
import { applyRouteDefaults, CONCISE_NOTE } from "../src/gateway/route-defaults.js";
import { judgeOrder, type Candidate } from "../src/gateway/route-planner.js";
import { dropRepeats, shortenToolOutput, shortenTools } from "../src/gateway/shorten.js";

const base = { model: "coding", messages: [{ role: "user", content: "hi" }] };

describe("route answer defaults", () => {
  it("changes nothing when the route sets nothing", () => {
    expect(applyRouteDefaults(base, null)).toBe(base);
    expect(applyRouteDefaults(base, { maxTokens: null, concise: false })).toBe(base);
  });

  it("caps the answer only when the request set no cap of its own", () => {
    expect(applyRouteDefaults(base, { maxTokens: 800, concise: false })).toMatchObject({ max_tokens: 800 });
    expect(applyRouteDefaults({ ...base, max_tokens: 50 }, { maxTokens: 800, concise: false })).toMatchObject({ max_tokens: 50 });
    const own = applyRouteDefaults({ ...base, max_completion_tokens: 70 }, { maxTokens: 800, concise: false });
    expect(own).not.toHaveProperty("max_tokens");
  });

  it("adds the brevity note once, to an existing system message or as a new one", () => {
    const withNew = applyRouteDefaults(base, { maxTokens: null, concise: true }) as typeof base;
    expect(withNew.messages[0]).toEqual({ role: "system", content: CONCISE_NOTE });
    expect(withNew.messages).toHaveLength(2);

    const sys = { messages: [{ role: "system", content: "Be kind." }, { role: "user", content: "hi" }] };
    const once = applyRouteDefaults(sys, { maxTokens: null, concise: true }) as typeof sys;
    expect(once.messages[0].content).toBe(`Be kind.\n\n${CONCISE_NOTE}`);
    expect((applyRouteDefaults(once, { maxTokens: null, concise: true }) as typeof sys).messages[0].content).toBe(once.messages[0].content);
  });
});

describe("prompt prefix stays stable between steps", () => {
  // An agent resends everything each step. Providers can only reuse their cached copy of the start of the prompt if that
  // start is byte for byte the same, so a step must not rewrite earlier messages except when the older-results boundary moves.
  const file = (i: number) => `file ${i} `.repeat(900);
  const tool = { type: "function", function: { name: "read", description: "Reads a file. ".repeat(80), parameters: { type: "object", properties: { path: { type: "string", description: "x ".repeat(300) } } } } };
  const prep = (body: Record<string, unknown>) => {
    let b = body;
    for (const step of [dropRepeats, shortenToolOutput, shortenTools]) b = step(b).body;
    return b;
  };
  const convo = (results: number) => ({
    tools: [tool],
    messages: [
      { role: "system", content: "You are a coding agent." },
      { role: "user", content: "Fix the bug." },
      ...Array.from({ length: results }, (_, i) => ({ role: "tool", content: file(i % 7) })), // some files are read more than once
    ],
  });
  const firstChange = (a: unknown[], b: unknown[]) => {
    for (let i = 0; i < a.length; i++) if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) return i;
    return -1;
  };

  it("leaves everything already sent unchanged on most steps, and the tool list on every step", () => {
    let stable = 0;
    let steps = 0;
    let prev = prep(convo(8));
    for (let n = 9; n <= 40; n++) {
      const next = prep(convo(n));
      expect(JSON.stringify(next.tools)).toBe(JSON.stringify(prev.tools));
      expect(firstChange(prev.messages as unknown[], next.messages as unknown[])).toBeGreaterThanOrEqual(-1);
      steps++;
      if (firstChange(prev.messages as unknown[], next.messages as unknown[]) === -1) stable++;
      prev = next;
    }
    // older results are rewritten in blocks of four, so three steps out of four must leave the whole earlier prompt alone
    expect(stable / steps).toBeGreaterThanOrEqual(0.7);
  });
});

describe("choosing the AI that updates routes", () => {
  const cand = (model: string, extra: Partial<Candidate> = {}): Candidate => ({ key: `1:${model}`, providerId: 1, providerName: "P", accountId: 1, accountLabel: "a", model, free: true, tested: true, ...extra });

  it("prefers a capable model that answers quickly over the biggest one that thinks for a long time", () => {
    const order = judgeOrder([cand("nvidia/nemotron-3-ultra-550b-a55b:free"), cand("deepseek-r1"), cand("llama-3.3-70b-versatile", { testMs: 700 }), cand("gemini-2.5-flash", { testMs: 600 })]);
    expect(order[0].model).not.toMatch(/ultra|r1/);
  });

  it("puts a model that has passed a test before one that never has", () => {
    expect(judgeOrder([cand("gpt-5", { tested: false }), cand("llama-3.3-70b-versatile", { testMs: 900 })])[0].model).toBe("llama-3.3-70b-versatile");
  });
});

describe("quota-aware ordering", () => {
  const acc = (accountId: number, headroom: number | null, position = accountId) => ({ accountId, position, planKind: "free", used24h: 0, headroom });

  it("puts the account with the most room first, and an account with no limit set counts as fully free", async () => {
    const { orderCandidates } = await import("../src/gateway/strategies.js");
    expect(orderCandidates([acc(1, 0.2), acc(2, 0.9), acc(3, null), acc(4, 0.05)], "quota").map((c) => c.accountId)).toEqual([3, 2, 1, 4]);
  });

  it("keeps the route's order between equals", async () => {
    const { orderCandidates } = await import("../src/gateway/strategies.js");
    expect(orderCandidates([acc(2, 0.5), acc(1, 0.5)], "quota").map((c) => c.accountId)).toEqual([1, 2]);
  });

  it("measures room by the tightest limit", async () => {
    const { headroomOf } = await import("../src/gateway/strategies.js");
    expect(headroomOf({ rpm: 1, rpd: 90, tpd: 0 }, { rpm: 10, rpd: 100, tpd: 1000 })).toBeCloseTo(0.1);
    expect(headroomOf({ rpm: 0, rpd: 0, tpd: 0, spent: 4 }, { rpm: null, rpd: null, tpd: null, budget: 5 })).toBeCloseTo(0.2);
    expect(headroomOf({ rpm: 50, rpd: 0, tpd: 0 }, { rpm: 10, rpd: null, tpd: null })).toBe(0);
    expect(headroomOf({ rpm: 5, rpd: 5, tpd: 5 }, { rpm: null, rpd: null, tpd: null })).toBeNull();
  });
});
