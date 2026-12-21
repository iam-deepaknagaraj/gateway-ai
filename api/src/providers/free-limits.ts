import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { appSettings } from "../db/schema.js";
import builtIn from "./free-limits.json" with { type: "json" };

/**
 * Free-tier limits and notes that providers publish, each with the page it was read from and the day it was checked.
 * Only what a provider states is listed; everything else is learned from its answers instead. The built-in copy ships
 * with the app. "Update the catalog" can replace it with a newer one from the project's repository, and only on request.
 */
const limits = z.object({ rpm: z.number().optional(), rpd: z.number().optional(), tpm: z.number().optional(), tpd: z.number().optional(), rpmo: z.number().optional(), tpmo: z.number().optional() });
export const catalogSchema = z.object({
  version: z.number().int(),
  updated: z.string(),
  providers: z.array(
    z.object({
      match: z.string().max(200),
      source: z.string().url(),
      checked: z.string(),
      note: z.string().max(400).optional(),
      account: limits.optional(),
      models: z.array(limits.extend({ model: z.string().max(200) })).optional(),
    }),
  ),
});
export type Catalog = z.infer<typeof catalogSchema>;
export type ModelLimits = { rpm?: number; rpd?: number; tpm?: number; tpd?: number; rpmo?: number; tpmo?: number; source: string; checked: string; scope: "model" | "account" };

const KEY = "free-limits";
let active: Catalog = catalogSchema.parse(builtIn);
let compiled: { re: RegExp; p: Catalog["providers"][number] }[] = [];
const compile = () => {
  compiled = [];
  for (const p of active.providers) {
    try {
      compiled.push({ re: new RegExp(p.match, "i"), p });
    } catch {
      /* a bad pattern in a downloaded catalog is skipped */
    }
  }
};
compile();

export const catalogInfo = () => ({ version: active.version, updated: active.updated, providers: active.providers.length });

/** Load a catalog saved by an earlier update, if there is one. */
export async function loadCatalog() {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, KEY));
  if (!row) return;
  const ok = catalogSchema.safeParse(safeJson(row.value));
  if (ok.success && ok.data.updated >= builtIn.updated) {
    active = ok.data;
    compile();
  }
}
const safeJson = (s: string) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

export function providerNote(baseUrl: string): { note: string; source: string } | null {
  const hit = compiled.find((c) => c.re.test(baseUrl));
  return hit?.p.note ? { note: hit.p.note, source: hit.p.source } : null;
}

/** What the provider publishes for this model: its own row, or the account-wide limit when it only gives that. */
export function modelLimits(baseUrl: string, model: string): ModelLimits | null {
  const hit = compiled.find((c) => c.re.test(baseUrl));
  if (!hit) return null;
  const row = hit.p.models?.find((m) => m.model.toLowerCase() === model.toLowerCase());
  if (row) return { rpm: row.rpm, rpd: row.rpd, tpm: row.tpm, tpd: row.tpd, rpmo: row.rpmo, tpmo: row.tpmo, source: hit.p.source, checked: hit.p.checked, scope: "model" };
  if (hit.p.account) return { ...hit.p.account, source: hit.p.source, checked: hit.p.checked, scope: "account" };
  return null;
}

const CATALOG_URL = process.env.FREE_LIMITS_URL || "https://raw.githubusercontent.com/iam-deepaknagaraj/gateway-ai/main/api/src/providers/free-limits.json";

/** Fetch a newer catalog. Only called when someone presses the button; nothing about you is sent. */
export async function updateCatalog(): Promise<{ ok: boolean; changed: boolean; message: string; info: ReturnType<typeof catalogInfo> }> {
  try {
    const res = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(10_000), headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`the server answered ${res.status}`);
    const parsed = catalogSchema.safeParse(await res.json());
    if (!parsed.success) throw new Error("the downloaded file is not a valid catalog");
    if (parsed.data.updated <= active.updated) return { ok: true, changed: false, message: `Already up to date (${active.updated}).`, info: catalogInfo() };
    const value = JSON.stringify(parsed.data);
    await db.insert(appSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
    active = parsed.data;
    compile();
    return { ok: true, changed: true, message: `Updated to the catalog of ${active.updated}.`, info: catalogInfo() };
  } catch (e) {
    return { ok: false, changed: false, message: `Could not update: ${e instanceof Error ? e.message : e}`, info: catalogInfo() };
  }
}
