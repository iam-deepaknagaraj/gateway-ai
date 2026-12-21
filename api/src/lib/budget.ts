/**
 * Monthly token budgets, in the way freellmapi writes them: a short label such as "~120M", "~50-100M", "~500K" or
 * "free · 500K tokens/day". These helpers turn a label into a number of tokens for quota maths. A label that does not
 * state a token count (a rate such as "40 RPM", a request count such as "14.4K rpd", "credits-based") gives 0, which
 * callers read as "no budget known".
 */

export function parseBudget(label: string | null | undefined): number {
  if (!label) return 0;
  const text = String(label).toLowerCase();
  // a side note in brackets ("~2M (60-100/hr)") describes another limit, never the budget
  const head = text.replace(/\([^)]*\)/g, "").trim();
  // a magnitude needs an M or K that ends the token: "5min" and "1mo" are time units, a bare "40" is a rate
  const m = head.match(/~?([\d.]+)(?:-([\d.]+))?([mk])(?![a-z])/);
  if (!m) return 0;
  const high = parseFloat(m[2] ?? m[1]!);
  if (Number.isNaN(high)) return 0;
  // a number followed by a request-shaped word counts requests, not tokens
  const tail = head.slice((m.index ?? 0) + m[0].length);
  if (/^\s*(?:rpd|rpm|rph|rps|req|requests?|calls?|messages?|prompts?|neurons?)\b/.test(tail)) return 0;
  const tokens = high * (m[3] === "m" ? 1_000_000 : 1_000);
  // a per-day allowance renews every day, so a month holds 30 of them
  const period = tail.split(/[,·;]/)[0] ?? "";
  const perDay = /\b(?:per\s*)?days?\b|\bdaily\b|\b24\s*h(?:rs?|ours?)?\b/.test(period);
  return perDay ? tokens * 30 : tokens;
}

/** The monthly token budget of one model: its label if that gives a number, else its daily token limit times 30, else 0. */
export function effectiveMonthlyBudget(m: { monthlyTokenBudget?: string | null; tpd?: number | null }): number {
  const fromLabel = parseBudget(m.monthlyTokenBudget);
  if (fromLabel > 0) return fromLabel;
  if (m.tpd != null && m.tpd > 0) return m.tpd * 30;
  return 0;
}

export const BUDGET_INPUT_ERROR = "A monthly token budget must be a token count such as 30M, 500K/day or 30000000";

/**
 * A budget typed by a person. A plain number is rewritten to the K/M form so it parses ("30000000" -> "30M"); anything
 * else must already parse to a positive count. Blank gives "", and text that is not a token budget (for example "40 RPM")
 * gives null, so the caller can refuse it.
 */
export function normalizeBudgetInput(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s) return "";
  if (/^\d[\d,_ ]*$/.test(s)) {
    const n = Number(s.replace(/[,_ ]/g, ""));
    if (!Number.isFinite(n) || n <= 0) return null;
    const short = (x: number) => String(parseFloat(x.toFixed(3)));
    return n >= 1_000_000 ? `${short(n / 1_000_000)}M` : `${short(n / 1_000)}K`;
  }
  return parseBudget(s) > 0 ? s : null;
}

/** A sort score for "which model has the most monthly budget": "unlimited" sorts above every number. */
export function monthlyBudgetScore(m: { monthlyTokenBudget?: string | null; tpd?: number | null }): number {
  if (m.tpd != null && m.tpd > 0) return m.tpd * 30;
  const label = m.monthlyTokenBudget ?? "";
  if (!label) return 0;
  if (label.toLowerCase().includes("unlimited") || label.includes("∞")) return Infinity;
  return parseBudget(label);
}
