import { and, asc, eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import { fallbackConfig, profileModels, profiles, providers, unifiedGroups, unifiedGroupMembers } from "../../db/schema.js";
import type { StrategyName } from "./scoring.js";

/**
 * Where a request's candidate models come from under the bandit engine, in this order:
 *   `auto:<profile>`            the models of that named profile
 *   `auto`, `auto:smart|fast|...` the active profile, else the global fallback chain
 *   a unified-group name         the members of that group only (a request for it never fails over to a different model)
 * Returns null when the name is none of these, so the usual route lookup carries on.
 */
export type ChainTarget = { providerId: number; upstreamModel: string; accountId: null; position: number };
export type Chain = { source: "profile" | "fallback" | "group"; name: string; strategy: StrategyName; targets: ChainTarget[]; matchTier?: number };

export const SORT_ALIASES: Record<string, StrategyName> = { smart: "smartest", fast: "fastest", reliable: "reliable", balanced: "balanced", cheap: "balanced" };

export const isChainName = (model: string) => /^auto:[^\s]+$/i.test(model.trim());

/** For the `decision` strategy: a quick job wants speed, a tool-using agent wants steadiness, anything else a balance. */
export function decidePreset(r: { tokens: number; tools: boolean; vision?: boolean }): "balanced" | "fastest" | "reliable" | "smartest" {
  if (r.tools) return "reliable";
  if (r.tokens > 0 && r.tokens < 2000) return "fastest";
  if (r.tokens > 30_000) return "smartest";
  return "balanced";
}

async function profileChain(name: string): Promise<ChainTarget[] | null> {
  const [p] = await db.select().from(profiles).where(eq(profiles.name, name.toLowerCase()));
  if (!p) return null;
  const rows = await db
    .select({ providerId: profileModels.providerId, model: profileModels.model, priority: profileModels.priority })
    .from(profileModels)
    .innerJoin(providers, eq(providers.id, profileModels.providerId))
    .where(and(eq(profileModels.profileId, p.id), eq(profileModels.enabled, true), eq(providers.enabled, true)))
    .orderBy(asc(profileModels.priority), asc(profileModels.id));
  return rows.map((r, i) => ({ providerId: r.providerId, upstreamModel: r.model, accountId: null, position: i }));
}

async function fallbackChain(): Promise<ChainTarget[]> {
  const rows = await db
    .select({ providerId: fallbackConfig.providerId, model: fallbackConfig.model })
    .from(fallbackConfig)
    .innerJoin(providers, eq(providers.id, fallbackConfig.providerId))
    .where(and(eq(fallbackConfig.enabled, true), eq(providers.enabled, true)))
    .orderBy(asc(fallbackConfig.priority), asc(fallbackConfig.id));
  return rows.map((r, i) => ({ providerId: r.providerId, upstreamModel: r.model, accountId: null, position: i }));
}

async function activeProfileChain(): Promise<{ name: string; targets: ChainTarget[] } | null> {
  const [p] = await db.select().from(profiles).where(eq(profiles.active, true));
  if (!p) return null;
  const targets = await profileChain(p.name);
  return targets?.length ? { name: p.name, targets } : null;
}

export async function resolveRoutingChain(model: string): Promise<Chain | null> {
  const m = model.trim().toLowerCase();
  // a unified group: its own members, strictly
  const [g] = await db.select().from(unifiedGroups).where(and(eq(unifiedGroups.slug, m), eq(unifiedGroups.enabled, true)));
  if (g) {
    const rows = await db
      .select({ providerId: unifiedGroupMembers.providerId, model: unifiedGroupMembers.model })
      .from(unifiedGroupMembers)
      .innerJoin(providers, eq(providers.id, unifiedGroupMembers.providerId))
      .where(and(eq(unifiedGroupMembers.groupId, g.id), eq(providers.enabled, true)))
      .orderBy(asc(unifiedGroupMembers.id));
    return { source: "group", name: g.slug, strategy: "balanced", targets: rows.map((r, i) => ({ providerId: r.providerId, upstreamModel: r.model, accountId: null, position: i })), matchTier: 1 };
  }
  if (m !== "auto" && !isChainName(m)) return null;
  const word = m === "auto" ? "" : m.slice(5);
  const strategy = SORT_ALIASES[word];
  if (word && !strategy) {
    // a named profile
    const targets = await profileChain(word);
    return targets ? { source: "profile", name: word, strategy: "balanced", targets } : null;
  }
  const active = await activeProfileChain();
  if (active) return { source: "profile", name: active.name, strategy: strategy ?? "balanced", targets: active.targets };
  return { source: "fallback", name: word || "auto", strategy: strategy ?? "balanced", targets: await fallbackChain() };
}
