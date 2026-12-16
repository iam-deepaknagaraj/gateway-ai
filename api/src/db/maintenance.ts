import { and, eq, like, lt, sql, inArray } from "drizzle-orm";
import { db } from "./client.js";
import { providers, usageLogs, accountModels } from "./schema.js";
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

/** Earlier checks switched off embedding, reranking and speech models for not answering chat. Switch them back on. */
export async function restoreNonChatModels() {
  const off = await db.select({ id: accountModels.id, model: accountModels.model }).from(accountModels).where(eq(accountModels.autoDisabled, true));
  const ids = off.filter((r) => !chats(r.model)).map((r) => r.id);
  if (ids.length) await db.update(accountModels).set({ enabled: true, autoDisabled: false, testStatus: null, testError: null, testedAt: null }).where(inArray(accountModels.id, ids));
  return ids.length;
}
