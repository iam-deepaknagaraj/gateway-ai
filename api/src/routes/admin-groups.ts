import type { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { asc, eq, inArray } from "drizzle-orm";
import { db } from "../db/client.js";
import { providers, routes, unifiedGroupMembers, unifiedGroups } from "../db/schema.js";

const idParam = (c: { req: { param: (k: string) => string } }) => Number(c.req.param("id"));
/** Words the router already gives a meaning to, so a group cannot take them. */
const RESERVED = ["auto", "fusion", "merge"];
const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{0,59}$/, "Use letters, digits, . - and _ (up to 60): it is the model name your apps send")
  .refine((s) => !RESERVED.includes(s) && !s.startsWith("auto:"), "That name is already used by the router");
const member = z.object({ providerId: z.number().int().positive(), model: z.string().min(1).max(300) });
const members = z.array(member).max(50);

async function withMembers(id: number) {
  const [g] = await db.select().from(unifiedGroups).where(eq(unifiedGroups.id, id));
  if (!g) return null;
  const rows = await db
    .select({ providerId: unifiedGroupMembers.providerId, providerName: providers.name, model: unifiedGroupMembers.model })
    .from(unifiedGroupMembers)
    .innerJoin(providers, eq(providers.id, unifiedGroupMembers.providerId))
    .where(eq(unifiedGroupMembers.groupId, id))
    .orderBy(asc(unifiedGroupMembers.id));
  return { ...g, members: rows };
}

async function badProviders(list: { providerId: number }[]) {
  const ids = [...new Set(list.map((m) => m.providerId))];
  if (!ids.length) return [];
  const have = new Set((await db.select({ id: providers.id }).from(providers).where(inArray(providers.id, ids))).map((p) => p.id));
  return ids.filter((i) => !have.has(i));
}

const dedupe = (list: { providerId: number; model: string }[]) => [...new Map(list.map((m) => [`${m.providerId}:${m.model.toLowerCase()}`, m])).values()];

/** Unified groups: one logical model name that several providers serve. A request for it only ever fails over inside the group. */
export function mountGroups(admin: Hono<any>) {
  admin.get("/groups", async (c) => {
    const all = await db.select({ id: unifiedGroups.id }).from(unifiedGroups).orderBy(asc(unifiedGroups.id));
    return c.json({ groups: (await Promise.all(all.map((g) => withMembers(g.id)))).filter(Boolean) });
  });

  admin.post("/groups", zValidator("json", z.object({ slug, displayName: z.string().trim().min(1).max(100).optional(), members: members.default([]) })), async (c) => {
    const b = c.req.valid("json");
    if ((await db.select({ id: unifiedGroups.id }).from(unifiedGroups).where(eq(unifiedGroups.slug, b.slug))).length) return c.json({ error: `There is already a group called "${b.slug}"` }, 409);
    const clash = (await db.select({ alias: routes.alias }).from(routes)).some((r) => r.alias.toLowerCase() === b.slug);
    if (clash) return c.json({ error: `"${b.slug}" is already a route name. Routes win over groups, so pick another name` }, 409);
    const list = dedupe(b.members);
    const bad = await badProviders(list);
    if (bad.length) return c.json({ error: `Unknown provider id: ${bad.join(", ")}` }, 400);
    const [g] = await db.insert(unifiedGroups).values({ slug: b.slug, displayName: b.displayName ?? b.slug }).returning();
    if (list.length) await db.insert(unifiedGroupMembers).values(list.map((m) => ({ groupId: g!.id, ...m })));
    return c.json(await withMembers(g!.id), 201);
  });

  admin.put("/groups/:id", zValidator("json", z.object({ displayName: z.string().trim().min(1).max(100).optional(), enabled: z.boolean().optional(), members: members.optional() })), async (c) => {
    const id = idParam(c);
    if (!(await withMembers(id))) return c.json({ error: "No such group" }, 404);
    const b = c.req.valid("json");
    const list = b.members ? dedupe(b.members) : null;
    if (list) {
      const bad = await badProviders(list);
      if (bad.length) return c.json({ error: `Unknown provider id: ${bad.join(", ")}` }, 400);
    }
    const set = { ...(b.displayName !== undefined ? { displayName: b.displayName } : {}), ...(b.enabled !== undefined ? { enabled: b.enabled } : {}) };
    if (Object.keys(set).length) await db.update(unifiedGroups).set(set).where(eq(unifiedGroups.id, id));
    if (list) {
      await db.delete(unifiedGroupMembers).where(eq(unifiedGroupMembers.groupId, id));
      if (list.length) await db.insert(unifiedGroupMembers).values(list.map((m) => ({ groupId: id, ...m })));
    }
    return c.json(await withMembers(id));
  });

  admin.delete("/groups/:id", async (c) => {
    const id = idParam(c);
    if (!(await withMembers(id))) return c.json({ error: "No such group" }, 404);
    await db.delete(unifiedGroups).where(eq(unifiedGroups.id, id));
    return c.json({ ok: true });
  });
}
