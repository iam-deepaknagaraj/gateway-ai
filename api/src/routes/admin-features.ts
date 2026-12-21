/** Alerts, masking, the prompt library and per-project reports. */
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { and, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client.js";
import { appSettings, usageLogs } from "../db/schema.js";
import { currentAlerts, postWebhook, setWebhookUrl, webhookUrl } from "../gateway/alerts.js";
import { getMasking, setMasking } from "../gateway/masking.js";
import type { AuthEnv } from "../lib/admin-auth.js";

export const features = new Hono<AuthEnv>();

features.get("/alerts", async (c) => c.json(await currentAlerts()));

const host = async () => {
  const url = await webhookUrl();
  return { webhookHost: url ? new URL(url).host : null };
};
features.get("/alert-settings", async (c) => c.json(await host()));
features.put("/alert-settings", zValidator("json", z.object({ webhookUrl: z.string().url().max(2000).regex(/^https?:\/\//i, "Use an http or https address").nullable() })), async (c) => {
  await setWebhookUrl(c.req.valid("json").webhookUrl);
  return c.json(await host());
});
features.post("/alert-settings/test", async (c) => {
  const url = await webhookUrl();
  if (!url) return c.json({ error: "Save a webhook address first" }, 400);
  try {
    await postWebhook(url, [{ id: "test", level: "warning", title: "Test alert", detail: "Gateway can reach this webhook." }]);
    return c.json({ ok: true });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Could not reach the webhook" }, 502);
  }
});

features.get("/masking", async (c) => c.json(await getMasking()));
features.put("/masking", zValidator("json", z.object({ secrets: z.boolean().optional(), personal: z.boolean().optional() })), async (c) => {
  await setMasking({ ...(await getMasking()), ...c.req.valid("json") });
  return c.json(await getMasking());
});

const promptList = z.array(z.object({ name: z.string().min(1).max(80), text: z.string().min(1).max(8000) })).max(100);
features.get("/prompts", async (c) => {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, "prompts"));
  return c.json(row ? JSON.parse(row.value) : []);
});
features.put("/prompts", zValidator("json", promptList), async (c) => {
  const value = JSON.stringify(c.req.valid("json"));
  await db.insert(appSettings).values({ key: "prompts", value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  return c.json(c.req.valid("json"));
});

/** One project's (gateway key's) use over the last N days, by the model that answered. */
features.get("/keys/:id/report", async (c) => {
  const id = Number(c.req.param("id"));
  const days = Math.min(90, Math.max(1, Number(c.req.query("days")) || 30));
  if (!Number.isInteger(id)) return c.json({ error: "not found" }, 404);
  const rows = await db
    .select({
      model: sql<string>`coalesce(${usageLogs.upstreamModel}, ${usageLogs.model})`,
      requests: sql<number>`count(*)::int`,
      errors: sql<number>`count(*) filter (where ${usageLogs.status} >= 400)::int`,
      tokens: sql<number>`coalesce(sum(coalesce(${usageLogs.tokensIn},0) + coalesce(${usageLogs.tokensOut},0)),0)::float8`,
      cost: sql<number>`coalesce(sum(${usageLogs.cost}),0)::float8`,
    })
    .from(usageLogs)
    .where(and(eq(usageLogs.gatewayKeyId, id), gte(usageLogs.ts, sql`now() - make_interval(days => ${days})`)))
    .groupBy(sql`1`)
    .orderBy(sql`2 desc`);
  return c.json(rows);
});
