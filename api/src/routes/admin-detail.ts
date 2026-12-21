import type { Hono } from "hono";
import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { accounts, usageLogs } from "../db/schema.js";
import { workingModels } from "../gateway/model-overview.js";
import { rankedModels } from "../gateway/ranking.js";
import { dayStyleFor, usageCounts } from "../gateway/quota/ledger.js";
import { cooldownExpiry } from "../gateway/quota/cooldowns.js";

/** One model in detail: where it ranks, what each key has used against its limits, what is resting, and how it has done for 7 days. */
/** Models whose names say they can search the web. The provider does not report this, so it is a guess from the name. */
export const SEARCH_NAME = /search|sonar|browse|online|grounding|web/i;

export function mountDetail(admin: Hono<any>) {
  admin.get("/models/search", async (c) => {
    const all = await workingModels();
    const found = all.filter((m) => SEARCH_NAME.test(m.model)).map((m) => ({ name: m.name, model: m.model, provider: m.providerName, free: m.free, tested: m.status === "ok" }));
    return c.json({ ready: found.some((m) => m.tested), models: found, guessedFromName: true, endpoint: "/v1/search" });
  });
  admin.get("/models/detail", async (c) => {
    const providerId = Number(c.req.query("providerId"));
    const model = String(c.req.query("model") ?? "");
    if (!Number.isInteger(providerId) || !model) return c.json({ error: "Send providerId and model" }, 400);
    const ranked = (await rankedModels()).find((m) => m.providerId === providerId && m.model === model);
    if (!ranked) return c.json({ error: "No such model" }, 404);
    const now = Date.now();
    const limits = { rpm: ranked.catalog?.rpm ?? ranked.rpm ?? null, rpd: ranked.catalog?.rpd ?? null, tpm: ranked.catalog?.tpm ?? null, tpd: ranked.catalog?.tpd ?? null };
    const style = dayStyleFor(ranked.catalog?.platform);
    const keys = await db.select({ id: accounts.id, label: accounts.label, enabled: accounts.enabled, rpm: accounts.rpm, rpd: accounts.rpd }).from(accounts).where(eq(accounts.providerId, providerId)).orderBy(accounts.id);
    const perKey = await Promise.all(
      keys.map(async (k) => {
        const t = { providerId, model, accountId: k.id };
        const [used, rest] = await Promise.all([usageCounts(t, now, style), cooldownExpiry(t, now)]);
        const whole = await cooldownExpiry({ ...t, model: "*" }, now);
        const r = rest ?? whole;
        return { accountId: k.id, label: k.label, enabled: k.enabled, rpm: k.rpm, rpd: k.rpd, used, resting: r ? { until: new Date(r.expiresAt).toISOString(), source: r.source, wholeKey: !rest } : null };
      }),
    );
    const ids = keys.map((k) => k.id);
    const [stats] = ids.length
      ? await db
          .select({
            requests: sql<number>`count(*)::int`,
            ok: sql<number>`count(*) filter (where ${usageLogs.status} between 200 and 299)::int`,
            avgLatencyMs: sql<number>`coalesce(avg(${usageLogs.latencyMs}), 0)::int`,
            avgTtftMs: sql<number>`coalesce(avg(${usageLogs.ttftMs}), 0)::int`,
            tokensIn: sql<number>`coalesce(sum(${usageLogs.tokensIn}), 0)::int`,
            tokensOut: sql<number>`coalesce(sum(${usageLogs.tokensOut}), 0)::int`,
          })
          .from(usageLogs)
          .where(and(sql`${usageLogs.accountId} in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`, eq(usageLogs.upstreamModel, model), gte(usageLogs.ts, new Date(now - 7 * 86_400_000))))
      : [undefined];
    const requests = stats?.requests ?? 0;
    return c.json({
      model: ranked,
      limits,
      limitsSource: ranked.catalog?.source ?? null,
      keys: perKey,
      week: { requests, successRate: requests ? Math.round(((stats?.ok ?? 0) / requests) * 1000) / 10 : null, avgLatencyMs: stats?.avgLatencyMs ?? 0, avgTtftMs: stats?.avgTtftMs ?? 0, tokensIn: stats?.tokensIn ?? 0, tokensOut: stats?.tokensOut ?? 0 },
    });
  });
}
