import { eq, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { appSettings, modelCatalog } from "../db/schema.js";
import { applyCatalog, catalogFileSchema, catalogPublicKey, getCatalogQuirks, getCatalogState, verifyCatalogSignature } from "../providers/catalog-file.js";
import { catalogInfo } from "../providers/free-limits.js";

/**
 * Keeping the model catalog current, free for everyone. Twice a day (and on request) the app downloads `catalog.json` and its
 * signature, checks the signature, and merges the file if it is newer. Nothing about you is sent: two plain GET requests.
 */
const DEFAULT_URL = "https://raw.githubusercontent.com/iam-deepaknagaraj/gateway-ai/main/catalog/catalog.json";
export const catalogUrl = () => process.env.CATALOG_URL?.trim() || DEFAULT_URL;
const MAX_BYTES = 10 * 1024 * 1024;
const EVERY_MS = 12 * 3600_000;
const SETTINGS_KEY = "catalog-settings";

export type CheckResult = { ok: boolean; changed: boolean; message: string };
export type CatalogSettings = { autoUpdate: boolean; lastCheckAt: string | null; lastResult: CheckResult | null };
const DEFAULT_SETTINGS: CatalogSettings = { autoUpdate: true, lastCheckAt: null, lastResult: null };

export async function getCatalogSettings(): Promise<CatalogSettings> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, SETTINGS_KEY));
  try {
    return { ...DEFAULT_SETTINGS, ...(row ? JSON.parse(row.value) : {}) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

async function saveSettings(patch: Partial<CatalogSettings>) {
  const value = JSON.stringify({ ...(await getCatalogSettings()), ...patch });
  await db.insert(appSettings).values({ key: SETTINGS_KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
}

export const setCatalogAutoUpdate = (autoUpdate: boolean) => saveSettings({ autoUpdate });

async function download(fetcher: typeof fetch, url: string): Promise<Uint8Array> {
  const res = await fetcher(url, { signal: AbortSignal.timeout(15_000), headers: { accept: "application/json, text/plain" } });
  if (!res.ok) throw new Error(`the server answered ${res.status} for ${new URL(url).pathname}`);
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) throw new Error("the catalog file is too large");
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_BYTES) throw new Error("the catalog file is too large");
  return bytes;
}

/** Download, verify and merge the signed catalog. The signature is checked on the raw bytes before the file is read as JSON. */
export async function checkCatalog(opts: { fetcher?: typeof fetch } = {}): Promise<CheckResult> {
  const result = await (async (): Promise<CheckResult> => {
    const key = catalogPublicKey();
    if (!key) return { ok: false, changed: false, message: "No catalog signing key is set, so a downloaded catalog cannot be trusted and none is applied" };
    try {
      const fetcher = opts.fetcher ?? fetch;
      const url = catalogUrl();
      const [bytes, sig] = await Promise.all([download(fetcher, url), download(fetcher, `${url}.sig`)]);
      if (!verifyCatalogSignature(bytes, new TextDecoder().decode(sig), key)) return { ok: false, changed: false, message: "The catalog's signature does not match, so it was ignored" };
      const parsed = catalogFileSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
      if (!parsed.success) return { ok: false, changed: false, message: `The catalog is not valid: ${parsed.error.issues[0]?.message ?? "unknown problem"}` };
      const applied = await applyCatalog(parsed.data);
      return { ok: true, changed: applied.applied, message: applied.applied ? `Updated to catalog ${parsed.data.version} (${applied.models} models)` : applied.reason };
    } catch (e) {
      return { ok: false, changed: false, message: `Could not check: ${e instanceof Error ? e.message : String(e)}` };
    }
  })();
  await saveSettings({ lastCheckAt: new Date().toISOString(), lastResult: result }).catch(() => undefined);
  return result;
}

/** Everything the Settings card shows. */
export async function catalogStatus() {
  const [state, settings, quirks, counts] = await Promise.all([
    getCatalogState(),
    getCatalogSettings(),
    getCatalogQuirks(),
    db.select({ source: modelCatalog.source, n: sql<number>`count(*)::int` }).from(modelCatalog).groupBy(modelCatalog.source),
  ]);
  const by = Object.fromEntries(counts.map((c) => [c.source, c.n]));
  return {
    version: state?.version ?? null,
    generatedAt: state?.generatedAt ?? null,
    appliedAt: state?.appliedAt ?? null,
    autoUpdate: settings.autoUpdate,
    lastCheckAt: settings.lastCheckAt,
    lastResult: settings.lastResult,
    keyConfigured: !!catalogPublicKey(),
    url: catalogUrl(),
    models: { derived: by.derived ?? 0, catalog: by.catalog ?? 0, user: by.user ?? 0 },
    quirks,
    limits: catalogInfo(), // the published-limits file (free-limits.json)
  };
}

/** Wake hourly; check at most every 12 hours (twice a day), even across restarts. Does nothing while automatic updates are off. */
export function startCatalogJob() {
  const tick = async () => {
    try {
      const s = await getCatalogSettings();
      if (!s.autoUpdate) return;
      if (s.lastCheckAt && Date.now() - Date.parse(s.lastCheckAt) < EVERY_MS - 60_000) return;
      await checkCatalog();
    } catch (e) {
      console.error("catalog check failed", e);
    }
  };
  setTimeout(tick, 5 * 60_000).unref();
  setInterval(tick, 3600_000).unref();
}
