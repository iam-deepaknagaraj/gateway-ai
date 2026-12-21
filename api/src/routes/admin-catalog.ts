import type { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { catalogStatus, checkCatalog, setCatalogAutoUpdate } from "../gateway/catalog-sync.js";
import { seedCatalog } from "../gateway/catalog-seed.js";
import { updateCatalog } from "../providers/free-limits.js";

/** The model catalog: what version is in use, whether it updates by itself, and a way to check right now. */
export function mountCatalog(admin: Hono<any>) {
  admin.get("/catalog", async (c) => c.json(await catalogStatus()));

  admin.put("/catalog/settings", zValidator("json", z.object({ autoUpdate: z.boolean() })), async (c) => {
    await setCatalogAutoUpdate(c.req.valid("json").autoUpdate);
    return c.json(await catalogStatus());
  });

  // "Check now": the signed model catalog, and the published-limits file the earlier "Update catalog" button fetched.
  admin.post("/catalog/check", async (c) => {
    const [catalog, limits] = await Promise.all([checkCatalog(), updateCatalog()]);
    await seedCatalog().catch(() => undefined);
    return c.json({ catalog, limits: { ok: limits.ok, changed: limits.changed, message: limits.message }, status: await catalogStatus() });
  });
}
