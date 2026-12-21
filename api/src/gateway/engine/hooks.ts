import { and, eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import { accounts } from "../../db/schema.js";
import { catalogKey, loadCatalog, platformOf } from "../catalog.js";
import { resetMs } from "../limits.js";
import type { Candidate } from "../router.js";
import type { Failure } from "../quota/classify.js";
import type { SkipScope } from "../quota/classify.js";
import { acquireLease, releaseLease } from "../quota/leases.js";
import { isLocalEndpoint, recordFailure, recordSuccess, type AttemptTarget, type FailureResult } from "./outcome.js";
import { outcomeOf, type Hop } from "./loop.js";

/**
 * The few calls the request loop makes when the bandit engine is on. They only ever add bookkeeping: a failure inside them is
 * swallowed, so the quota engine can never stop a request that would otherwise have been answered.
 */
async function targetOf(c: Candidate): Promise<AttemptTarget> {
  const platform = platformOf(c.provider);
  const cat = platform ? (await loadCatalog().catch(() => null))?.get(catalogKey(platform, c.upstreamModel)) : undefined;
  const ids = await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.providerId, c.provider.id), eq(accounts.enabled, true))).catch(() => []);
  const min = (a: number | null | undefined, b: number | null | undefined) => (a && b ? Math.min(a, b) : (a ?? b ?? null));
  return {
    providerId: c.provider.id,
    model: c.upstreamModel,
    accountId: c.accountId,
    platform,
    local: isLocalEndpoint(c.provider.baseUrl),
    limits: { rpm: min(c.account.rpm, cat?.rpm), rpd: min(c.account.rpd, cat?.rpd), tpm: cat?.tpm ?? null, tpd: min(c.account.tpd, cat?.tpd) },
    allAccountIds: ids.map((r) => r.id),
  };
}

/** A request is about to be sent: it counts as in flight until `release` is called (always, in a `finally`). */
export function engineLease(c: Candidate, estTokens: number): () => void {
  const id = acquireLease({ providerId: c.provider.id, model: c.upstreamModel, accountId: c.accountId }, estTokens);
  return () => releaseLease(id);
}

export async function engineSuccess(c: Candidate, tokensIn: number | null, tokensOut: number | null): Promise<void> {
  try {
    await recordSuccess(await targetOf(c), { in: tokensIn, out: tokensOut });
  } catch {
    /* bookkeeping only */
  }
}

export async function engineFailure(c: Candidate, f: Failure, retryAfter: string | null, otherKeysLeft: boolean): Promise<FailureResult | null> {
  try {
    return await recordFailure(await targetOf(c), { ...f, retryAfterMs: resetMs(retryAfter) }, { otherKeysLeft });
  } catch {
    return null;
  }
}

/** What to leave out for the rest of one request after a failure. */
export class Skips {
  private providers = new Set<number>();
  private models = new Set<string>();
  private keys = new Set<string>();
  private accounts = new Set<number>();
  add(scope: SkipScope, c: Candidate) {
    if (scope === "provider") this.providers.add(c.provider.id);
    else if (scope === "model") this.models.add(`${c.provider.id}:${c.upstreamModel}`);
    else if (scope === "key") this.keys.add(`${c.accountId}:${c.upstreamModel}`);
    else if (scope === "key-all-models") this.accounts.add(c.accountId);
  }
  blocks(c: Candidate) {
    return this.providers.has(c.provider.id) || this.models.has(`${c.provider.id}:${c.upstreamModel}`) || this.keys.has(`${c.accountId}:${c.upstreamModel}`) || this.accounts.has(c.accountId);
  }
}

export const hopOf = (c: Candidate, status: Parameters<typeof outcomeOf>[0] | "ok", startedAt: number, loopStart: number, message?: string): Hop => ({
  provider: c.provider.name,
  model: c.upstreamModel,
  key: c.accountId,
  outcome: status === "ok" ? "ok" : outcomeOf(status),
  startMs: startedAt - loopStart,
  durationMs: Date.now() - startedAt,
  message,
});
