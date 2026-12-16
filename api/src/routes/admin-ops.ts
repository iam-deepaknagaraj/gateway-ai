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

const idParam = (c: { req: { param: (k: string) => string } }) => Number(c.req.param("id"));

const limits = {
  rpm: z.number().int().positive().nullable().optional(),
  dailyTokens: z.number().int().positive().nullable().optional(),
  dailyBudgetUsd: z.number().positive().nullable().optional(),
  allowedModels: z.array(z.string().min(1)).nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
};
const toRow = ({ expiresAt, allowedModels, ...rest }: { expiresAt?: string | null; allowedModels?: string[] | null; [k: string]: unknown }) => ({
  ...rest,
  ...(expiresAt !== undefined ? { expiresAt: expiresAt ? new Date(expiresAt) : null } : {}),
  ...(allowedModels !== undefined ? { allowedModels: allowedModels && allowedModels.length ? allowedModels : null } : {}),
});

type Alert = { level: "error" | "warn" | "info"; kind: string; title: string; detail: string; link: string };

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

  /* ───────── things that need attention ───────── */
  admin.get("/alerts", async (c) => {
    const alerts: Alert[] = [];
    const now = Date.now();
    const [accs, provs, keys, spend] = await Promise.all([db.select().from(accounts).where(eq(accounts.enabled, true)), db.select().from(providers), db.select().from(gatewayKeys), monthSpend()]);
    const pname = new Map(provs.map((p) => [p.id, p.name]));
    const label = (a: (typeof accs)[number]) => `${pname.get(a.providerId) ?? "?"} · ${a.label}`;
    const rejected = await db
      .select({ id: usageLogs.accountId, n: sql<number>`count(*)::int` })
      .from(usageLogs)
      .where(and(gte(usageLogs.ts, sql`now() - interval '1 hour'`), inArray(usageLogs.status, [401, 403]), sql`${usageLogs.accountId} is not null`))
      .groupBy(usageLogs.accountId);
    const rejectedBy = new Map(rejected.map((r) => [r.id, r.n]));

    for (const a of accs) {
      const link = `/providers/${a.providerId}`;
      const used = spend.get(a.id) ?? 0;
      if (a.monthlyBudgetUsd) {
        const pct = (used / a.monthlyBudgetUsd) * 100;
        if (pct >= 100) alerts.push({ level: "error", kind: "budget", title: `${label(a)} reached its monthly budget`, detail: `$${used.toFixed(2)} of $${a.monthlyBudgetUsd}. The gateway has stopped using this account until next month.`, link });
        else if (pct >= 80) alerts.push({ level: "warn", kind: "budget", title: `${label(a)} used ${Math.round(pct)}% of its monthly budget`, detail: `$${used.toFixed(2)} of $${a.monthlyBudgetUsd}.`, link });
      }
      if (rejectedBy.get(a.id)) alerts.push({ level: "error", kind: "key", title: `${label(a)}: the provider rejected the API key`, detail: `${rejectedBy.get(a.id)} request(s) in the last hour got 401/403. The key may be invalid or expired.`, link });
      if (a.cooldownUntil && a.cooldownUntil.getTime() > now) alerts.push({ level: "warn", kind: "cooldown", title: `${label(a)} is cooling down`, detail: `Skipped until ${a.cooldownUntil.toLocaleTimeString()} after errors or a rate limit.`, link });
      const fresh = a.rlUpdatedAt && now - a.rlUpdatedAt.getTime() < 10 * 60_000;
      if (fresh && a.rlReqLimit && a.rlReqRemaining != null && a.rlReqRemaining / a.rlReqLimit <= 0.1 && a.rlReqRemaining > 0) alerts.push({ level: "warn", kind: "quota", title: `${label(a)} is nearly out of requests`, detail: `The provider reports ${a.rlReqRemaining} of ${a.rlReqLimit} left in this window.`, link });
    }
    for (const k of keys.filter((k) => !k.revokedAt)) {
      const link = "/keys";
      if (k.expiresAt) {
        const days = (k.expiresAt.getTime() - now) / 86_400_000;
        if (days <= 0) alerts.push({ level: "warn", kind: "key-expiry", title: `Gateway key "${k.name}" has expired`, detail: "Clients using it now get 401.", link });
        else if (days <= 3) alerts.push({ level: "info", kind: "key-expiry", title: `Gateway key "${k.name}" expires in ${Math.ceil(days)} day(s)`, detail: "Create a new key and update your clients.", link });
      }
      if (k.dailyTokens || k.dailyBudgetUsd) {
        const u = await keyUsage(k.id);
        if (k.dailyTokens && u.tokens >= k.dailyTokens * 0.8) alerts.push({ level: u.tokens >= k.dailyTokens ? "error" : "warn", kind: "key-limit", title: `Key "${k.name}" ${u.tokens >= k.dailyTokens ? "hit" : "is near"} its daily token limit`, detail: `${u.tokens.toLocaleString()} of ${k.dailyTokens.toLocaleString()} tokens in the last 24 hours.`, link });
        if (k.dailyBudgetUsd && u.cost >= k.dailyBudgetUsd * 0.8) alerts.push({ level: u.cost >= k.dailyBudgetUsd ? "error" : "warn", kind: "key-limit", title: `Key "${k.name}" ${u.cost >= k.dailyBudgetUsd ? "hit" : "is near"} its daily budget`, detail: `$${u.cost.toFixed(2)} of $${k.dailyBudgetUsd} in the last 24 hours.`, link });
      }
    }
    const rank = { error: 0, warn: 1, info: 2 } as const;
    return c.json(alerts.sort((a, b) => rank[a.level] - rank[b.level]));
  });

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
