import { Hono } from "hono";
import { randomBytes } from "node:crypto";
import { and, desc, eq, gt, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { db } from "../db/client.js";
import { chooseKeylessProviders, keylessUndecided } from "../db/maintenance.js";
import { fetchKeylessModels } from "../gateway/keyless.js";
import { sessions, users } from "../db/schema.js";
import { authDisabled, safeEqual, type AuthEnv } from "../lib/admin-auth.js";
import { sha256 } from "../lib/crypto.js";
import { rememberBrowser } from "../lib/browser-session.js";
import { DUMMY_HASH, hashPassword, verifyPassword } from "../lib/passwords.js";
import { clientIp } from "../lib/net.js";
import { decrypt, encrypt } from "../lib/crypto.js";
import { newRecoveryCodes, newTotpSecret, otpauthUrl, verifyTotp } from "../lib/totp.js";

const SESSION_MS = 30 * 86_400_000;

const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9._-]{3,32}$/, "3-32 characters: letters, numbers, dot, dash or underscore");
const password = z.string().min(8, "At least 8 characters").max(200);

const err = (message: string, type = "invalid_request_error") => ({ error: { message, type } });

async function userCount() {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(users);
  return r.n;
}

async function newSession(userId: number, userAgent = "") {
  const token = "ars_" + randomBytes(32).toString("hex");
  await db.insert(sessions).values({ tokenHash: sha256(token), userId, userAgent: userAgent.slice(0, 300), expiresAt: new Date(Date.now() + SESSION_MS) });
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date())); // opportunistic cleanup
  return token;
}

/* Login throttle: 5 failures per username (and per address) in 10 minutes -> 15 minute lockout. In-memory, per process. */
const fails = new Map<string, { n: number; first: number; lockedUntil: number }>();
const THROTTLE = { max: 5, windowMs: 600_000, lockMs: 900_000 };
function throttled(key: string) {
  const f = fails.get(key);
  return !!f && f.lockedUntil > Date.now();
}
function recordFail(key: string) {
  const now = Date.now();
  let f = fails.get(key);
  if (!f || now - f.first > THROTTLE.windowMs) f = { n: 0, first: now, lockedUntil: 0 };
  f.n++;
  if (f.n >= THROTTLE.max) f.lockedUntil = now + THROTTLE.lockMs;
  fails.set(key, f);
}
export const resetThrottle = () => fails.clear(); // tests

/** Accepts an authenticator code (and remembers its step so it can't be replayed) or a one-time recovery code (which is then used up). */
async function secondFactorOk(u: typeof users.$inferSelect, code: string): Promise<boolean> {
  const clean = code.trim().toLowerCase();
  if (u.totpSecret && /^\d[\d\s]*$/.test(clean)) {
    const step = verifyTotp(decrypt(u.totpSecret), clean);
    if (step != null && (u.totpLastStep == null || step > u.totpLastStep)) {
      await db.update(users).set({ totpLastStep: step }).where(eq(users.id, u.id));
      return true;
    }
    return false;
  }
  const h = sha256(clean);
  if (u.recoveryHashes.includes(h)) {
    await db.update(users).set({ recoveryHashes: u.recoveryHashes.filter((x) => x !== h) }).where(eq(users.id, u.id));
    return true;
  }
  return false;
}

/* ───────── /api/auth ───────── */

export const authRoutes = new Hono<AuthEnv>();

// Public: tells the UI which screen to show.
authRoutes.get("/status", async (c) => {
  const setupRequired = !authDisabled() && (await userCount()) === 0;
  return c.json({ authDisabled: authDisabled(), setupRequired, setupTokenRequired: !!process.env.ADMIN_TOKEN, askFreeProviders: setupRequired && (await keylessUndecided()) });
});

// Public, but only works while there are no users. With ADMIN_TOKEN set it must be supplied (stops a network stranger claiming the instance).
authRoutes.post(
  "/setup",
  zValidator("json", z.object({ username, password, setupToken: z.string().optional(), freeProviders: z.boolean().optional() })),
  async (c) => {
    const b = c.req.valid("json");
    const envToken = process.env.ADMIN_TOKEN;
    if (envToken && !(b.setupToken && safeEqual(b.setupToken, envToken))) return c.json(err("A valid setup token (ADMIN_TOKEN) is required", "authentication_error"), 403);
    const hash = await hashPassword(b.password);
    const undecided = await keylessUndecided();
    // Atomic: insert only if the table is still empty.
    const res = await db.execute(
      sql`insert into users (username, password_hash) select ${b.username}, ${hash} where not exists (select 1 from users) returning id, username`,
    );
    const row = res.rows[0] as { id: number; username: string } | undefined;
    if (!row) return c.json(err("Already set up. Sign in instead."), 409);
    // the providers that need no key are used only when the person said so
    if (undecided) {
      await chooseKeylessProviders(b.freeProviders ?? false);
      void fetchKeylessModels();
    }
    return c.json({ token: await newSession(row.id, c.req.header("user-agent")), user: row }, 201);
  },
);

