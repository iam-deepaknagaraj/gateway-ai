import type { Hono } from "hono";
import { desc, sql } from "drizzle-orm";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { db } from "../db/client.js";
import { auditLog } from "../db/schema.js";
import { getSecurity, setSecurity } from "../lib/app-settings.js";
import { clientIp, ipMatches, isLocalIp, validRule } from "../lib/net.js";

const rules = z.array(z.string().trim().min(1)).max(50).refine((l) => l.every(validRule), "Use an address like 203.0.113.5 or a range like 192.168.1.0/24");
const origin = z.string().trim().refine((o) => {
  try {
    const u = new URL(o);
    return (u.protocol === "http:" || u.protocol === "https:") && u.origin === o;
  } catch {
    return false;
  }
}, 'Use an origin like https://app.example.com (no path, no trailing slash)');

export function mountSecurity(admin: Hono<any>) {
  admin.get("/security", async (c) => c.json({ ...(await getSecurity()), yourIp: clientIp(c) }));

  admin.put("/security", zValidator("json", z.object({ adminAllowIps: rules, gatewayAllowIps: rules, corsOrigins: z.array(origin).max(50) })), async (c) => {
    const b = c.req.valid("json");
    const ip = clientIp(c);
    // Don't let someone lock themselves out of the admin UI.
    if (b.adminAllowIps.length && !isLocalIp(ip) && !ipMatches(ip, b.adminAllowIps)) {
      return c.json({ error: { message: `Your own address (${ip}) is not in the admin list, so you would be locked out. Add it first.`, type: "invalid_request_error" } }, 400);
    }
    await setSecurity(b);
    return c.json({ ...b, yourIp: ip });
  });

  // Newest first. total lets the UI page through.
  admin.get("/audit", async (c) => {
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 100) || 100, 1), 500);
    const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
    const rows = await db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(limit).offset(offset);
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLog);
    return c.json({ rows, total: n });
  });
}
