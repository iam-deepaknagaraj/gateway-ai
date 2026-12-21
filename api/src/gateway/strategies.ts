export const STRATEGIES = ["priority", "round-robin", "least-used", "free-first", "fastest", "cheapest", "adaptive", "quota"] as const;
export type Strategy = (typeof STRATEGIES)[number];

export interface Rankable {
  accountId: number;
  position: number; // order of the route target it came from
  planKind: string; // free | subscription | paid
  used24h: number;
  avgMs?: number | null; // average response time of recent successful requests (null = no data yet)
  cost?: number | null; // blended USD per 1M tokens (null = unknown price)
  recent?: { total: number; ok: number; avgMs: number | null } | null; // this model's last few hours
  headroom?: number | null; // 0 to 1: how much of the account's tightest limit is still free (null = no limit set)
}

/**
 * How much room an account has left, as the share of its tightest limit still unused: per minute, per day, tokens per
 * day and the monthly budget. An account with no limit set has nothing to run short of, so it counts as fully free.
 */
export function headroomOf(used: { rpm: number; rpd: number; tpd: number; spent?: number }, limit: { rpm: number | null; rpd: number | null; tpd: number | null; budget?: number | null }): number | null {
  const shares = [
    limit.rpm ? 1 - used.rpm / limit.rpm : null,
    limit.rpd ? 1 - used.rpd / limit.rpd : null,
    limit.tpd ? 1 - used.tpd / limit.tpd : null,
    limit.budget ? 1 - (used.spent ?? 0) / limit.budget : null,
  ].filter((x): x is number => x != null);
  return shares.length ? Math.max(0, Math.min(...shares)) : null;
}

/**
 * The route's order says which model is better; its record says whether that is still worth it. A model nobody has tried
 * keeps its place. Failures count heavily (two extra successes are assumed, so one bad call isn't the whole story), and
 * slowness only starts to count past a few seconds (a model averaging 20 s scores about half).
 */
export function adaptiveScore(rank: number, recent: Rankable["recent"]) {
  const quality = 1 / (1 + 0.2 * rank);
  if (!recent?.total) return quality;
  const reliability = (recent.ok + 2) / (recent.total + 2);
  const speed = 1 / (1 + Math.max(0, (recent.avgMs ?? 0) / 1000 - 6) / 15);
  return quality * reliability ** 2 * speed;
}

/** Known values first (ascending), unknown ones after them in priority order. */
const byKnown = <T extends Rankable>(get: (x: T) => number | null | undefined) => (a: T, b: T) => {
  const x = get(a);
  const y = get(b);
  if (x == null && y == null) return byPriority(a, b);
  if (x == null) return 1;
  if (y == null) return -1;
  return x - y || byPriority(a, b);
};

const planRank = (p: string) => (p === "free" ? 0 : p === "subscription" ? 1 : 2);
const byPriority = <T extends Rankable>(a: T, b: T) => a.position - b.position || a.accountId - b.accountId;

/** Pure: orders candidates for one request. `rrCursor` is the route's request counter. */
export function orderCandidates<T extends Rankable>(list: T[], strategy: Strategy, rrCursor = 0): T[] {
  const base = [...list].sort(byPriority);
  switch (strategy) {
    case "priority":
      return base;
    case "round-robin": {
      if (!base.length) return base;
      const n = rrCursor % base.length;
      return [...base.slice(n), ...base.slice(0, n)];
    }
    case "least-used":
      return base.sort((a, b) => a.used24h - b.used24h || byPriority(a, b));
    case "free-first":
      return base.sort((a, b) => planRank(a.planKind) - planRank(b.planKind) || byPriority(a, b));
    case "fastest":
      return base.sort(byKnown((x) => x.avgMs));
    case "cheapest":
      return base.sort(byKnown((x) => x.cost));
    case "quota":
      // most room first; accounts with no limit set count as fully free; ties keep the route's order
      return base.sort((a, b) => (b.headroom ?? 1) - (a.headroom ?? 1) || byPriority(a, b));
    case "adaptive":
      return base
        .map((c, rank) => ({ c, score: adaptiveScore(rank, c.recent) }))
        .sort((a, b) => b.score - a.score)
        .map((x) => x.c);
  }
}

/**
 * How long a model gets to start answering before the next one is tried. A streamed reply should begin within seconds
 * (longer for a big request); without streaming the whole answer has to fit.
 */
export function firstReplySeconds(stream: boolean, tokens: number, maxOut?: number) {
  if (!stream && maxOut != null && maxOut <= 8) return 10; // a one-word answer (a connection test) that takes longer than this is not working: try the next model
  return stream ? Math.min(60, 15 + Math.ceil(tokens / 1000)) : 60;
}

/** Which upstream outcomes should move on to the next candidate. */
export function shouldFallback(status: number): boolean {
  return status === 429 || status >= 500 || status === 401 || status === 403 || status === 408;
}

/**
 * The model turned this particular request down (a limit it can't meet, a parameter it doesn't support, a model that
 * is gone). Another model in the same route may well accept it. The account is not at fault, so it gets no cooldown.
 * A plain bad request (no such hint) is the caller's mistake and is returned as it is.
 */
export const modelRejected = (status: number, message = "") =>
  // 402: this model needs credit, another (free) one may not
  status === 402 || status === 404 || status === 413 || ((status === 400 || status === 422) && /max_(completion_)?tokens|token limit|context|too (long|large)|model|tool.?(choice|call|use)|function.?call|content.{0,20}(safety|filter|policy|moderation)|safety screening|unknown field|not a valid field|unrecognized|unsupported|not supported|does not support|not available|no longer/i.test(message));

/* Models that have refused a request because it used tools. Remembered until restart, so coding agents don't pay for it twice. */
const noTools = new Set<string>();
export const toolsRefused = (message: string) => /tool.?(choice|call|use)|tools? (is|are)? ?not supported|does not support (tools|function)|function.?calling/i.test(message);
export const rememberNoTools = (providerId: number, model: string) => void noTools.add(`${providerId}:${model}`);
/** For a request with tools, models known to refuse them go to the back (still there if nothing else is left). */
export function preferToolModels<T extends { provider: { id: number }; upstreamModel: string }>(list: T[]): T[] {
  const refused = (c: T) => Number(noTools.has(`${c.provider.id}:${c.upstreamModel}`));
  return [...list].sort((a, b) => refused(a) - refused(b));
}

/** Some providers answer 401/403 for a request that is merely too big for them. That says nothing about the key. */
export const tooBigForProvider = (status: number, message = "") =>
  (status === 401 || status === 403) && /prompt.{0,60}tokens|tokens.{0,60}(prompt|up ?front)|context (length|window)|too (long|large)/i.test(message);

/** Cooldown (ms) to put an account into after a failed attempt. */
export function cooldownMs(status: number, retryAfter?: string | null): number {
  if (status === 401 || status === 403) return 10 * 60_000; // bad/expired key
  if (status === 429) {
    const s = Number(retryAfter);
    return Number.isFinite(s) && s > 0 ? Math.min(s, 3600) * 1000 : 60_000;
  }
  if (status === 504) return 10 * 60_000; // too slow to answer: the next request shouldn't wait for it again
  return 30_000; // 5xx / network
}
