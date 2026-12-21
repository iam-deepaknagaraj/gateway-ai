import { clearHeuristicCooldownsForKey, getProbeableCooldowns, type CooldownRow } from "./cooldowns.js";

/**
 * Early recovery. Our own cooldowns are pessimistic: when the provider recovers sooner (the minute rolled over, an incident
 * ended) the key would sit idle until the timer ran out. Every minute this looks at keys whose guessed rest has run for at
 * least half its time and still has a minute or more left, asks whether the key answers, and if so ends all of that key's
 * guessed rests. Rests the provider itself dictated (Retry-After, daily reset, no credit, wrong plan) are never probed.
 */
export const SCAN_MS = 60_000;
export const BACKOFF_MS = [2 * 60_000, 4 * 60_000, 8 * 60_000, 15 * 60_000] as const;
const MIN_LEFT_MS = 60_000;

/** At least half served and at least a minute still to go. */
export const isRipe = (c: Pick<CooldownRow, "setAt" | "expiresAt">, now = Date.now()) => now - c.setAt >= (c.expiresAt - c.setAt) / 2 && c.expiresAt - now >= MIN_LEFT_MS;

type KeyState = { next: number; fails: number };
const state = new Map<string, KeyState>();
export const resetProbeState = () => state.clear();
const kk = (c: { providerId: number; accountId: number }) => `${c.providerId}:${c.accountId}`;

export const probeDisabled = () => /^(1|true|yes)$/i.test(process.env.COOLDOWN_PROBE_DISABLED ?? "");
const maxPerPass = () => {
  const n = Number(process.env.COOLDOWN_PROBE_MAX_PER_PASS);
  return Number.isInteger(n) && n > 0 ? n : 3;
};

export type ProbeFn = (key: { providerId: number; accountId: number }) => Promise<boolean>;
export type ProbeResult = { probed: number; recovered: { providerId: number; accountId: number; cleared: number }[]; failed: number };

/**
 * One pass. `probe` answers "does this key work right now?" (a cheap, free request). `jitter` is the delay before a key's first
 * probe after being first seen, spread so a restart does not probe every key at once.
 */
export async function runCooldownProbePass(probe: ProbeFn, opts: { now?: number; jitter?: () => number } = {}): Promise<ProbeResult> {
  const out: ProbeResult = { probed: 0, recovered: [], failed: 0 };
  if (probeDisabled()) return out;
  const now = opts.now ?? Date.now();
  const jitter = opts.jitter ?? (() => Math.floor(Math.random() * 45_000));
  const keys = new Map<string, { providerId: number; accountId: number }>();
  for (const c of await getProbeableCooldowns(now)) if (isRipe(c, now)) keys.set(kk(c), { providerId: c.providerId, accountId: c.accountId });
  const limit = maxPerPass();
  for (const [id, key] of keys) {
    let st = state.get(id);
    if (!st) (st = { next: now + jitter(), fails: 0 }, state.set(id, st)); // first sighting: not before its slot
    if (now < st.next) continue;
    if (out.probed >= limit) break;
    out.probed++;
    let ok = false;
    try {
      ok = await probe(key);
    } catch {
      ok = false;
    }
    if (ok) {
      out.recovered.push({ ...key, cleared: await clearHeuristicCooldownsForKey(key.providerId, key.accountId) });
      state.delete(id);
    } else {
      out.failed++;
      st.fails++;
      st.next = now + BACKOFF_MS[Math.min(st.fails - 1, BACKOFF_MS.length - 1)]!; // the rest is left as it was
    }
  }
  return out;
}

/** Registers the 60-second scan. Does nothing while the kill switch is set. */
export function startCooldownProbe(probe: ProbeFn): () => void {
  const timer = setInterval(() => void runCooldownProbePass(probe).catch(() => undefined), SCAN_MS);
  timer.unref();
  return () => clearInterval(timer);
}
