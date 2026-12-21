import { eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import { accounts, providers } from "../../db/schema.js";
import { decrypt } from "../../lib/crypto.js";
import { withAccountProxy } from "../../lib/egress.js";
import { getAdapter } from "../../providers/registry.js";
import { WHOLE_KEY, cooldownExpiry } from "../quota/cooldowns.js";
import { startCooldownProbe } from "../quota/probe.js";
import { healthOf, updateDegradation, type Health } from "./degraded.js";

/**
 * The two jobs that keep the Adaptive engine honest while the server runs:
 *  - every 15 seconds, count the providers that have at least one key able to serve and feed that to degraded mode;
 *  - every minute (the probe's own timer), ask a resting key whether it answers again and end our guessed rests if it does.
 * Neither changes anything while all is well: no cooldowns means nothing to probe and a healthy reading.
 */
export const HEALTH_MS = 15_000;

/** Providers that are switched on, and how many of them have a key that is on and not resting as a whole. */
export async function readHealth(now = Date.now()): Promise<Health> {
  const [provs, accs] = await Promise.all([db.select({ id: providers.id }).from(providers).where(eq(providers.enabled, true)), db.select({ id: accounts.id, providerId: accounts.providerId }).from(accounts).where(eq(accounts.enabled, true))]);
  const byProvider = new Map<number, number[]>();
  for (const a of accs) byProvider.set(a.providerId, [...(byProvider.get(a.providerId) ?? []), a.id]);
  let healthy = 0;
  let total = 0;
  for (const p of provs) {
    const keys = byProvider.get(p.id);
    if (!keys?.length) continue; // a provider with no key was never going to serve
    total++;
    const resting = await Promise.all(keys.map((id) => cooldownExpiry({ providerId: p.id, model: WHOLE_KEY, accountId: id }, now)));
    if (resting.some((r) => r == null)) healthy++;
  }
  return healthOf(healthy, total);
}

/** "Does this key answer?": the provider's own model list, the cheapest call there is and one that spends no quota. */
export async function keyAnswers(key: { providerId: number; accountId: number }): Promise<boolean> {
  const [row] = await db.select({ type: providers.type, baseUrl: providers.baseUrl, cred: accounts.encryptedCredential, auth: accounts.authMethod, proxyEncrypted: accounts.proxyEncrypted }).from(accounts).innerJoin(providers, eq(providers.id, accounts.providerId)).where(eq(accounts.id, key.accountId));
  if (!row) return false;
  try {
    const list = await withAccountProxy(row, () => getAdapter(row.type).listModelInfo(row.baseUrl, row.auth === "none" ? "" : decrypt(row.cred), row.auth));
    return list.length > 0;
  } catch {
    return false;
  }
}

export function startEngineJobs(): () => void {
  const timer = setInterval(() => void readHealth().then((h) => updateDegradation(h)).catch(() => undefined), HEALTH_MS);
  timer.unref();
  const stopProbe = startCooldownProbe(keyAnswers);
  return () => (clearInterval(timer), stopProbe());
}
