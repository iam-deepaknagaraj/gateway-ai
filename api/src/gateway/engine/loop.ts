/**
 * The rules of the retry loop, kept apart from the HTTP code so they can be tested alone:
 *   - at most 20 attempts for one request,
 *   - a wall-clock budget (45 s by default): no new attempt starts after it, except that the first retry is always allowed,
 *   - an optional circuit breaker that stops after N upstream failures in a row,
 *   - a trail of what happened, for the X-Fallback-Trail header (and an opt-in X-Fallback-Detail with timings),
 *   - a client-safe summary when nothing could be tried at all.
 */
export const MAX_ATTEMPTS = 20;
export const DEFAULT_BUDGET_MS = 45_000;

export type Stop = { stop: false } | { stop: true; reason: "attempts" | "budget" | "breaker" };

export class AttemptLoop {
  private fails = 0;
  constructor(
    private readonly opts: { maxAttempts?: number; budgetMs?: number; maxConsecutiveFails?: number; startedAt?: number } = {},
  ) {
    this.startedAt = opts.startedAt ?? Date.now();
  }
  readonly startedAt: number;
  get budgetMs() {
    return this.opts.budgetMs ?? DEFAULT_BUDGET_MS;
  }
  /** May attempt number `index` (0 = the first) begin? Attempts 0 and 1 always may, so failing over is always possible. */
  next(index: number, now = Date.now()): Stop {
    if (index >= (this.opts.maxAttempts ?? MAX_ATTEMPTS)) return { stop: true, reason: "attempts" };
    const breaker = this.opts.maxConsecutiveFails ?? 0;
    if (breaker > 0 && this.fails >= breaker) return { stop: true, reason: "breaker" };
    if (index >= 2 && this.budgetMs > 0 && now - this.startedAt >= this.budgetMs) return { stop: true, reason: "budget" };
    return { stop: false };
  }
  /** Milliseconds of the budget still unspent (Infinity when it is switched off). */
  remaining(now = Date.now()) {
    return this.budgetMs > 0 ? Math.max(0, this.budgetMs - (now - this.startedAt)) : Infinity;
  }
  /** A retryable upstream failure (not a client error, not our own abort). */
  failed() {
    this.fails++;
  }
  succeeded() {
    this.fails = 0;
  }
}

export type Outcome = "ok" | "rate_limited" | "upstream_error" | "timeout" | "auth" | "payment" | "forbidden" | "context" | "empty" | "skipped";
export type Hop = { provider: string; model: string; key: number; outcome: Outcome; startMs: number; durationMs: number; message?: string };

/** The outcome word for a status, as shown in the trail. */
export function outcomeOf(status: number | "timeout" | "transport" | "empty"): Outcome {
  if (status === "timeout" || status === "transport" || status === 504 || status === 408) return "timeout";
  if (status === "empty") return "empty";
  if (status === 429) return "rate_limited";
  if (status === 401) return "auth";
  if (status === 402) return "payment";
  if (status === 403) return "forbidden";
  if (status === 413) return "context";
  return typeof status === "number" && status >= 500 ? "upstream_error" : "skipped";
}

const clean = (s: string, n: number) => s.replace(/\s+/g, " ").replace(/(sk|gsk|xai|key|token|bearer)[-_ ]?[A-Za-z0-9_\-]{12,}/gi, "[redacted]").slice(0, n);
/** `provider/model key2=outcome`, one hop after another, joined by commas. Safe to put in a header. */
export const formatTrail = (hops: Hop[]) => hops.map((h) => `${h.provider}/${h.model} key${h.key}=${h.outcome}`).join(", ").replace(/[^\x20-\x7e]/g, "?").slice(0, 2048);
/** The same with timings and a short, redacted message. At most 10 hops, 120 characters a message, 2048 characters in all. */
export function formatDetail(hops: Hop[]): string {
  const shown = hops.slice(0, 10).map((h) => `${h.provider}/${h.model} key${h.key}=${h.outcome} t=${h.startMs}+${h.durationMs}ms${h.message ? ` msg=${clean(h.message, 120)}` : ""}`);
  let out = shown.join("; ");
  if (hops.length > 10) out += `; +${hops.length - 10} more`;
  return out.replace(/[^\x20-\x7e]/g, "?").slice(0, 2048);
}

export type Reason = "no_key" | "cooldown" | "provider_cap" | "rpm" | "rpd" | "tpm" | "tpd" | "context" | "other";
export type Diagnostic = { provider: string; model: string; reason: Reason; retryInMs?: number };

/** One sentence for a client when no model could even be tried: how many were looked at, grouped by why, and when the soonest is back. */
export function summarizeExhaustion(d: Diagnostic[], opts: { timedOut?: boolean; budgetMs?: number } = {}): string {
  const groups: [string, (r: Reason) => boolean][] = [
    ["rate-limited or on cooldown", (r) => ["cooldown", "provider_cap", "rpm", "rpd", "tpm", "tpd"].includes(r)],
    ["no usable key configured", (r) => r === "no_key"],
    ["too small for the request", (r) => r === "context"],
    ["unavailable for other reasons", (r) => r === "other"],
  ];
  const parts = groups.map(([label, test]) => ({ label, n: d.filter((x) => test(x.reason)).length })).filter((g) => g.n > 0).map((g) => `${g.n} ${g.label}`);
  const waits = d.map((x) => x.retryInMs).filter((x): x is number => x != null && x > 0);
  const soonest = waits.length ? Math.min(...waits) : null;
  const when = soonest == null ? "" : ` Soonest reset ~${soonest >= 90_000 ? `${Math.ceil(soonest / 60_000)}m` : `${Math.ceil(soonest / 1000)}s`}.`;
  const early = opts.timedOut ? ` (stopped early: retry time budget ${Math.round((opts.budgetMs ?? DEFAULT_BUDGET_MS) / 1000)}s exceeded)` : "";
  return `All models exhausted: ${d.length} route${d.length === 1 ? "" : "s"} checked${parts.length ? ` (${parts.join(", ")})` : ""}${early}. Add more API keys or wait for rate limits to reset.${when}`;
}
