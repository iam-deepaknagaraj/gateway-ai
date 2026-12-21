import { and, eq, lt, type SQL } from "drizzle-orm";
import { db } from "../db/client.js";
import { usageLogs } from "../db/schema.js";

/** Marks the answered request with a thumb. Only the successful attempt is rated, never the failed ones before it. */
export async function rateRequest(requestId: string, rating: "up" | "down" | "none", also?: SQL) {
  const rows = await db
    .update(usageLogs)
    .set({ rating: rating === "up" ? 1 : rating === "down" ? -1 : null })
    .where(and(eq(usageLogs.requestId, requestId), lt(usageLogs.status, 300), also))
    .returning({ id: usageLogs.id });
  return rows.length > 0;
}
