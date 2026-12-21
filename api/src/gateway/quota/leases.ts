/**
 * In-flight leases: the check-then-act closer. Between choosing a key and writing the usage after the answer, several
 * requests would all read the same "still room" and together overshoot. A lease makes a request that is still running visible
 * to the next caller. It counts against the minute and the day windows (a request in flight belongs to this minute and today).
 * Leases live in memory only: they describe what is running right now, so a restart rightly forgets them.
 */
export type Target = { providerId: number; model: string; accountId: number };
type Lease = { target: Target; tokens: number; at: number };

const leases = new Map<number, Lease>();
let nextId = 1;

export const targetKey = (t: Target) => `${t.providerId}\u0000${t.model.toLowerCase()}\u0000${t.accountId}`;

/** Longest a lease may live: a leaked one (a crash between acquire and release) cannot block a key for ever. 0 timeout = never aged out. */
export function maxLeaseAgeMs(providerTimeoutMs: number | null): number {
  if (providerTimeoutMs === 0) return Infinity;
  return Math.max(30 * 60_000, 2 * (providerTimeoutMs ?? 0) + 2 * 60_000);
}

export function acquireLease(t: Target, estimatedTokens: number, now = Date.now()): number {
  const id = nextId++;
  leases.set(id, { target: t, tokens: Math.max(0, Math.round(estimatedTokens) || 0), at: now });
  return id;
}

/** Safe to call twice, and for an id that never existed. Call it in a `finally`. */
export const releaseLease = (id: number): void => void leases.delete(id);

/** Drop leases older than `maxAgeMs`; returns how many went. */
export function expireLeases(maxAgeMs: number, now = Date.now()): number {
  let n = 0;
  for (const [id, l] of leases) if (now - l.at > maxAgeMs) (leases.delete(id), n++);
  return n;
}

/** Requests and estimated tokens in flight for one model on one key. */
export function leaseTotals(t: Target): { requests: number; tokens: number } {
  const k = targetKey(t);
  let requests = 0;
  let tokens = 0;
  for (const l of leases.values()) if (targetKey(l.target) === k) (requests++, (tokens += l.tokens));
  return { requests, tokens };
}

/** In flight on a key across every model of its provider (provider-wide pools count these too). */
export function accountLeaseTotals(providerId: number, accountId: number): { requests: number; tokens: number } {
  let requests = 0;
  let tokens = 0;
  for (const l of leases.values()) if (l.target.providerId === providerId && l.target.accountId === accountId) (requests++, (tokens += l.tokens));
  return { requests, tokens };
}

const envCap = (name: string) => {
  const v = process.env[name];
  const n = v == null || v.trim() === "" ? NaN : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
};
/** Optional cap on simultaneous requests per key: `MAX_CONCURRENT_REQUESTS_PER_KEY`, or `..._<PLATFORM>` to override one provider. */
export const concurrencyCap = (platform?: string | null) =>
  (platform ? envCap(`MAX_CONCURRENT_REQUESTS_PER_KEY_${platform.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`) : null) ?? envCap("MAX_CONCURRENT_REQUESTS_PER_KEY");

export function canUseConcurrency(providerId: number, accountId: number, platform?: string | null): boolean {
  const cap = concurrencyCap(platform);
  return cap == null || accountLeaseTotals(providerId, accountId).requests < cap;
}

export const resetLeases = () => leases.clear();
export const openLeaseCount = () => leases.size;
