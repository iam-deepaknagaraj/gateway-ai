import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { accounts, gatewayKeys, providers, usageLogs } from "../db/schema.js";
import { monthSpend } from "./limits.js";
import { limitsFor } from "./model-limits.js";

const num = (expr: ReturnType<typeof sql>) => sql<number>`coalesce(${expr}, 0)::float8`;
const sums = {
  requests: num(sql`count(*)`),
  ok: num(sql`count(*) filter (where ${usageLogs.status} between 200 and 299)`),
  tokensIn: num(sql`sum(${usageLogs.tokensIn})`),
  tokensOut: num(sql`sum(${usageLogs.tokensOut})`),
  cost: num(sql`sum(${usageLogs.cost})`),
};

/**
 * Token usage for the last `days` days (0 = everything), grouped by time, model, account and gateway key, together with
 * what each account and key still has available. `tz` is the viewer's offset from UTC in minutes, so days are theirs.
 */
export async function usageReport(days: number, tz: number) {
  const since = days > 0 ? gte(usageLogs.ts, sql.raw(`now() - interval '${Math.trunc(days)} days'`)) : undefined;
  const unit = days === 1 ? "hour" : "day";
  const bucket = sql.raw(`date_trunc('${unit}', "usage_logs"."ts" + interval '${Math.trunc(tz)} minutes')`);
  const day = sql<string>`to_char(${bucket}, 'YYYY-MM-DD"T"HH24:MI')`;
  const lastDay = gte(usageLogs.ts, sql`now() - interval '1 day'`);

  const part = (key: string) => num(sql`sum((${usageLogs.tokenParts}->>${sql.raw(`'${key}'`)})::float8)`);
  const [[parts], [totals], series, models, byAccount, byKey, key24h, acc24h, acc1h, accs, provs, keys, spend] = await Promise.all([
    db
      .select({ requests: num(sql`count(${usageLogs.tokenParts})`), system: part("system"), tools: part("tools"), history: part("history"), toolResults: part("toolResults"), latest: part("latest"), saved: num(sql`sum(${usageLogs.savedTokens})`) })
      .from(usageLogs)
      .where(since),
    db.select({ ...sums, unpriced: num(sql`count(*) filter (where ${usageLogs.cost} is null and coalesce(${usageLogs.tokensIn},0) + coalesce(${usageLogs.tokensOut},0) > 0)`) }).from(usageLogs).where(since),
    db.select({ at: day, ...sums }).from(usageLogs).where(since).groupBy(bucket).orderBy(bucket),
    db
      .select({ accountId: usageLogs.accountId, requested: usageLogs.model, upstream: usageLogs.upstreamModel, ...sums })
      .from(usageLogs)
      .where(since)
      .groupBy(usageLogs.accountId, usageLogs.model, usageLogs.upstreamModel)
      .orderBy(desc(sql`coalesce(sum(${usageLogs.tokensIn}),0) + coalesce(sum(${usageLogs.tokensOut}),0)`), desc(sql`count(*)`))
      .limit(500),
    db.select({ id: usageLogs.accountId, ...sums }).from(usageLogs).where(since).groupBy(usageLogs.accountId),
    db.select({ id: usageLogs.gatewayKeyId, ...sums }).from(usageLogs).where(since).groupBy(usageLogs.gatewayKeyId),
    db.select({ id: usageLogs.gatewayKeyId, ...sums }).from(usageLogs).where(lastDay).groupBy(usageLogs.gatewayKeyId),
    db.select({ id: usageLogs.accountId, ...sums }).from(usageLogs).where(lastDay).groupBy(usageLogs.accountId),
    db.select({ id: usageLogs.accountId, ...sums }).from(usageLogs).where(gte(usageLogs.ts, sql`now() - interval '1 hour'`)).groupBy(usageLogs.accountId),
    db.select().from(accounts),
    db.select().from(providers),
    db.select().from(gatewayKeys),
    monthSpend(),
  ]);

  const resting = [...(await limitsFor(accs.map((a) => a.id))).values()];
  const used = new Map(byAccount.map((r) => [r.id, r]));
  const today = new Map(acc24h.map((r) => [r.id, r]));
  const hour = new Map(acc1h.map((r) => [r.id, r]));
  const provName = new Map(provs.map((p) => [p.id, p.name]));
  const none = { requests: 0, ok: 0, tokensIn: 0, tokensOut: 0, cost: 0 };

  return {
    days,
    unit,
    totals,
    parts,
    series,
    models: models.map((m) => {
      const a = accs.find((x) => x.id === m.accountId);
      return { ...m, account: a?.label ?? null, provider: a ? (provName.get(a.providerId) ?? null) : null };
    }),
    accounts: accs.map((a) => ({
      id: a.id,
      label: a.label,
      provider: provName.get(a.providerId) ?? a.label,
      enabled: a.enabled,
      used: { ...none, ...used.get(a.id) },
      tokens24h: (today.get(a.id)?.tokensIn ?? 0) + (today.get(a.id)?.tokensOut ?? 0),
      requests24h: today.get(a.id)?.requests ?? 0,
      // the recent pace, for saying when a daily limit would run out
      tokens1h: (hour.get(a.id)?.tokensIn ?? 0) + (hour.get(a.id)?.tokensOut ?? 0),
      requests1h: hour.get(a.id)?.requests ?? 0,
      // what the provider last said in its rate-limit headers (null = it doesn't say)
      tokLimit: a.rlTokLimit,
      tokRemaining: a.rlTokRemaining,
      reqLimit: a.rlReqLimit,
      reqRemaining: a.rlReqRemaining,
      reportedAt: a.rlUpdatedAt,
      resetAt: a.rlResetAt,
      // your own caps
      rpd: a.rpd,
      tpd: a.tpd,
      restingModels: resting.filter((l) => l.accountId === a.id && l.cooldownUntil && l.cooldownUntil.getTime() > Date.now()).length,
      monthlyBudgetUsd: a.monthlyBudgetUsd,
      monthSpendUsd: spend.get(a.id) ?? 0,
      cooldownUntil: a.cooldownUntil,
    })),
    keys: keys
      .map((k) => {
        const u = { ...none, ...byKey.find((r) => r.id === k.id) };
        const d = key24h.find((r) => r.id === k.id);
        return { id: k.id, name: k.name, used: u, tokens24h: (d?.tokensIn ?? 0) + (d?.tokensOut ?? 0), dailyTokens: k.dailyTokens, dailyBudgetUsd: k.dailyBudgetUsd, cost24h: d?.cost ?? 0 };
      })
      .filter((k) => k.used.requests > 0 || k.dailyTokens != null || k.dailyBudgetUsd != null),
  };
}
