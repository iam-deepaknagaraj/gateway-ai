import { lt } from "drizzle-orm";
import { db } from "../db/client.js";
import { rateLimitCooldowns, rateLimitUsage } from "../db/schema.js";
import { expireLeases, maxLeaseAgeMs } from "./quota/leases.js";
import { pruneIdempotency } from "../lib/idempotency.js";
import { pruneServerLogs } from "../lib/server-log.js";

const DAY_MS = 86_400_000;
let lastPrune = 0;

/** Drop quota events older than a day and cooldowns that have ended. Runs at most once a minute. */
export async function pruneQuotaLedger(now = Date.now()): Promise<number> {
  if (now - lastPrune < 60_000) return 0;
  lastPrune = now;
  expireLeases(maxLeaseAgeMs(null), now); // a lease whose request never finished must not hold a key for ever
  const usage = await db.delete(rateLimitUsage).where(lt(rateLimitUsage.createdAt, new Date(now - DAY_MS))).returning({ id: rateLimitUsage.id });
  const cool = await db.delete(rateLimitCooldowns).where(lt(rateLimitCooldowns.expiresAt, new Date(now))).returning({ id: rateLimitCooldowns.id });
  await pruneIdempotency(now);
  await pruneServerLogs(now);
  return usage.length + cool.length;
}

/** For tests: let the next prune run straight away. */
export const resetQuotaPruneClock = () => void (lastPrune = 0);
