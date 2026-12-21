import type { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { asc, eq, inArray, ne } from "drizzle-orm";
import { db } from "../db/client.js";
import { fallbackConfig, profileModels, profiles, providers } from "../db/schema.js";
import { KEY_SELECTIONS, getRoutingSettings, setRoutingSettings } from "../lib/routing-settings.js";

const idParam = (c: { req: { param: (k: string) => string } }) => Number(c.req.param("id"));

/** `auto:<name>` already means something for these names, so a profile cannot take them. */
export const RESERVED_PROFILE_NAMES = ["smart", "fast", "cheap", "reliable", "balanced"];
const chainModel = z.object({ providerId: z.number().int().positive(), model: z.string().min(1).max(300), enabled: z.boolean().optional() });
const chain = z.array(chainModel).max(500);
const profileName = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9_-]{0,39}$/i, "Use letters, digits, - and _ (up to 40), so the name works as auto:<name>")
  .refine((n) => !RESERVED_PROFILE_NAMES.includes(n.toLowerCase()), "That name is already used by auto:<name>");

/** Providers named in a chain must exist, so a bad id is a clear 400 and not a database error. */
async function unknownProviders(list: { providerId: number }[]) {
  const ids = [...new Set(list.map((m) => m.providerId))];
  if (!ids.length) return [];
  const have = new Set((await db.select({ id: providers.id }).from(providers).where(inArray(providers.id, ids))).map((p) => p.id));
  return ids.filter((id) => !have.has(id));
}

async function profileWithModels(id: number) {
  const [p] = await db.select().from(profiles).where(eq(profiles.id, id));
  if (!p) return null;
  const models = await db
    .select({ providerId: profileModels.providerId, providerName: providers.name, model: profileModels.model, priority: profileModels.priority, enabled: profileModels.enabled })
    .from(profileModels)
    .innerJoin(providers, eq(providers.id, profileModels.providerId))
    .where(eq(profileModels.profileId, id))
    .orderBy(asc(profileModels.priority), asc(profileModels.id));
  return { ...p, alias: `auto:${p.name}`, models };
}

async function replaceProfileModels(profileId: number, list: z.infer<typeof chain>) {
  await db.delete(profileModels).where(eq(profileModels.profileId, profileId));
  const seen = new Set<string>();
  const rows = list
    .filter((m) => !seen.has(`${m.providerId}:${m.model}`) && seen.add(`${m.providerId}:${m.model}`))
    .map((m, i) => ({ profileId, providerId: m.providerId, model: m.model, priority: i, enabled: m.enabled ?? true }));
  if (rows.length) await db.insert(profileModels).values(rows);
}

/** The global fallback chain, named profiles (`auto:<name>`) and the routing engine's settings. */
export function mountChains(admin: Hono<any>) {
  admin.get("/fallback", async (c) => {
    const models = await db
      .select({ providerId: fallbackConfig.providerId, providerName: providers.name, model: fallbackConfig.model, priority: fallbackConfig.priority, enabled: fallbackConfig.enabled })
      .from(fallbackConfig)
      .innerJoin(providers, eq(providers.id, fallbackConfig.providerId))
      .orderBy(asc(fallbackConfig.priority), asc(fallbackConfig.id));
    return c.json({ models });
  });

  // Replace the whole chain; the order of the list is the order models are tried in.
  admin.put("/fallback", zValidator("json", z.object({ models: chain })), async (c) => {
    const { models } = c.req.valid("json");
    const bad = await unknownProviders(models);
    if (bad.length) return c.json({ error: `Unknown provider id: ${bad.join(", ")}` }, 400);
    await db.delete(fallbackConfig);
    const seen = new Set<string>();
    const rows = models
      .filter((m) => !seen.has(`${m.providerId}:${m.model}`) && seen.add(`${m.providerId}:${m.model}`))
      .map((m, i) => ({ providerId: m.providerId, model: m.model, priority: i, enabled: m.enabled ?? true }));
    if (rows.length) await db.insert(fallbackConfig).values(rows);
    return c.json({ saved: rows.length });
  });

  admin.get("/profiles", async (c) => {
    const all = await db.select({ id: profiles.id }).from(profiles).orderBy(asc(profiles.name));
    const out = [];
    for (const { id } of all) out.push(await profileWithModels(id));
    return c.json({ profiles: out });
  });

  admin.post("/profiles", zValidator("json", z.object({ name: profileName, description: z.string().max(300).optional(), models: chain.optional() })), async (c) => {
    const b = c.req.valid("json");
    const [dupe] = await db.select({ id: profiles.id }).from(profiles).where(eq(profiles.name, b.name));
    if (dupe) return c.json({ error: "A profile with that name already exists" }, 409);
    const bad = await unknownProviders(b.models ?? []);
    if (bad.length) return c.json({ error: `Unknown provider id: ${bad.join(", ")}` }, 400);
    const [p] = await db.insert(profiles).values({ name: b.name, description: b.description ?? "" }).returning();
    await replaceProfileModels(p!.id, b.models ?? []);
    return c.json(await profileWithModels(p!.id), 201);
  });

  admin.put("/profiles/:id", zValidator("json", z.object({ name: profileName.optional(), description: z.string().max(300).optional(), active: z.boolean().optional(), models: chain.optional() })), async (c) => {
    const id = idParam(c);
    const b = c.req.valid("json");
    const [p] = await db.select().from(profiles).where(eq(profiles.id, id));
    if (!p) return c.json({ error: "No such profile" }, 404);
    if (b.name && b.name !== p.name) {
      const [dupe] = await db.select({ id: profiles.id }).from(profiles).where(eq(profiles.name, b.name));
      if (dupe) return c.json({ error: "A profile with that name already exists" }, 409);
    }
    const bad = await unknownProviders(b.models ?? []);
    if (bad.length) return c.json({ error: `Unknown provider id: ${bad.join(", ")}` }, 400);
    // at most one profile is active: the chain `auto` follows
    if (b.active) await db.update(profiles).set({ active: false }).where(ne(profiles.id, id));
    const set = { ...(b.name ? { name: b.name } : {}), ...(b.description !== undefined ? { description: b.description } : {}), ...(b.active !== undefined ? { active: b.active } : {}) };
    if (Object.keys(set).length) await db.update(profiles).set(set).where(eq(profiles.id, id));
    if (b.models) await replaceProfileModels(id, b.models);
    return c.json(await profileWithModels(id));
  });

  admin.delete("/profiles/:id", async (c) => {
    const id = idParam(c);
    const gone = await db.delete(profiles).where(eq(profiles.id, id)).returning({ id: profiles.id });
    return gone.length ? c.json({ deleted: id }) : c.json({ error: "No such profile" }, 404);
  });

  admin.get("/routing-settings", async (c) => c.json({ settings: await getRoutingSettings(), keySelections: KEY_SELECTIONS }));
  admin.put("/routing-settings", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "Send a JSON object of settings" }, 400);
    return c.json({ settings: await setRoutingSettings(body), keySelections: KEY_SELECTIONS });
  });
}
