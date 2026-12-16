import { describe, expect, it } from "vitest";
import { cooldownMs, firstReplySeconds, orderCandidates, shouldFallback } from "../src/gateway/strategies.js";

const c = (accountId: number, position: number, planKind = "paid", used24h = 0) => ({ accountId, position, planKind, used24h });
const ids = (l: { accountId: number }[]) => l.map((x) => x.accountId);

describe("strategies", () => {
  const list = [c(3, 1), c(1, 0), c(2, 0)];
  it("priority: by target position then account id", () => expect(ids(orderCandidates(list, "priority"))).toEqual([1, 2, 3]));
  it("round-robin rotates with the cursor", () => {
    expect(ids(orderCandidates(list, "round-robin", 0))).toEqual([1, 2, 3]);
    expect(ids(orderCandidates(list, "round-robin", 1))).toEqual([2, 3, 1]);
    expect(ids(orderCandidates(list, "round-robin", 4))).toEqual([2, 3, 1]);
  });
  it("least-used prefers the quietest account", () =>
    expect(ids(orderCandidates([c(1, 0, "paid", 9), c(2, 0, "paid", 2), c(3, 0, "paid", 5)], "least-used"))).toEqual([2, 3, 1]));
  it("free-first puts free before subscription before paid", () =>
    expect(ids(orderCandidates([c(1, 0, "paid"), c(2, 1, "free"), c(3, 2, "subscription")], "free-first"))).toEqual([2, 3, 1]));
  it("does not mutate input and handles empty", () => {
    const copy = [...list];
    orderCandidates(list, "least-used");
    expect(list).toEqual(copy);
    expect(orderCandidates([], "round-robin", 3)).toEqual([]);
  });
});

describe("fallback rules", () => {
  it("falls back on 429/5xx/auth, not on other client errors", () => {
    for (const s of [429, 500, 502, 503, 401, 403, 408]) expect(shouldFallback(s)).toBe(true);
    for (const s of [400, 404, 422]) expect(shouldFallback(s)).toBe(false);
  });
  it("cooldowns honor Retry-After and clamp", () => {
    expect(cooldownMs(429, "7")).toBe(7000);
    expect(cooldownMs(429, "99999")).toBe(3_600_000);
    expect(cooldownMs(429, null)).toBe(60_000);
    expect(cooldownMs(500)).toBe(30_000);
    expect(cooldownMs(401)).toBe(600_000);
  });
});

describe("model-specific rejections", () => {
  it("moves on for limits and missing models, not for a plain bad request", async () => {
    const { modelRejected } = await import("../src/gateway/strategies.js");
    expect(modelRejected(400, "Invalid 'max_tokens': the AI Horde refuses a token limit below 16")).toBe(true);
    expect(modelRejected(400, "This model's maximum context length is 8192 tokens")).toBe(true);
    expect(modelRejected(404, "")).toBe(true);
    expect(modelRejected(400, "messages: field required")).toBe(false);
    expect(modelRejected(429, "model is busy")).toBe(false); // handled by the normal fallback
  });
});

describe("a prompt that is too big is not a bad key", () => {
  it("recognises it, and leaves real auth errors alone", async () => {
    const { tooBigForProvider } = await import("../src/gateway/strategies.js");
    expect(tooBigForProvider(403, "The workers eligible for this request currently serve prompts of up to 9213 tokens without kudos held upfront.")).toBe(true);
    expect(tooBigForProvider(403, "Invalid API key")).toBe(false);
    expect(tooBigForProvider(401, "token expired")).toBe(false);
  });
});

describe("spreading a route across providers", () => {
  it("takes one per provider first and leaves volunteer pools for last", async () => {
    const { spread } = await import("../src/gateway/route-planner.js");
    const c = (providerId: number, providerName: string, model: string) => ({ providerId, providerName, model });
    const out = spread([c(1, "AI Horde", "h1"), c(2, "A", "a1"), c(2, "A", "a2"), c(2, "A", "a3"), c(3, "B", "b1")], 4);
    expect(out.map((x) => x.model)).toEqual(["a1", "b1", "a2", "a3"]);
    expect(spread([c(1, "AI Horde", "h1"), c(1, "AI Horde", "h2")], 5).map((x) => x.model)).toEqual(["h1", "h2"]);
  });
});

describe("rate-limit reset times", () => {
  it("reads both seconds-from-now and clock times", async () => {
    const { resetMs } = await import("../src/gateway/limits.js");
    expect(resetMs("12")).toBe(12_000);
    const inAMinute = resetMs(String(Math.floor(Date.now() / 1000) + 60))!;
    expect(inAMinute).toBeGreaterThan(55_000);
    expect(inAMinute).toBeLessThanOrEqual(60_000);
  });
});

describe("models that can't use tools", () => {
  it("moves on from the refusal and puts that model last next time", async () => {
    const { modelRejected, toolsRefused, rememberNoTools, preferToolModels } = await import("../src/gateway/strategies.js");
    const msg = '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set';
    expect(modelRejected(400, msg)).toBe(true);
    expect(toolsRefused(msg)).toBe(true);
    expect(toolsRefused("messages: field required")).toBe(false);
    rememberNoTools(9, "translate");
    const c = (upstreamModel: string) => ({ provider: { id: 9 }, upstreamModel });
    expect(preferToolModels([c("translate"), c("coder")]).map((x) => x.upstreamModel)).toEqual(["coder", "translate"]);
  });
});

describe("refusals another model may not make", () => {
  it("moves on from a provider's content screening or an unknown field", async () => {
    const { modelRejected } = await import("../src/gateway/strategies.js");
    expect(modelRejected(422, "input rejected by content safety screening")).toBe(true);
    expect(modelRejected(422, "unknown field: parameter 'messages.134.content.0.image_url.media_type' is not a valid field")).toBe(true);
    expect(modelRejected(400, "messages: field required")).toBe(false);
  });
});

describe("adaptive order", () => {
  const c = (position: number, recent: { total: number; ok: number; avgMs: number | null } | null = null) => ({ accountId: position, position, planKind: "free", used24h: 0, recent });
  const order = (...list: ReturnType<typeof c>[]) => orderCandidates(list, "adaptive").map((x) => x.position);

  it("keeps the route's order until a model's record says otherwise", () => {
    expect(order(c(0), c(1), c(2))).toEqual([0, 1, 2]);
    expect(order(c(0, { total: 20, ok: 19, avgMs: 3000 }), c(1))).toEqual([0, 1]);
    expect(order(c(0, { total: 10, ok: 4, avgMs: 3000 }), c(1), c(2))).toEqual([1, 2, 0]);
    expect(order(c(0, { total: 10, ok: 10, avgMs: 60_000 }), c(1, { total: 10, ok: 10, avgMs: 3000 }))).toEqual([1, 0]);
  });
});

describe("slow models", () => {
  it("are given less time to start a streamed reply, more for a big request", () => {
    expect([firstReplySeconds(true, 200), firstReplySeconds(true, 26_500), firstReplySeconds(true, 200_000), firstReplySeconds(false, 200)]).toEqual([16, 42, 60, 60]);
  });

  it("rests a model that never answered for longer than one that errored", () => {
    expect(cooldownMs(504)).toBe(600_000);
    expect(cooldownMs(502)).toBe(30_000);
  });
});