authRoutes.post("/login", zValidator("json", z.object({ username: z.string().trim().toLowerCase(), password: z.string().max(200), code: z.string().max(40).optional() })), async (c) => {
  const b = c.req.valid("json");
  c.set("actor", b.username); // for the audit log
  const keys = [`u:${b.username}`, `ip:${clientIp(c)}`];
  if (keys.some(throttled)) return c.json(err("Too many failed attempts. Try again in a few minutes.", "rate_limit_error"), 429);

  const [u] = await db.select().from(users).where(eq(users.username, b.username));
  const ok = await verifyPassword(b.password, u?.passwordHash ?? DUMMY_HASH);
  if (!u || !ok) {
    keys.forEach(recordFail);
    return c.json(err("Wrong username or password", "authentication_error"), 401);
  }
  if (u.totpEnabled) {
    // The password was right; now the second step. Asking for the code only after the password keeps 2FA status private.
    if (!b.code?.trim()) return c.json(err("Enter the 6-digit code from your authenticator app", "totp_required"), 401);
    if (!(await secondFactorOk(u, b.code))) {
      keys.forEach(recordFail);
      return c.json(err("That code didn't work. Try the next one, or use a recovery code.", "authentication_error"), 401);
    }
  }
  keys.forEach((k) => fails.delete(k));
  return c.json({ token: await newSession(u.id, c.req.header("user-agent")), user: { id: u.id, username: u.username, role: u.role } });
});

authRoutes.post("/logout", async (c) => {
  const bearer = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
  if (bearer) await db.delete(sessions).where(eq(sessions.tokenHash, sha256(bearer)));
  return c.body(null, 204);
});

authRoutes.get("/me", async (c) => {
  const user = c.get("user");
  const bearer = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
  if (user && bearer) rememberBrowser(c, bearer); // so /v1 addresses open in this browser without a key
  if (!user) return c.json({ id: 0, username: authDisabled() ? "(auth disabled)" : "(admin token)", role: "admin", totpEnabled: false });
  const [u] = await db.select({ totpEnabled: users.totpEnabled, displayName: users.displayName, createdAt: users.createdAt }).from(users).where(eq(users.id, user.id));
  return c.json({ ...user, totpEnabled: !!u?.totpEnabled, displayName: u?.displayName ?? "", createdAt: u?.createdAt });
});

/* Two-factor (authenticator app). Set up, confirm with a first code, and you get one-time recovery codes. */
const me2fa = async (c: { get: (k: "user") => { id: number } | null }) => {
  const m = c.get("user");
  if (!m) return null;
  const [u] = await db.select().from(users).where(eq(users.id, m.id));
  return u ?? null;
};

authRoutes.post("/2fa/setup", async (c) => {
  const u = await me2fa(c);
  if (!u) return c.json(err("Sign in with a user account to use two-factor"), 400);
  if (u.totpEnabled) return c.json(err("Two-factor is already on. Turn it off first to set it up again."), 409);
  const secret = newTotpSecret();
  await db.update(users).set({ totpSecret: encrypt(secret) }).where(eq(users.id, u.id));
  return c.json({ secret, otpauthUrl: otpauthUrl(secret, u.username) });
});

authRoutes.post("/2fa/enable", zValidator("json", z.object({ code: z.string().max(20) })), async (c) => {
  const u = await me2fa(c);
  if (!u?.totpSecret) return c.json(err("Start the setup first"), 400);
  if (u.totpEnabled) return c.json(err("Two-factor is already on"), 409);
  const step = verifyTotp(decrypt(u.totpSecret), c.req.valid("json").code);
  if (step == null) return c.json(err("That code is wrong. Check your phone's clock and try the newest code.", "authentication_error"), 400);
  const codes = newRecoveryCodes();
  await db.update(users).set({ totpEnabled: true, totpLastStep: step, recoveryHashes: codes.map(sha256) }).where(eq(users.id, u.id));
  return c.json({ recoveryCodes: codes });
});

authRoutes.post("/2fa/disable", zValidator("json", z.object({ password: z.string().max(200), code: z.string().max(40) })), async (c) => {
  const u = await me2fa(c);
  if (!u) return c.json(err("Sign in with a user account to use two-factor"), 400);
  const b = c.req.valid("json");
  if (!(await verifyPassword(b.password, u.passwordHash))) return c.json(err("Password is wrong", "authentication_error"), 403);
  if (u.totpEnabled && !(await secondFactorOk(u, b.code))) return c.json(err("That code didn't work", "authentication_error"), 403);
  await db.update(users).set({ totpEnabled: false, totpSecret: null, totpLastStep: null, recoveryHashes: [] }).where(eq(users.id, u.id));
  return c.body(null, 204);
});

/* ───────── /api/users (requires sign-in) ───────── */

export const userRoutes = new Hono<AuthEnv>();

const adminCount = async () => (await db.select({ n: sql<number>`count(*)::int` }).from(users).where(eq(users.role, "admin")))[0].n;
const role = z.enum(["admin", "viewer"]);

userRoutes.get("/", async (c) => c.json(await db.select({ id: users.id, username: users.username, role: users.role, totpEnabled: users.totpEnabled, createdAt: users.createdAt }).from(users).orderBy(users.id)));

