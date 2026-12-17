import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { accountModels, accounts, gatewayKeys, usageLogs } from "../db/schema.js";
import { modelKinds } from "../lib/model-kinds.js";

type KeyRow = typeof gatewayKeys.$inferSelect;

/* ───────── messages that contain images ───────── */

/** True if any chat message carries an image (OpenAI image_url / input_image parts). */
/** Rough size of a request in tokens (about 4 characters each, images ignored) plus the reply it asks for. */
export function estimateTokens(body: Record<string, unknown>): number {
  let chars = 0;
  const walk = (v: unknown): void => {
    if (typeof v === "string") chars += v.length;
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (k !== "image_url" && k !== "url" && k !== "role" && k !== "type") walk(x);
  };
  walk(body.messages);
  walk(body.tools);
  const reply = Number(body.max_tokens ?? body.max_completion_tokens ?? 0);
  return Math.ceil(chars / 4) + (Number.isFinite(reply) && reply > 0 ? reply : 0);
}

export function hasImages(body: Record<string, unknown>): boolean {
  const msgs = body.messages;
  if (!Array.isArray(msgs)) return false;
  return msgs.some((m) => Array.isArray((m as { content?: unknown })?.content) && ((m as { content: { type?: string }[] }).content).some((p) => p?.type === "image_url" || p?.type === "input_image" || p?.type === "image"));
}

export const isVisionModel = (id: string) => modelKinds(id).includes("vision");

/* ───────── per-gateway-key limits ───────── */

const windows = new Map<number, number[]>(); // key id -> request timestamps in the last minute

/** Does `model` match one of the key's allowed names? Entries may end in `*` (e.g. `Groq/*`). */
export function modelAllowedForKey(allowed: string[] | null, model: string): boolean {
  if (!allowed || allowed.length === 0) return true;
  const m = model.toLowerCase().replace(/^merge\//, ""); // merging a route is using that route
  return allowed.some((a) => {
    const x = a.trim().toLowerCase();
    return x.endsWith("*") ? m.startsWith(x.slice(0, -1)) : x === m;
  });
}

export type KeyVerdict = { ok: true } | { ok: false; status: number; message: string; type: string };

/** Everything a key may be refused for, in one place: expiry, request rate, daily tokens, daily spend, model list. */
export async function checkKey(key: KeyRow, model: string | null): Promise<KeyVerdict> {
  if (key.expiresAt && key.expiresAt.getTime() <= Date.now()) return { ok: false, status: 401, message: "This gateway key has expired", type: "authentication_error" };
  if (model && !modelAllowedForKey(key.allowedModels, model)) return { ok: false, status: 403, message: `This key may not use "${model}"`, type: "permission_error" };
  if (key.rpm) {
    const now = Date.now();
    const recent = (windows.get(key.id) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= key.rpm) {
      windows.set(key.id, recent);
      return { ok: false, status: 429, message: `Rate limit: this key allows ${key.rpm} requests per minute`, type: "rate_limit_error" };
    }
    recent.push(now);
    windows.set(key.id, recent);
  }
  if (key.dailyTokens || key.dailyBudgetUsd) {
    const u = await keyUsage(key.id);
    if (key.dailyTokens && u.tokens >= key.dailyTokens) return { ok: false, status: 429, message: `This key used its ${key.dailyTokens.toLocaleString()} tokens for the last 24 hours`, type: "rate_limit_error" };
    if (key.dailyBudgetUsd && u.cost >= key.dailyBudgetUsd) return { ok: false, status: 429, message: `This key reached its $${key.dailyBudgetUsd} budget for the last 24 hours`, type: "rate_limit_error" };
  }
  return { ok: true };
}

/** Requests, tokens and estimated cost for one key over the last 24 hours. */
export async function keyUsage(keyId: number) {
  const [r] = await db
    .select({
      requests: sql<number>`count(*) filter (where ${usageLogs.fallbackCount} = 0)::int`,
      tokens: sql<number>`coalesce(sum(coalesce(${usageLogs.tokensIn},0) + coalesce(${usageLogs.tokensOut},0)),0)::int`,
      cost: sql<number>`coalesce(sum(${usageLogs.cost}),0)::float8`,
    })
    .from(usageLogs)
    .where(and(eq(usageLogs.gatewayKeyId, keyId), gte(usageLogs.ts, sql`now() - interval '1 day'`)));
  return { requests: r?.requests ?? 0, tokens: r?.tokens ?? 0, cost: r?.cost ?? 0 };
}

/* ───────── cost ───────── */

/** Estimated USD for one answer, or null when the model's price isn't known. Free models cost 0. */
export async function costOf(accountId: number, model: string, tokensIn: number | null, tokensOut: number | null): Promise<number | null> {
  if (tokensIn == null && tokensOut == null) return null;
  const [row] = await db.select({ free: accountModels.free, priceIn: accountModels.priceIn, priceOut: accountModels.priceOut }).from(accountModels).where(and(eq(accountModels.accountId, accountId), eq(accountModels.model, model)));
  if (row?.priceIn != null && row?.priceOut != null) return ((tokensIn ?? 0) * row.priceIn + (tokensOut ?? 0) * row.priceOut) / 1e6;
  if (row?.free === true) return 0;
  return null;
}

/** What `tokens` of input would have cost on this model (USD), 0 when it is free, null when its price is not known. */
export async function inputCost(accountId: number, model: string, tokens: number): Promise<number | null> {
  const [row] = await db.select({ free: accountModels.free, priceIn: accountModels.priceIn }).from(accountModels).where(and(eq(accountModels.accountId, accountId), eq(accountModels.model, model))).limit(1);
  if (row?.priceIn != null) return (tokens * row.priceIn) / 1e6;
  return row?.free === true ? 0 : null;
}

/** Estimated spend per account since the start of this month (UTC). */
export async function monthSpend(ids?: number[]) {
  const rows = await db
    .select({ id: usageLogs.accountId, cost: sql<number>`coalesce(sum(${usageLogs.cost}),0)::float8` })
    .from(usageLogs)
    .where(gte(usageLogs.ts, sql`date_trunc('month', now())`))
    .groupBy(usageLogs.accountId);
  const out = new Map<number, number>();
  for (const r of rows) if (r.id != null && (!ids || ids.includes(r.id))) out.set(r.id, r.cost);
  return out;
}

/* ───────── what the provider says about its own limits ───────── */

const num = (v: string | null) => (v != null && v.trim() !== "" && Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);

/** "1m30s", "250ms", "12" (seconds) or an ISO date → milliseconds from now. */
export function resetMs(v: string | null): number | null {
  if (!v) return null;
  const t = v.trim();
  if (/^\d+(\.\d+)?$/.test(t)) {
    const n = Number(t);
    // some providers send a clock time (Unix seconds, or milliseconds) rather than a number of seconds from now
    if (n > 1e12) return Math.max(0, Math.round(n - Date.now()));
    if (n > 1e9) return Math.max(0, Math.round(n * 1000 - Date.now()));
    return Math.round(n * 1000);
  }
  const d = Date.parse(t);
  if (!Number.isNaN(d) && /\d{4}-\d{2}-\d{2}/.test(t)) return Math.max(0, d - Date.now());
  let ms = 0;
  let any = false;
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    any = true;
    ms += Number(m[1]) * ({ ms: 1, s: 1000, m: 60_000, h: 3_600_000 } as const)[m[2] as "ms"];
  }
  return any ? Math.round(ms) : null;
}

