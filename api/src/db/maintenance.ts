import { and, eq, like, lt, sql, inArray } from "drizzle-orm";
import { db } from "./client.js";
import { accounts, appSettings, providers, usageLogs, accountModels } from "./schema.js";
import { PRESETS } from "../providers/presets.js";
import { knownLimits } from "../gateway/known-limits.js";
import { encrypt } from "../lib/crypto.js";
import { chats } from "../gateway/chat-capable.js";

/** Delete usage logs older than `days`. Returns how many rows were removed. */
export async function pruneLogs(days: number): Promise<number> {
  if (!Number.isFinite(days) || days <= 0) return 0; // 0 = keep forever
  const rows = await db
    .delete(usageLogs)
    .where(lt(usageLogs.ts, sql`now() - make_interval(days => ${Math.floor(days)})`))
    .returning({ id: usageLogs.id });
  return rows.length;
}

/** Providers added before "keyless" stopped sending a dummy token: LLM7 still wants it. */
export async function fixKeylessProviders() {
  await db.update(providers).set({ type: "keyless-token" }).where(and(eq(providers.type, "keyless"), like(providers.baseUrl, "%llm7.io%")));
}

/** A provider with no key and no account has nothing to show, so it is removed. Providers that work without a key keep their (key-less) account and stay. */
export async function removeKeylessProviders() {
  const [rows, accs] = await Promise.all([db.select().from(providers), db.select({ providerId: accounts.providerId }).from(accounts)]);
  const used = new Set(accs.map((a) => a.providerId));
  const gone = rows.filter((p) => !used.has(p.id)).map((p) => p.id);
  if (gone.length) await db.delete(providers).where(inArray(providers.id, gone));
  return gone.length;
}

const SEEDED = "keyless-providers-added";

/**
 * Once, add the free providers that need no key (Kilo, OVHcloud, AI Horde...) with their models, so a new install
 * has something working before any key is pasted. Removing one stays removed.
 */
export async function addKeylessProviders() {
  const [done] = await db.select().from(appSettings).where(eq(appSettings.key, SEEDED));
  if (done) return [];
  await db.insert(appSettings).values({ key: SEEDED, value: "1" }).onConflictDoNothing();
  const have = new Set((await db.select({ u: providers.baseUrl }).from(providers)).map((p) => p.u));
  const made: number[] = [];
  for (const p of PRESETS.filter((x) => !x.requiresKey && x.category === "keyless" && !have.has(x.baseUrl))) {
    const [prov] = await db.insert(providers).values({ name: p.name, baseUrl: p.baseUrl, type: p.type }).returning();
    const known = knownLimits(p.baseUrl);
    const [acc] = await db
      .insert(accounts)
      .values({ providerId: prov!.id, label: p.name, authMethod: "none", encryptedCredential: encrypt(""), planKind: "free", modelAccess: "free", ...(known ? { rpm: known.rpm, rpd: known.rpd } : {}) })
      .returning();
    made.push(acc!.id);
  }
  return made;
}

/** Earlier checks switched off embedding, reranking and speech models for not answering chat. Switch them back on. */
export async function restoreNonChatModels() {
  const off = await db.select({ id: accountModels.id, model: accountModels.model }).from(accountModels).where(eq(accountModels.autoDisabled, true));
  const ids = off.filter((r) => !chats(r.model)).map((r) => r.id);
  if (ids.length) await db.update(accountModels).set({ enabled: true, autoDisabled: false, testStatus: null, testError: null, testedAt: null }).where(inArray(accountModels.id, ids));
  return ids.length;
}
