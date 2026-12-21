/** What needs your attention: a key that keeps failing, a quota or a budget nearly used. Shown in the app, and optionally posted to a webhook. */
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { accounts, appSettings, gatewayKeys, providers, usageLogs } from "../db/schema.js";
import { decrypt, encrypt } from "../lib/crypto.js";
import { egressFetch } from "../lib/egress.js";

export type Alert = { id: string; level: "warning" | "critical"; title: string; detail: string };
const NEAR = 0.8;

export async function currentAlerts(): Promise<Alert[]> {
  const out: Alert[] = [];
  const day = gte(usageLogs.ts, sql`now() - interval '24 hours'`);
  const rows = await db.select({ a: accounts, provider: providers.name }).from(accounts).innerJoin(providers, eq(providers.id, accounts.providerId)).where(and(eq(accounts.enabled, true), eq(providers.enabled, true)));
  const share = (id: string, what: string, used: number, cap: number | null, detail: string) => {
    if (cap && used >= cap * NEAR) out.push({ id: `${id}:${used >= cap ? "full" : "near"}`, level: used >= cap ? "critical" : "warning", title: `${what} ${used >= cap ? "reached" : "nearly used"}`, detail });
  };

  for (const { a, provider } of rows) {
    const who = `${provider} · ${a.label}`;
    const last = await db.select({ status: usageLogs.status }).from(usageLogs).where(and(eq(usageLogs.accountId, a.id), day)).orderBy(desc(usageLogs.id)).limit(5);
    if (last.length >= 3 && last.slice(0, 3).every((r) => [401, 402, 403].includes(r.status))) out.push({ id: `key:${a.id}:refused`, level: "critical", title: "A key is being refused", detail: `${who}: the last requests got HTTP ${last[0]!.status}. Check or replace the key.` });
    else if (last.length === 5 && last.every((r) => r.status >= 500)) out.push({ id: `key:${a.id}:down`, level: "warning", title: "A provider keeps failing", detail: `${who}: the last 5 requests failed.` });
    if (a.rpd || a.tpd) {
      const [u] = await db.select({ n: sql<number>`count(*)::int`, tokens: sql<number>`coalesce(sum(coalesce(${usageLogs.tokensIn},0) + coalesce(${usageLogs.tokensOut},0)),0)::float8` }).from(usageLogs).where(and(eq(usageLogs.accountId, a.id), day));
      share(`rpd:${a.id}`, "Daily request limit", u!.n, a.rpd, `${who}: ${u!.n} of ${a.rpd} requests in 24 hours.`);
      share(`tpd:${a.id}`, "Daily token limit", u!.tokens, a.tpd, `${who}: ${Math.round(u!.tokens).toLocaleString("en-US")} of ${a.tpd?.toLocaleString("en-US")} tokens in 24 hours.`);
    }
    if (a.monthlyBudgetUsd) {
      const [u] = await db.select({ usd: sql<number>`coalesce(sum(${usageLogs.cost}),0)::float8` }).from(usageLogs).where(and(eq(usageLogs.accountId, a.id), gte(usageLogs.ts, sql`date_trunc('month', now())`)));
      share(`month:${a.id}`, "Monthly budget", u!.usd, a.monthlyBudgetUsd, `${who}: $${u!.usd.toFixed(2)} of $${a.monthlyBudgetUsd} this month (estimated).`);
    }
  }

  for (const k of await db.select().from(gatewayKeys)) {
    if (k.revokedAt || (!k.dailyTokens && !k.dailyBudgetUsd)) continue;
    const [u] = await db.select({ usd: sql<number>`coalesce(sum(${usageLogs.cost}),0)::float8`, tokens: sql<number>`coalesce(sum(coalesce(${usageLogs.tokensIn},0) + coalesce(${usageLogs.tokensOut},0)),0)::float8` }).from(usageLogs).where(and(eq(usageLogs.gatewayKeyId, k.id), day));
    share(`key-tokens:${k.id}`, "Project token limit", u!.tokens, k.dailyTokens, `${k.name}: ${Math.round(u!.tokens).toLocaleString("en-US")} of ${k.dailyTokens?.toLocaleString("en-US")} tokens in 24 hours.`);
    share(`key-usd:${k.id}`, "Project budget", u!.usd, k.dailyBudgetUsd, `${k.name}: $${u!.usd.toFixed(2)} of $${k.dailyBudgetUsd} in 24 hours (estimated).`);
  }
  return out;
}

/* ── webhook ── */

const stored = async (key: string) => (await db.select().from(appSettings).where(eq(appSettings.key, key)))[0]?.value;
const store = (key: string, value: string) => db.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });

/** The address often carries its own token (Slack, Discord), so it is kept encrypted and only the host is ever shown. */
export async function webhookUrl(): Promise<string | null> {
  const v = await stored("alert-webhook");
  try {
    return v ? decrypt(v) : null;
  } catch {
    return null;
  }
}
export async function setWebhookUrl(url: string | null) {
  await store("alert-webhook", url ? encrypt(url) : "");
  await store("alerts-sent", "[]");
}

export async function postWebhook(url: string, alerts: Alert[]) {
  const text = alerts.map((a) => `${a.title}: ${a.detail}`).join("\n");
  // "text" is what Slack reads, "content" what Discord reads
  const res = await egressFetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, content: text.slice(0, 2000), alerts }), signal: AbortSignal.timeout(10_000), redirect: "manual" });
  if (!res.ok) throw new Error(`The webhook answered HTTP ${res.status}`);
}

/** Posts alerts that are new since the last look. One that clears and comes back is posted again. */
export async function sendNewAlerts() {
  const url = await webhookUrl();
  if (!url) return;
  const now = await currentAlerts();
  const sent = new Set<string>(JSON.parse((await stored("alerts-sent")) || "[]"));
  const fresh = now.filter((a) => !sent.has(a.id));
  if (fresh.length) await postWebhook(url, fresh);
  await store("alerts-sent", JSON.stringify(now.map((a) => a.id)));
}