export interface RateInfo {
  reqLimit: number | null;
  reqRemaining: number | null;
  tokLimit: number | null;
  tokRemaining: number | null;
  resetMs: number | null;
  tokResetMs?: number | null;
}

/** Reads the common `x-ratelimit-*` / `anthropic-ratelimit-*` headers. Returns null when the provider sends none. */
export function parseRateHeaders(h: Headers): RateInfo | null {
  const get = (...names: string[]) => names.map((n) => h.get(n)).find((v) => v != null) ?? null;
  const info: RateInfo = {
    reqLimit: num(get("x-ratelimit-limit-requests", "anthropic-ratelimit-requests-limit", "x-ratelimit-limit")),
    reqRemaining: num(get("x-ratelimit-remaining-requests", "anthropic-ratelimit-requests-remaining", "x-ratelimit-remaining")),
    tokLimit: num(get("x-ratelimit-limit-tokens", "anthropic-ratelimit-tokens-limit")),
    tokRemaining: num(get("x-ratelimit-remaining-tokens", "anthropic-ratelimit-tokens-remaining")),
    resetMs: resetMs(get("x-ratelimit-reset-requests", "anthropic-ratelimit-requests-reset", "x-ratelimit-reset", "x-ratelimit-reset-tokens")),
  };
  const tokReset = resetMs(get("x-ratelimit-reset-tokens", "anthropic-ratelimit-tokens-reset"));
  if (tokReset != null) info.tokResetMs = tokReset;
  return info.reqLimit == null && info.reqRemaining == null && info.tokLimit == null && info.tokRemaining == null ? null : info;
}

/** The provider's latest figures for the account, shown on the usage page. Resting is per model (model-limits.ts). */
export async function recordAccountRate(accountId: number, info: RateInfo): Promise<void> {
  const resetAt = info.resetMs != null ? new Date(Date.now() + info.resetMs) : null;
  await db
    .update(accounts)
    .set({
      rlReqLimit: info.reqLimit,
      rlReqRemaining: info.reqRemaining,
      rlTokLimit: info.tokLimit,
      rlTokRemaining: info.tokRemaining,
      rlResetAt: resetAt,
      rlUpdatedAt: new Date(),
    })
    .where(eq(accounts.id, accountId))
    .catch(() => {});
}

export async function touchKey(keyId: number) {
  await db.update(gatewayKeys).set({ lastUsedAt: new Date() }).where(eq(gatewayKeys.id, keyId)).catch(() => {});
}
