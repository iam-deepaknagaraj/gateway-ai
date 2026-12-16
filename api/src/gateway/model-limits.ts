/**
 * What is resting, one model at a time. A busy or broken model must not take the rest of its account out of service, so
 * only a rejected key, or several models of one account hitting the same wall, rests the whole account.
 */
import { and, eq, gt, inArray } from "drizzle-orm";
import { db } from "../db/client.js";
import { accounts, modelLimits } from "../db/schema.js";
import { recordAccountRate, type RateInfo } from "./limits.js";
import { cooldownMs } from "./strategies.js";

const MODELS_BEFORE_ACCOUNT = 3;
/** A 429 that doesn't say when to come back, again and again: wait longer each time. */
const BACKOFF = [60_000, 120_000, 600_000, 3_600_000];

export type ModelLimit = typeof modelLimits.$inferSelect;
const keyOf = (accountId: number, model: string) => `${accountId}:${model}`;

export async function limitsFor(accountIds: number[]) {
  const rows = accountIds.length ? await db.select().from(modelLimits).where(inArray(modelLimits.accountId, accountIds)) : [];
  return new Map(rows.map((r) => [keyOf(r.accountId, r.model), r]));
}

async function save(accountId: number, model: string, set: Partial<typeof modelLimits.$inferInsert>) {
  await db
    .insert(modelLimits)
    .values({ accountId, model, ...set })
    .onConflictDoUpdate({ target: [modelLimits.accountId, modelLimits.model], set: { ...set, updatedAt: new Date() } })
    .catch((e) => console.error("model limit not saved", e));
}

async function restAccount(accountId: number, until: Date) {
  await db.update(accounts).set({ cooldownUntil: until }).where(eq(accounts.id, accountId));
}

/** After a failed call that is worth moving on from. */
export async function noteFailure(accountId: number, model: string, status: number, retryAfter?: string | null) {
  if (status === 401) return restAccount(accountId, new Date(Date.now() + cooldownMs(status))); // the key itself is bad
  const [before] = await db.select().from(modelLimits).where(and(eq(modelLimits.accountId, accountId), eq(modelLimits.model, model)));
  const strikes = (before?.strikes ?? 0) + 1;
  const told = Number(retryAfter) > 0;
  const ms = status === 429 && !told ? BACKOFF[Math.min(strikes, BACKOFF.length) - 1] : cooldownMs(status, retryAfter);
  const until = new Date(Date.now() + ms);
  await save(accountId, model, { strikes, cooldownUntil: until, status });
  if (status === 429 || status === 403) {
    const same = await db
      .select({ id: modelLimits.id })
      .from(modelLimits)
      .where(and(eq(modelLimits.accountId, accountId), eq(modelLimits.status, status), gt(modelLimits.cooldownUntil, new Date())));
    // the limit is clearly on the account, not on one model
    if (same.length >= MODELS_BEFORE_ACCOUNT) await restAccount(accountId, until);
  }
}

/**
 * Some providers send no rate headers and only name the per-minute allowance in the error (Gemini does). Keeping it means
 * a request bigger than the whole allowance is not sent to that model again.
 */
export async function noteTokenAllowance(accountId: number, model: string, error: string) {
  const limit = Number(error.match(/input_token_count, limit: (\d+)/)?.[1]);
  if (limit > 0) await save(accountId, model, { tokLimit: limit });
}

/** A model that answered starts again with a clean record. */
export async function noteSuccess(accountId: number, model: string) {
  await db
    .update(modelLimits)
    .set({ strikes: 0, cooldownUntil: null, status: null })
    .where(and(eq(modelLimits.accountId, accountId), eq(modelLimits.model, model), gt(modelLimits.strikes, 0)));
}

/** Keeps what the provider reports in its rate-limit headers, for this model, and rests it when nothing is left. */
export async function recordRate(accountId: number, model: string, info: RateInfo | null) {
  if (!info) return;
  await recordAccountRate(accountId, info);
  const exhausted = (info.reqRemaining === 0 || info.tokRemaining === 0) && info.resetMs != null && info.resetMs > 0;
  const tokReset = info.tokResetMs ?? info.resetMs;
  if (info.tokLimit == null && info.tokRemaining == null && !exhausted) return;
  await save(accountId, model, {
    tokLimit: info.tokLimit,
    tokRemaining: info.tokRemaining,
    tokResetAt: tokReset != null ? new Date(Date.now() + tokReset) : null,
    ...(exhausted ? { cooldownUntil: new Date(Date.now() + Math.min(info.resetMs!, 3_600_000)), status: 429 } : {}),
  });
}

/** Whether the provider's own token figures say this request can't go through right now. */
export function shortOfTokens(limit: ModelLimit | undefined, tokens: number, now = Date.now()) {
  if (!limit) return false;
  if (limit.tokLimit != null && limit.tokLimit > 0 && tokens > limit.tokLimit) return true; // bigger than the whole allowance
  return limit.tokRemaining != null && limit.tokResetAt != null && limit.tokResetAt.getTime() > now && tokens > limit.tokRemaining;
}
