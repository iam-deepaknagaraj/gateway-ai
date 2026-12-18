import { and, eq, like, lt, sql, inArray } from "drizzle-orm";
import { db } from "./client.js";
import { accounts, providers, usageLogs, accountModels } from "./schema.js";
import { decrypt } from "../lib/crypto.js";
import { getAdapter } from "../providers/registry.js";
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

/**
 * Providers that need no key (and so were added without the user doing anything) and providers left with no key at all
 * are removed. Providers with a real key are never touched.
 */
export async function removeKeylessProviders() {
  const [rows, accs] = await Promise.all([db.select().from(providers), db.select({ providerId: accounts.providerId, secret: accounts.encryptedCredential }).from(accounts)]);
  // a provider counts as "used" only if some account holds a real credential
  const used = new Set(accs.filter((a) => { try { return decrypt(a.secret).trim() !== ""; } catch { return true; } }).map((a) => a.providerId));
  const gone = rows.filter((p) => !getAdapter(p.type).requiresKey || !used.has(p.id)).map((p) => p.id);
  if (gone.length) await db.delete(providers).where(inArray(providers.id, gone));
  return gone.length;
}

/** Earlier checks switched off embedding, reranking and speech models for not answering chat. Switch them back on. */
export async function restoreNonChatModels() {
  const off = await db.select({ id: accountModels.id, model: accountModels.model }).from(accountModels).where(eq(accountModels.autoDisabled, true));
  const ids = off.filter((r) => !chats(r.model)).map((r) => r.id);
  if (ids.length) await db.update(accountModels).set({ enabled: true, autoDisabled: false, testStatus: null, testError: null, testedAt: null }).where(inArray(accountModels.id, ids));
  return ids.length;
}
