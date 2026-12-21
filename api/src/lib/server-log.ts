import { desc, eq, lt } from "drizzle-orm";
import { db } from "../db/client.js";
import { serverLogs } from "../db/schema.js";

/**
 * Warnings and errors the server itself noticed (a model put to rest, an unexpected failure), kept for the Logs page.
 * Never holds a request, an answer or a key: only short, fixed wording plus the provider and model names. A write that fails
 * is dropped, because logging must never be the reason a request fails.
 */
export type ServerLogInput = { level: "warn" | "error"; source: string; event: string; message: string; providerId?: number | null; model?: string | null; requestId?: string | null };

const clean = (s: string) => s.replace(/ar-[A-Za-z0-9_-]{6,}/g, "ar-***").replace(/(sk|gsk|key)[-_][A-Za-z0-9_-]{12,}/gi, "***").slice(0, 500);

export async function serverLog(e: ServerLogInput): Promise<void> {
  try {
    await db.insert(serverLogs).values({ level: e.level, source: e.source, event: e.event, message: clean(e.message), providerId: e.providerId ?? null, model: e.model ?? null, requestId: e.requestId ?? null });
  } catch {
    /* dropped */
  }
}

export async function listServerLogs(opts: { level?: string; limit?: number } = {}) {
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 100) || 100, 1), 500);
  const where = opts.level === "warn" || opts.level === "error" ? eq(serverLogs.level, opts.level) : undefined;
  return db.select().from(serverLogs).where(where).orderBy(desc(serverLogs.id)).limit(limit);
}

export const pruneServerLogs = (now = Date.now(), days = 30) => db.delete(serverLogs).where(lt(serverLogs.createdAt, new Date(now - days * 86_400_000))).catch(() => undefined);
