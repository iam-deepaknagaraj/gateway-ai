import { and, eq, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { accountModels, accounts, modelCatalog, providers } from "../db/schema.js";
import { modelLimits as publishedLimits } from "../providers/free-limits.js";
import { platformOf } from "./catalog.js";
import { intelligenceOf, tierOf } from "./ranking.js";
import { NICHE, NON_CHAT } from "./route-planner.js";

/**
 * Fill `model_catalog` with what the app can work out for the chat models it already knows: a size tier and an intelligence
 * rank (from the model's name, the way Gateway has always scored it), the limits its provider publishes, and the context
 * window the provider reported. These rows are marked `derived`. A row from the signed catalog or one edited by hand is never
 * changed here, and a catalog update replaces a derived row with better data.
 */
export async function seedCatalog(): Promise<{ seeded: number }> {
  const rows = await db
    .select({ model: accountModels.model, context: accountModels.contextWindow, baseUrl: providers.baseUrl, name: providers.name })
    .from(accountModels)
    .innerJoin(accounts, eq(accounts.id, accountModels.accountId))
    .innerJoin(providers, eq(providers.id, accounts.providerId))
    .where(and(eq(accountModels.available, true), eq(accounts.enabled, true)));

  // one entry per platform and model; a context window is the largest any key reported
  const byKey = new Map<string, { platform: string; model: string; baseUrl: string; context: number | null }>();
  for (const r of rows) {
    if (NON_CHAT.test(r.model) || NICHE.test(r.model)) continue;
    const platform = platformOf(r);
    if (!platform) continue;
    const key = `${platform}\u0000${r.model.toLowerCase()}`;
    const prev = byKey.get(key);
    byKey.set(key, { platform, model: prev?.model ?? r.model, baseUrl: prev?.baseUrl ?? r.baseUrl, context: Math.max(r.context ?? 0, prev?.context ?? 0) || null });
  }

  // rank inside each platform: 1 = the smartest by name, ties broken alphabetically so the order is stable
  const perPlatform = new Map<string, { platform: string; model: string; baseUrl: string; context: number | null }[]>();
  for (const e of byKey.values()) perPlatform.set(e.platform, [...(perPlatform.get(e.platform) ?? []), e]);
  const values: (typeof modelCatalog.$inferInsert)[] = [];
  for (const list of perPlatform.values()) {
    list.sort((a, b) => intelligenceOf(b.model) - intelligenceOf(a.model) || a.model.localeCompare(b.model));
    list.forEach((e, i) => {
      const pub = publishedLimits(e.baseUrl, e.model);
      values.push({
        platform: e.platform,
        modelId: e.model,
        displayName: e.model,
        intelligenceRank: i + 1,
        sizeLabel: tierOf(e.model),
        rpm: pub?.rpm ?? null,
        rpd: pub?.rpd ?? null,
        tpm: pub?.tpm ?? null,
        tpd: pub?.tpd ?? null,
        contextWindow: e.context,
        source: "derived",
      });
    });
  }

  for (let i = 0; i < values.length; i += 200) {
    await db
      .insert(modelCatalog)
      .values(values.slice(i, i + 200))
      .onConflictDoUpdate({
        target: [modelCatalog.platform, modelCatalog.modelId, modelCatalog.endpointScope],
        set: {
          intelligenceRank: sql`excluded.intelligence_rank`,
          sizeLabel: sql`excluded.size_label`,
          rpm: sql`excluded.rpm`,
          rpd: sql`excluded.rpd`,
          tpm: sql`excluded.tpm`,
          tpd: sql`excluded.tpd`,
          contextWindow: sql`coalesce(excluded.context_window, ${modelCatalog.contextWindow})`,
          updatedAt: new Date(),
        },
        setWhere: sql`${modelCatalog.source} = 'derived'`,
      });
  }
  return { seeded: values.length };
}
