import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { appSettings } from "../db/schema.js";

/**
 * Settings of the routing engine, kept as one JSON value under the key "routing-settings". Every field has a default, and a
 * value that is out of range or the wrong type falls back to that default (it is never clamped to something unintended).
 * The numbers and defaults are those of freellmapi's router; see docs/REDESIGN-PLAN.md.
 */
export const KEY_SELECTIONS = ["auto", "least-remaining", "round-robin"] as const;
export type KeySelection = (typeof KEY_SELECTIONS)[number];

export interface RoutingSettings {
  /** Which of a model's keys is tried first. */
  keySelection: KeySelection;
  /** Fraction of the quota left at which a model starts to be demoted (0.2 = at 20% left). */
  headroomRampStart: number;
  /** Share of its score a model keeps when its quota is empty. */
  headroomFloor: number;
  /** Give models with almost no history a guaranteed 10% chance to be tried first. */
  exploreEnabled: boolean;
  /** Stop starting new attempts for one request after this many milliseconds. */
  fallbackTimeBudgetMs: number;
  /** Stop with 503 after this many upstream failures in a row (0 = never). */
  maxConsecutiveUpstreamFails: number;
  /** Only route to free models. */
  freeOnly: boolean;
  /** Weights of the Custom strategy, as percentages that add up to 100. */
  customWeights: { reliability: number; speed: number; intelligence: number };
  /** Move part of the speed weight onto reliability while free providers are busy. */
  peakHours: { enabled: boolean; startHour: number; endHour: number; timezone: string };
  /** Score each model separately for each kind of task, where it has enough history for that kind. */
  learnByTask: boolean;
  /** Count thumbs ratings, and answers that had to be redone, in the score. */
  learnFromRatings: boolean;
  /** Fastest strategy: also weigh how slow a model is at its worst (p95). */
  avoidSlowTail: boolean;
  /** Ask the next model up when a finished, non-streamed answer is plainly flawed. */
  checkReplies: boolean;
  /** Send a second request after this many seconds without a reply (0 = never). */
  secondRequestSeconds: number;
}

export const ROUTING_DEFAULTS: RoutingSettings = {
  keySelection: "auto",
  headroomRampStart: 0.2,
  headroomFloor: 0.1,
  exploreEnabled: false,
  fallbackTimeBudgetMs: 45_000,
  maxConsecutiveUpstreamFails: 0,
  freeOnly: true,
  customWeights: { reliability: 50, speed: 25, intelligence: 25 },
  peakHours: { enabled: false, startHour: 18, endHour: 6, timezone: "UTC" },
  learnByTask: false,
  learnFromRatings: false,
  avoidSlowTail: false,
  checkReplies: false,
  secondRequestSeconds: 0,
};

const KEY = "routing-settings";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const hour = (v: unknown, d: number) => (isNum(v) && Number.isInteger(v) && v >= 0 && v <= 23 ? v : d);
const validZone = (z: unknown): z is string => {
  if (typeof z !== "string" || !z) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: z });
    return true;
  } catch {
    return false;
  }
};

