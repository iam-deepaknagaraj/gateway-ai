import { eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import { appSettings } from "../../db/schema.js";
import { ENGINE_NAMES, type EngineName } from "./engines.js";

export const MODES = ["off", "lossless", "standard", "aggressive"] as const;
export type Mode = (typeof MODES)[number];
export type CompressionSettings = { mode: Mode; engines: Record<EngineName, boolean>; targetTokens: number | null; autoTriggerTokens: number | null; injectDate: boolean };

const KEY = "compression";
const fromEnv = (): Mode => (MODES.includes(process.env.GATEWAY_COMPRESSION as Mode) ? (process.env.GATEWAY_COMPRESSION as Mode) : "off");
const defaults = (): CompressionSettings => ({ mode: fromEnv(), engines: Object.fromEntries(ENGINE_NAMES.map((n) => [n, true])) as Record<EngineName, boolean>, targetTokens: null, autoTriggerTokens: null, injectDate: false });

const posInt = (v: unknown, max: number) => (typeof v === "number" && Number.isInteger(v) && v >= 100 && v <= max ? v : null);

/** Anything out of range or of the wrong type falls back to the default for that field. */
export function sanitizeCompression(raw: unknown, base: CompressionSettings = defaults()): CompressionSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const e = (r.engines && typeof r.engines === "object" ? r.engines : {}) as Record<string, unknown>;
  return {
    mode: MODES.includes(r.mode as Mode) ? (r.mode as Mode) : base.mode,
    engines: Object.fromEntries(ENGINE_NAMES.map((n) => [n, typeof e[n] === "boolean" ? e[n] : base.engines[n]])) as Record<EngineName, boolean>,
    targetTokens: "targetTokens" in r ? posInt(r.targetTokens, 10_000_000) : base.targetTokens,
    autoTriggerTokens: "autoTriggerTokens" in r ? posInt(r.autoTriggerTokens, 10_000_000) : base.autoTriggerTokens,
    injectDate: typeof r.injectDate === "boolean" ? r.injectDate : base.injectDate,
  };
}

/** The saved settings; before anything is saved, GATEWAY_COMPRESSION (off, lossless, standard, aggressive) sets the mode. */
export async function getCompression(): Promise<CompressionSettings> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, KEY));
  try {
    return sanitizeCompression(row ? JSON.parse(row.value) : {});
  } catch {
    return defaults();
  }
}

export async function setCompression(patch: unknown): Promise<CompressionSettings> {
  const cur = await getCompression();
  const p = (patch && typeof patch === "object" ? patch : {}) as Record<string, unknown>;
  const next = sanitizeCompression({ ...cur, ...p, engines: { ...cur.engines, ...((p.engines as object | undefined) ?? {}) } }, cur);
  const value = JSON.stringify(next);
  await db.insert(appSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  return next;
}
