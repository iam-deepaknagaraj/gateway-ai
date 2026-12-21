/**
 * Degraded mode. When a large share of providers is down at the same moment, probing and exploring only burn the retry budget on
 * dead routes. This watches the share of providers with at least one usable key and flips to "degraded" after it has stayed under
 * the threshold for a minute, and back after two minutes above it (the longer wait stops it flapping). While degraded, the
 * bandit engine stops rolling dice and exploring and sticks to the scored order.
 */
export type Health = { healthyProviders: number; totalProviders: number; ratio: number };
export type DegradedConfig = { healthyRatio: number; minProviders: number; entryGraceMs: number; exitGraceMs: number };
const num = (v: string | undefined, d: number) => (v != null && v.trim() !== "" && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
export const degradedConfig = (env: NodeJS.ProcessEnv = process.env): DegradedConfig => ({
  healthyRatio: num(env.DEGRADED_HEALTHY_RATIO, 0.5),
  minProviders: num(env.DEGRADED_MIN_PROVIDERS, 3),
  entryGraceMs: num(env.DEGRADED_ENTRY_GRACE_MS, 60_000),
  exitGraceMs: num(env.DEGRADED_EXIT_GRACE_MS, 120_000),
});

export const healthOf = (healthy: number, total: number): Health => ({ healthyProviders: healthy, totalProviders: total, ratio: total === 0 ? 1 : healthy / total });

let state: "normal" | "degraded" = "normal";
let degradedAt: number | null = null;
let belowSince: number | null = null;
let aboveSince: number | null = null;
let last: Health = healthOf(0, 0);

export type Status = Health & { state: "normal" | "degraded"; degradedAt: number | null };
export const isDegraded = () => state === "degraded";
export const degradationStatus = (): Status => ({ ...last, state, degradedAt });
export function resetDegradation() {
  state = "normal";
  degradedAt = belowSince = aboveSince = null;
  last = healthOf(0, 0);
}

/** Feed it a health reading (after every health pass, or when routing). */
export function updateDegradation(h: Health, now = Date.now(), cfg = degradedConfig()): Status {
  last = h;
  const evaluable = h.totalProviders >= cfg.minProviders; // a small setup must not flap
  const bad = evaluable && h.ratio < cfg.healthyRatio;
  if (state === "normal") {
    aboveSince = null;
    if (!bad) belowSince = null;
    else {
      belowSince ??= now;
      if (now - belowSince >= cfg.entryGraceMs) {
        state = "degraded";
        degradedAt = now;
        belowSince = null;
        console.warn(`Degraded mode: ${h.healthyProviders} of ${h.totalProviders} providers usable`);
      }
    }
  } else {
    belowSince = null;
    if (bad) aboveSince = null;
    else {
      aboveSince ??= now;
      if (now - aboveSince >= cfg.exitGraceMs) {
        state = "normal";
        degradedAt = null;
        aboveSince = null;
        console.log("Degraded mode ended");
      }
    }
  }
  return degradationStatus();
}