userRoutes.post("/", zValidator("json", z.object({ username, password, role: role.default("admin") })), async (c) => {
  const b = c.req.valid("json");
  const [row] = await db
    .insert(users)
    .values({ username: b.username, passwordHash: await hashPassword(b.password), role: b.role })
    .returning({ id: users.id, username: users.username, role: users.role, createdAt: users.createdAt })
    .catch(() => []);
  return row ? c.json(row, 201) : c.json(err(`Username "${b.username}" is taken`), 409);
});

userRoutes.post("/me/password", zValidator("json", z.object({ currentPassword: z.string(), newPassword: password })), async (c) => {
  const me = c.get("user");
  if (!me) return c.json(err("Sign in with a user account to change a password"), 400);
  const b = c.req.valid("json");
  const [u] = await db.select().from(users).where(eq(users.id, me.id));
  if (!u || !(await verifyPassword(b.currentPassword, u.passwordHash))) return c.json(err("Current password is wrong", "authentication_error"), 403);
  await db.update(users).set({ passwordHash: await hashPassword(b.newPassword) }).where(eq(users.id, me.id));
  const keep = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  await db.delete(sessions).where(and(eq(sessions.userId, me.id), ne(sessions.tokenHash, sha256(keep)))); // sign out other devices
  return c.body(null, 204);
});

/* The signed-in person's own profile and sign-ins. These come before "/:id". */
const bearerHash = (header: string | undefined) => sha256(header?.replace(/^Bearer\s+/i, "") ?? "");

userRoutes.patch("/me", zValidator("json", z.object({ displayName: z.string().trim().max(60).optional(), username: username.optional() })), async (c) => {
  const me = c.get("user");
  if (!me) return c.json(err("Sign in with a user account to edit a profile"), 400);
  const b = c.req.valid("json");
  const set = { ...(b.displayName === undefined ? {} : { displayName: b.displayName }), ...(b.username === undefined ? {} : { username: b.username }) };
  if (!Object.keys(set).length) return c.body(null, 204);
  if (b.username !== undefined) {
    const [other] = await db.select({ id: users.id }).from(users).where(and(eq(users.username, b.username), ne(users.id, me.id)));
    if (other) return c.json(err(`Username "${b.username}" is taken`), 409);
  }
  await db.update(users).set(set).where(eq(users.id, me.id));
  return c.body(null, 204);
});

userRoutes.get("/me/sessions", async (c) => {
  const me = c.get("user");
  if (!me) return c.json([]);
  const current = bearerHash(c.req.header("authorization"));
  const rows = await db.select().from(sessions).where(and(eq(sessions.userId, me.id), gt(sessions.expiresAt, new Date()))).orderBy(desc(sessions.createdAt));
  return c.json(rows.map((s) => ({ id: s.id, userAgent: s.userAgent, createdAt: s.createdAt, expiresAt: s.expiresAt, current: s.tokenHash === current })));
});

// Sign out somewhere else: one sign-in, or with no id all of them. The one making the request always stays.
const endSessions = async (userId: number, header: string | undefined, id?: number) =>
  db.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.tokenHash, bearerHash(header)), ...(id === undefined ? [] : [eq(sessions.id, id)])));

userRoutes.delete("/me/sessions", async (c) => {
  const me = c.get("user");
  if (!me) return c.json(err("Sign in with a user account first"), 400);
  await endSessions(me.id, c.req.header("authorization"));
  return c.body(null, 204);
});

userRoutes.delete("/me/sessions/:id", async (c) => {
  const me = c.get("user");
  const id = Number(c.req.param("id"));
  if (!me || !Number.isInteger(id)) return c.json(err("No such sign-in"), 404);
  await endSessions(me.id, c.req.header("authorization"), id);
  return c.body(null, 204);
});

userRoutes.patch("/:id", zValidator("json", z.object({ role })), async (c) => {
  const id = Number(c.req.param("id"));
  const [u] = await db.select().from(users).where(eq(users.id, id));
  if (!u) return c.json(err("No such user"), 404);
  const next = c.req.valid("json").role;
  if (u.role === "admin" && next === "viewer" && (await adminCount()) <= 1) return c.json(err("There must be at least one admin"), 400);
  await db.update(users).set({ role: next }).where(eq(users.id, id));
  return c.json({ id, role: next });
});

// For someone who lost their phone and recovery codes: an admin can switch their two-factor off.
userRoutes.post("/:id/2fa/reset", async (c) => {
  await db.update(users).set({ totpEnabled: false, totpSecret: null, totpLastStep: null, recoveryHashes: [] }).where(eq(users.id, Number(c.req.param("id"))));
  return c.body(null, 204);
});

userRoutes.delete("/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (c.get("user")?.id === id) return c.json(err("You can't delete your own account"), 400);
  if ((await userCount()) <= 1) return c.json(err("Can't delete the last account"), 400);
  const [target] = await db.select().from(users).where(eq(users.id, id));
  if (target?.role === "admin" && (await adminCount()) <= 1) return c.json(err("There must be at least one admin"), 400);
  await db.delete(users).where(eq(users.id, id)); // sessions cascade
  return c.body(null, 204);
});
