/**
 * Keeping failed requests so they can be sent again. Off unless switched on, because a request holds your code and
 * your words: it is stored encrypted, only the newest few, for a day, and never shown back.
 */
import { desc, eq, lt, notInArray, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { appSettings, failedRequests } from "../db/schema.js";
import { decrypt, encrypt } from "../lib/crypto.js";

const KEY = "replay";
const KEEP = 20;
const MAX_CHARS = 2_000_000;
let on: boolean | null = null;

export async function replayOn() {
  if (on === null) {
    const [row] = await db.select().from(appSettings).where(eq(appSettings.key, KEY));
    on = row?.value === "on";
  }
  return on;
}

export async function setReplay(value: boolean) {
  const stored = value ? "on" : "off";
  await db.insert(appSettings).values({ key: KEY, value: stored }).onConflictDoUpdate({ target: appSettings.key, set: { value: stored } });
  on = value;
  if (!value) await db.delete(failedRequests); // switching off forgets what was kept
}

export async function dropOld() {
  await db.delete(failedRequests).where(lt(failedRequests.createdAt, sql`now() - interval '1 day'`));
  const newest = await db.select({ id: failedRequests.logId }).from(failedRequests).orderBy(desc(failedRequests.logId)).limit(KEEP);
  if (newest.length === KEEP) await db.delete(failedRequests).where(notInArray(failedRequests.logId, newest.map((r) => r.id)));
}

/** Never lets a storage problem change the answer the client gets. */
export async function keepFailed(logId: number | undefined, body: Record<string, unknown>) {
  try {
    if (!logId || !(await replayOn())) return;
    const text = JSON.stringify(body);
    if (text.length > MAX_CHARS) return;
    await db.insert(failedRequests).values({ logId, body: encrypt(text) }).onConflictDoNothing();
    await dropOld();
  } catch (e) {
    console.error("could not keep the failed request", e instanceof Error ? e.message : e);
  }
}

export async function storedRequest(logId: number): Promise<Record<string, unknown> | null> {
  await dropOld();
  const [row] = await db.select().from(failedRequests).where(eq(failedRequests.logId, logId));
  return row ? JSON.parse(decrypt(row.body)) : null;
}
