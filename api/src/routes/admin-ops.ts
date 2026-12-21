import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { accountModels, accounts, gatewayKeys, providers, usageLogs } from "../db/schema.js";
import { newGatewayKey, sha256 } from "../lib/crypto.js";
import { buildBackup, listBackups, readBackupFile, restoreBackup, validateBackup, writeBackupFile } from "../lib/backup.js";
import { keyUsage, monthSpend } from "../gateway/limits.js";
import { MAX_PROFILE_PROMPT } from "../gateway/client-profile.js";

const idParam = (c: { req: { param: (k: string) => string } }) => Number(c.req.param("id"));

const limits = {
  rpm: z.number().int().positive().nullable().optional(),
  dailyTokens: z.number().int().positive().nullable().optional(),
  dailyBudgetUsd: z.number().positive().nullable().optional(),
  defaultModel: z.string().max(300).nullable().optional(),
  allowedModels: z.array(z.string().min(1)).nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  systemPrompt: z.string().max(MAX_PROFILE_PROMPT).nullable().optional(), // a client profile: put in front of every request made with this key
};
const toRow = ({ expiresAt, allowedModels, systemPrompt, ...rest }: { expiresAt?: string | null; allowedModels?: string[] | null; systemPrompt?: string | null; [k: string]: unknown }) => ({
  ...rest,
  ...(systemPrompt !== undefined ? { systemPrompt: systemPrompt?.trim() ? systemPrompt.trim() : null } : {}),
  ...(expiresAt !== undefined ? { expiresAt: expiresAt ? new Date(expiresAt) : null } : {}),
  ...(allowedModels !== undefined ? { allowedModels: allowedModels && allowedModels.length ? allowedModels : null } : {}),
});


/** Gateway keys with limits and usage, prices, alerts, backups. */
export function mountOps(admin: Hono) {
  /* ───────── gateway keys ───────── */
  admin.get("/keys", async (c) => {
    const rows = await db.select().from(gatewayKeys).orderBy(desc(gatewayKeys.id));
    const usage = await Promise.all(rows.map((r) => keyUsage(r.id)));
    return c.json(rows.map(({ keyHash: _omit, ...k }, i) => ({ ...k, usage: usage[i] })));
  });
  admin.post("/keys", zValidator("json", z.object({ name: z.string().min(1), ...limits })), async (c) => {
    const { name, ...rest } = c.req.valid("json");
    const key = newGatewayKey();
    const [row] = await db.insert(gatewayKeys).values({ name, keyHash: sha256(key), ...toRow(rest) }).returning();
    return c.json({ id: row.id, name: row.name, key }, 201); // plaintext shown once
  });
  admin.patch("/keys/:id", zValidator("json", z.object({ name: z.string().min(1).optional(), ...limits })), async (c) => {
    const [row] = await db.update(gatewayKeys).set(toRow(c.req.valid("json"))).where(eq(gatewayKeys.id, idParam(c))).returning();
    if (!row) return c.json({ error: "not found" }, 404);
    const { keyHash: _omit, ...k } = row;
    return c.json(k);
  });
  admin.delete("/keys/:id", async (c) => {
    await db.update(gatewayKeys).set({ revokedAt: new Date() }).where(eq(gatewayKeys.id, idParam(c)));
    return c.body(null, 204);
  });

  /* ───────── prices (what a model costs per 1M tokens) ───────── */
  admin.patch(
    "/accounts/:id/models/price",
    zValidator("json", z.object({ model: z.string().min(1), priceIn: z.number().min(0).nullable(), priceOut: z.number().min(0).nullable() })),
    async (c) => {
      const { model, priceIn, priceOut } = c.req.valid("json");
      const manual = priceIn != null && priceOut != null;
      const done = await db
        .update(accountModels)
        .set({ priceIn, priceOut, priceManual: manual })
        .where(and(eq(accountModels.accountId, idParam(c)), eq(accountModels.model, model)))
        .returning({ id: accountModels.id });
      return done.length ? c.json({ ok: true }) : c.json({ error: "model not found" }, 404);
    },
  );

  /* ───────── backup and restore ───────── */
  admin.get("/backup", async (c) => {
    const b = await buildBackup();
    c.header("content-disposition", `attachment; filename="ai-routes-backup-${b.createdAt.slice(0, 10)}.json"`);
    return c.json(b);
  });
  admin.post("/restore", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
      validateBackup(body);
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : "Invalid backup" }, 400);
    }
    try {
      return c.json({ ok: true, restored: await restoreBackup(body) });
    } catch (e) {
      return c.json({ error: `Restore failed and nothing was changed: ${e instanceof Error ? e.message : e}` }, 500);
    }
  });
  // where the one-command editor setup lives on this computer, for the Connect page to show
  admin.get("/setup-script", (c) => {
    const path = resolve("scripts/setup.mjs");
    return c.json({ path: existsSync(path) ? path : null });
  });
  admin.get("/backups", (c) => c.json({ dir: process.env.BACKUP_DIR ?? "./data/backups", keep: Number(process.env.BACKUP_KEEP ?? 7), files: listBackups() }));
  admin.post("/backups", async (c) => c.json({ name: await writeBackupFile() }, 201));
  admin.get("/backups/:name", (c) => {
    const text = readBackupFile(c.req.param("name"));
    if (text == null) return c.json({ error: "not found" }, 404);
    c.header("content-disposition", `attachment; filename="${c.req.param("name")}"`);
    return c.body(text, 200, { "content-type": "application/json" });
  });
}
