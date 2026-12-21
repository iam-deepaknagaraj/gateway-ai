import { createPublicKey, verify } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client.js";
import { appSettings, modelCatalog } from "../db/schema.js";

/**
 * The model catalog as a file, in the shape freellmapi uses: one list of models (rank, size tier, speed rank, limits, monthly
 * token budget, context window, capabilities) and a list of advisories ("quirks"). It is published as `catalog.json` with a
 * detached Ed25519 signature `catalog.json.sig`; the app checks the signature before it even parses the file.
 *
 * Rule R4 of the redesign: a limit or budget is only accepted with the page it was read from and the day it was checked.
 */
const url = z.string().url().max(500);
const limit = z.number().int().positive().max(1_000_000_000_000).optional();

export const catalogModelSchema = z
  .object({
    platform: z.string().min(1).max(80), // the provider preset id, for example "groq"
    modelId: z.string().min(1).max(300),
    endpointScope: z.string().max(300).optional(),
    displayName: z.string().max(200).optional(),
    intelligenceRank: z.number().int().min(1).max(1000).optional(), // 1 = best, within the provider
    sizeLabel: z.enum(["Frontier", "Large", "Medium", "Small"]).optional(),
    speedRank: z.number().int().min(1).max(11).optional(), // 1 = fastest
    limits: z.object({ rpm: limit, rpd: limit, tpm: limit, tpd: limit }).optional(),
    monthlyTokenBudget: z.string().max(80).optional(),
    contextWindow: z.number().int().positive().optional(),
    supportsVision: z.boolean().nullable().optional(),
    supportsTools: z.boolean().nullable().optional(),
    modality: z.enum(["text", "image", "video", "audio", "embedding", "transcription"]).optional(),
    enabled: z.boolean().optional(),
    source: url.optional(), // where the limits and budget were read
    checked: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), // the day they were read
  })
  .refine(
    (m) => {
      const states = (m.limits && Object.values(m.limits).some((v) => v != null)) || !!m.monthlyTokenBudget;
      return !states || (!!m.source && !!m.checked);
    },
    { message: "A model with limits or a monthly token budget needs `source` (the page it came from) and `checked` (the day)" },
  );

export const catalogQuirkSchema = z.object({
  platform: z.string().min(1).max(80),
  modelId: z.string().max(300).optional(), // omitted = the whole provider
  severity: z.enum(["info", "warning"]).default("info"),
  note: z.string().min(1).max(400),
  source: url.optional(),
});

export const catalogFileSchema = z.object({
  version: z.string().regex(/^\d{4}\.\d{2}\.\d{2}(\.\d+)?$/, "version looks like 2026.12.18 or 2026.12.18.2"),
  generatedAt: z.string().max(40),
  models: z.array(catalogModelSchema).max(20_000),
  quirks: z.array(catalogQuirkSchema).max(2_000).default([]),
});
export type CatalogFile = z.infer<typeof catalogFileSchema>;
export type CatalogQuirk = z.infer<typeof catalogQuirkSchema>;

/** Negative if a is older than b, 0 if equal, positive if newer. Compares each dot-separated number. */
export function compareCatalogVersions(a: string, b: string): number {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** True when `signature` (base64) is a valid Ed25519 signature of exactly `bytes` by `publicKey` (base64 of the SPKI DER). */
export function verifyCatalogSignature(bytes: Uint8Array, signature: string, publicKey: string): boolean {
  if (!publicKey || !signature) return false;
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
    return verify(null, bytes, key, Buffer.from(signature.trim(), "base64"));
  } catch {
    return false;
  }
}

/** The public key that catalogs must be signed with. Empty until the owner sets one: then no downloaded catalog is accepted. */
export const BUILT_IN_CATALOG_KEY = "MCowBQYDK2VwAyEA28IRGqSwK5SkW8fHW8b8l0S2OQEN0jsZXD+frkVptI8=";
export const catalogPublicKey = () => process.env.CATALOG_PUBLIC_KEY?.trim() || BUILT_IN_CATALOG_KEY;

const STATE_KEY = "catalog-state";
const QUIRKS_KEY = "catalog-quirks";
export type CatalogState = { version: string; generatedAt: string; appliedAt: string };

const safeJson = <T>(s: string | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

export async function getCatalogState(): Promise<CatalogState | null> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, STATE_KEY));
  return safeJson<CatalogState | null>(row?.value, null);
}

export async function getCatalogQuirks(): Promise<CatalogQuirk[]> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, QUIRKS_KEY));
  return safeJson<CatalogQuirk[]>(row?.value, []);
}

const put = (tx: Pick<typeof db, "insert">, key: string, value: unknown) =>
  tx.insert(appSettings).values({ key, value: JSON.stringify(value) }).onConflictDoUpdate({ target: appSettings.key, set: { value: JSON.stringify(value) } });

/**
 * Merge a catalog into `model_catalog`, all or nothing. It never goes back: a catalog that is not newer than the one applied
 * is refused. Rows edited by hand (`source = "user"`) are left alone; rows worked out by the app ("derived") and earlier catalog
 * rows are updated, and only with the fields the file gives, so a catalog that omits a rank does not erase a derived one.
 */
export async function applyCatalog(file: CatalogFile): Promise<{ applied: boolean; reason: string; models: number }> {
  const current = await getCatalogState();
  if (current && compareCatalogVersions(file.version, current.version) <= 0) {
    return { applied: false, reason: `Already on ${current.version}; ${file.version} is not newer`, models: 0 };
  }
  await db.transaction(async (tx) => {
    for (const m of file.models) {
      const given = {
        displayName: m.displayName,
        intelligenceRank: m.intelligenceRank,
        sizeLabel: m.sizeLabel,
        speedRank: m.speedRank,
        rpm: m.limits?.rpm,
        rpd: m.limits?.rpd,
        tpm: m.limits?.tpm,
        tpd: m.limits?.tpd,
        monthlyTokenBudget: m.monthlyTokenBudget,
        contextWindow: m.contextWindow,
        supportsVision: m.supportsVision,
        supportsTools: m.supportsTools,
        modality: m.modality,
        enabled: m.enabled,
      };
      const set = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined));
      await tx
        .insert(modelCatalog)
        .values({ platform: m.platform, modelId: m.modelId, endpointScope: m.endpointScope ?? "", ...set, source: "catalog" })
        .onConflictDoUpdate({
          target: [modelCatalog.platform, modelCatalog.modelId, modelCatalog.endpointScope],
          set: { ...set, source: "catalog", updatedAt: new Date() },
          setWhere: sql`${modelCatalog.source} <> 'user'`,
        });
    }
    await put(tx, QUIRKS_KEY, file.quirks);
    await put(tx, STATE_KEY, { version: file.version, generatedAt: file.generatedAt, appliedAt: new Date().toISOString() } satisfies CatalogState);
  });
  return { applied: true, reason: `Applied ${file.version}`, models: file.models.length };
}
