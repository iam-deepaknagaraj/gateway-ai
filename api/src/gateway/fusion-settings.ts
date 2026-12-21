import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { appSettings } from "../db/schema.js";

/** Fusion: how many models draft an answer, which model writes the final one (empty = the route itself), how long it gets, and optionally the exact models of the panel (empty = one model from each provider on the route). */
export type FusionSettings = { panelSize: number; judge: string | null; judgeMs: number; panelModels: string[] };
const KEY = "fusion";
const DEFAULTS: FusionSettings = { panelSize: 3, judge: null, judgeMs: 60_000, panelModels: [] };

export function sanitizeFusion(raw: unknown, base: FusionSettings = DEFAULTS): FusionSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    panelSize: typeof r.panelSize === "number" && Number.isInteger(r.panelSize) && r.panelSize >= 2 && r.panelSize <= 5 ? r.panelSize : base.panelSize,
    judge: "judge" in r ? (typeof r.judge === "string" && r.judge.trim() && r.judge.length <= 200 ? r.judge.trim() : null) : base.judge,
    panelModels: Array.isArray(r.panelModels) ? [...new Set(r.panelModels.filter((x): x is string => typeof x === "string" && !!x.trim() && x.length <= 200).map((x) => x.trim()))].slice(0, 5) : base.panelModels,
    judgeMs: typeof r.judgeMs === "number" && Number.isInteger(r.judgeMs) && r.judgeMs >= 2000 && r.judgeMs <= 300_000 ? r.judgeMs : base.judgeMs,
  };
}
export async function getFusion(): Promise<FusionSettings> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, KEY));
  try {
    return sanitizeFusion(row ? JSON.parse(row.value) : {});
  } catch {
    return DEFAULTS;
  }
}
export async function setFusion(patch: unknown): Promise<FusionSettings> {
  const next = sanitizeFusion(patch, await getFusion());
  const value = JSON.stringify(next);
  await db.insert(appSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  return next;
}