/** Turn anything (a stored value, a request body) into a complete, valid set of settings. */
export function sanitizeRoutingSettings(raw: unknown, base: RoutingSettings = ROUTING_DEFAULTS): RoutingSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = base;
  const w = (r.customWeights && typeof r.customWeights === "object" ? r.customWeights : {}) as Record<string, unknown>;
  const weights = { reliability: isNum(w.reliability) && w.reliability >= 0 ? w.reliability : d.customWeights.reliability, speed: isNum(w.speed) && w.speed >= 0 ? w.speed : d.customWeights.speed, intelligence: isNum(w.intelligence) && w.intelligence >= 0 ? w.intelligence : d.customWeights.intelligence };
  const sum = weights.reliability + weights.speed + weights.intelligence;
  const customWeights = sum > 0 ? { reliability: (weights.reliability / sum) * 100, speed: (weights.speed / sum) * 100, intelligence: (weights.intelligence / sum) * 100 } : d.customWeights;
  const p = (r.peakHours && typeof r.peakHours === "object" ? r.peakHours : {}) as Record<string, unknown>;
  return {
    keySelection: KEY_SELECTIONS.includes(r.keySelection as KeySelection) ? (r.keySelection as KeySelection) : d.keySelection,
    headroomRampStart: isNum(r.headroomRampStart) && r.headroomRampStart > 0 && r.headroomRampStart <= 1 ? r.headroomRampStart : d.headroomRampStart,
    headroomFloor: isNum(r.headroomFloor) && r.headroomFloor >= 0 && r.headroomFloor < 1 ? r.headroomFloor : d.headroomFloor,
    exploreEnabled: typeof r.exploreEnabled === "boolean" ? r.exploreEnabled : d.exploreEnabled,
    fallbackTimeBudgetMs: isNum(r.fallbackTimeBudgetMs) && Number.isInteger(r.fallbackTimeBudgetMs) && r.fallbackTimeBudgetMs >= 1000 && r.fallbackTimeBudgetMs <= 600_000 ? r.fallbackTimeBudgetMs : d.fallbackTimeBudgetMs,
    maxConsecutiveUpstreamFails: isNum(r.maxConsecutiveUpstreamFails) && Number.isInteger(r.maxConsecutiveUpstreamFails) && r.maxConsecutiveUpstreamFails >= 0 && r.maxConsecutiveUpstreamFails <= 100 ? r.maxConsecutiveUpstreamFails : d.maxConsecutiveUpstreamFails,
    freeOnly: typeof r.freeOnly === "boolean" ? r.freeOnly : d.freeOnly,
    customWeights,
    learnByTask: typeof r.learnByTask === "boolean" ? r.learnByTask : d.learnByTask,
    learnFromRatings: typeof r.learnFromRatings === "boolean" ? r.learnFromRatings : d.learnFromRatings,
    avoidSlowTail: typeof r.avoidSlowTail === "boolean" ? r.avoidSlowTail : d.avoidSlowTail,
    checkReplies: typeof r.checkReplies === "boolean" ? r.checkReplies : d.checkReplies,
    secondRequestSeconds: isNum(r.secondRequestSeconds) && Number.isInteger(r.secondRequestSeconds) && r.secondRequestSeconds >= 0 && r.secondRequestSeconds <= 120 ? r.secondRequestSeconds : d.secondRequestSeconds,
    peakHours: {
      enabled: typeof p.enabled === "boolean" ? p.enabled : d.peakHours.enabled,
      startHour: hour(p.startHour, d.peakHours.startHour),
      endHour: hour(p.endHour, d.peakHours.endHour),
      timezone: validZone(p.timezone) ? p.timezone : d.peakHours.timezone,
    },
  };
}

export async function getRoutingSettings(): Promise<RoutingSettings> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, KEY));
  if (!row) return ROUTING_DEFAULTS;
  try {
    return sanitizeRoutingSettings(JSON.parse(row.value));
  } catch {
    return ROUTING_DEFAULTS;
  }
}

/** Change some settings; the rest keep their current values. Returns what is stored. */
export async function setRoutingSettings(patch: unknown): Promise<RoutingSettings> {
  const current = await getRoutingSettings();
  const p = (patch && typeof patch === "object" ? patch : {}) as Record<string, unknown>;
  // a nested object is merged field by field, so {peakHours: {enabled: true}} keeps the hours
  const merged = {
    ...current,
    ...p,
    customWeights: { ...current.customWeights, ...((p.customWeights as object | undefined) ?? {}) },
    peakHours: { ...current.peakHours, ...((p.peakHours as object | undefined) ?? {}) },
  };
  const next = sanitizeRoutingSettings(merged, current);
  const value = JSON.stringify(next);
  await db.insert(appSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  return next;
}
