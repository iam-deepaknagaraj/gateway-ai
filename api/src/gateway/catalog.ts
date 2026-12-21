import { db } from "../db/client.js";
import { modelCatalog } from "../db/schema.js";
import { PRESETS } from "../providers/presets.js";

/** What the catalog knows about one model. Every field may be missing: a model with no row behaves as it always did. */
export interface CatalogInfo {
  platform: string;
  displayName: string | null;
  intelligenceRank: number | null;
  sizeLabel: string | null;
  speedRank: number | null;
  rpm: number | null;
  rpd: number | null;
  tpm: number | null;
  tpd: number | null;
  monthlyTokenBudget: string;
  contextWindow: number | null;
  supportsVision: boolean | null;
  supportsTools: boolean | null;
  modality: string;
  source: string;
}

const trimUrl = (u: string) => u.trim().replace(/\/+$/, "").toLowerCase();
const byUrl = new Map(PRESETS.filter((p) => !p.baseUrl.includes("{")).map((p) => [trimUrl(p.baseUrl), p.id]));
const byName = new Map(PRESETS.map((p) => [p.name.trim().toLowerCase(), p.id]));

/** The preset id ("groq", "openrouter", ...) of a provider the user added, or null for a custom endpoint. */
export function platformOf(p: { baseUrl: string; name: string }): string | null {
  return byUrl.get(trimUrl(p.baseUrl)) ?? byName.get(p.name.trim().toLowerCase()) ?? null;
}

export const catalogKey = (platform: string, model: string) => `${platform}:${model.toLowerCase()}`;

/** Every catalog row, keyed by `platform:model` (relay rows, which have an endpoint scope, are not matched by name). */
export async function loadCatalog(): Promise<Map<string, CatalogInfo>> {
  const rows = await db.select().from(modelCatalog);
  const out = new Map<string, CatalogInfo>();
  for (const r of rows) {
    if (r.endpointScope) continue;
    out.set(catalogKey(r.platform, r.modelId), {
      platform: r.platform,
      displayName: r.displayName,
      intelligenceRank: r.intelligenceRank,
      sizeLabel: r.sizeLabel,
      speedRank: r.speedRank,
      rpm: r.rpm,
      rpd: r.rpd,
      tpm: r.tpm,
      tpd: r.tpd,
      monthlyTokenBudget: r.monthlyTokenBudget,
      contextWindow: r.contextWindow,
      supportsVision: r.supportsVision,
      supportsTools: r.supportsTools,
      modality: r.modality,
      source: r.source,
    });
  }
  return out;
}
