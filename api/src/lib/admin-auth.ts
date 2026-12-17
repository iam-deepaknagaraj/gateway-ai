import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { and, eq, gt } from "drizzle-orm";
import { db } from "../db/client.js";
import { sessions, users } from "../db/schema.js";
import { sha256 } from "./crypto.js";

export type AuthUser = { id: number; username: string; role: "admin" | "viewer" };
export type AuthEnv = { Variables: { user: AuthUser | null; actor?: string } };

const digest = (s: string) => createHash("sha256").update(s).digest();
export const safeEqual = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

/** AUTH_DISABLED=1 turns the admin login off entirely (localhost-only convenience, and used by tests). */
export const authDisabled = () => process.env.AUTH_DISABLED === "1";

export const isLoopback = (host: string) => ["127.0.0.1", "localhost", "::1"].includes(host);

/** ADMIN_TOKEN also works as an admin password for scripts, so on a network it must not be guessable. */
export const MIN_ADMIN_TOKEN = 16;
export function adminTokenProblem(env: Record<string, string | undefined>, host: string): string | null {
  const token = env.ADMIN_TOKEN;
  if (!token || isLoopback(host) || env.ALLOW_INSECURE_ADMIN === "1") return null;
  if (token.length >= MIN_ADMIN_TOKEN) return null;
  return (
    `ADMIN_TOKEN is too short for ${host}: it works as an admin password for anyone who can reach this port, so use at least ${MIN_ADMIN_TOKEN} characters.\n` +
    `Make one with:  node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"\n` +
    `(or set ALLOW_INSECURE_ADMIN=1 if the network is fully trusted).`
  );
}

const PUBLIC = new Set(["/api/auth/status", "/api/auth/setup", "/api/auth/login"]);
const deny = (c: Parameters<MiddlewareHandler>[0], message: string) =>
  c.json({ error: { message, type: "authentication_error" } }, 401);

// A viewer may look but not change. These POSTs are harmless for them (chatting, own profile, password, two-factor and sign-ins).
const VIEWER_POST = ["/api/playground/", "/api/auth/logout", "/api/users/me", "/api/auth/2fa/"];
// Reading these would expose too much to a read-only account.
const ADMIN_ONLY_READ = ["/api/backup", "/api/backups", "/api/security", "/api/audit"];

/**
 * Guards the admin API (/api/*). A caller is authenticated by either
 *  - a session token from POST /api/auth/login (what the UI uses), or
 *  - the ADMIN_TOKEN env value (for scripts; also the gate for first-run setup on a network).
 * Gateway keys (/v1/*) are a separate mechanism.
 */
export const adminAuth: MiddlewareHandler<AuthEnv> = async (c, next) => {
  c.set("user", null);
  if (authDisabled() || PUBLIC.has(c.req.path)) return next();

  const bearer = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
  if (!bearer) return deny(c, "Sign in required");

  const envToken = process.env.ADMIN_TOKEN;
  if (envToken && safeEqual(bearer, envToken)) return next();

  const [row] = await db
    .select({ id: users.id, username: users.username, role: users.role })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, sha256(bearer)), gt(sessions.expiresAt, new Date())));
  if (!row) return deny(c, "Session expired or invalid. Sign in again");
  const user: AuthUser = { id: row.id, username: row.username, role: row.role === "viewer" ? "viewer" : "admin" };
  c.set("user", user);
  if (user.role === "viewer") {
    const read = c.req.method === "GET" || c.req.method === "HEAD";
    const p = c.req.path;
    if (read ? ADMIN_ONLY_READ.some((x) => p === x || p.startsWith(x + "/")) : !VIEWER_POST.some((x) => p.startsWith(x))) {
      return c.json({ error: { message: "This account is read-only. Ask an admin to make the change.", type: "permission_error" } }, 403);
    }
  }
  return next();
};
