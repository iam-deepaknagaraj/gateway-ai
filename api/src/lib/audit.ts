import type { MiddlewareHandler } from "hono";
import { lt } from "drizzle-orm";
import { db } from "../db/client.js";
import { auditLog } from "../db/schema.js";
import type { AuthEnv } from "./admin-auth.js";
import { clientIp } from "./net.js";

const KEEP_DAYS = Number(process.env.AUDIT_RETENTION_DAYS ?? 180);
let lastPurge = 0;

/** Records every admin change (anything but a read) with who, what, the outcome and the address. Bodies are never stored. */
export const auditTrail: MiddlewareHandler<AuthEnv & { Variables: { actor?: string } }> = async (c, next) => {
  await next();
  const m = c.req.method;
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return;
  if (c.req.path.startsWith("/api/playground/")) return; // chatting is not a configuration change
  const actor = c.get("user")?.username ?? c.get("actor") ?? (c.req.header("authorization") ? "admin token" : "anonymous");
  try {
    await db.insert(auditLog).values({ actor, method: m, path: c.req.path, status: c.res.status, ip: clientIp(c) });
    if (Date.now() - lastPurge > 3_600_000) {
      lastPurge = Date.now();
      if (KEEP_DAYS > 0) await db.delete(auditLog).where(lt(auditLog.ts, new Date(Date.now() - KEEP_DAYS * 86_400_000)));
    }
  } catch (e) {
    console.error("audit log failed", e);
  }
};
