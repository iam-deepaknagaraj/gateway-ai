/**
 * Lets someone who is signed in to the admin UI use /v1 without a gateway key:
 *  - `Authorization: Bearer <session token>`, or
 *  - a cookie, so that typing a /v1 address into the signed-in browser just works.
 * The cookie only opens /v1 (it holds the encrypted session id, not the session token), and it is only honoured for
 * requests the user made themselves or the gateway's own pages made, never for calls from other websites or apps.
 */
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { and, eq, gt } from "drizzle-orm";
import { db } from "../db/client.js";
import { sessions } from "../db/schema.js";
import { decrypt, encrypt, sha256 } from "./crypto.js";

const COOKIE = "ar_session";

export function rememberBrowser(c: Context, token: string) {
  setCookie(c, COOKIE, encrypt(sha256(token)), { httpOnly: true, sameSite: "Strict", path: "/v1", maxAge: 30 * 86_400 });
}

async function live(tokenHash: string) {
  const [row] = await db.select({ userId: sessions.userId }).from(sessions).where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, new Date())));
  return !!row;
}

export async function signedIn(c: Context, bearer: string | undefined): Promise<boolean> {
  if (bearer) return bearer.startsWith("ars_") && live(sha256(bearer));
  const cookie = getCookie(c, COOKIE);
  if (!cookie) return false;
  const site = c.req.header("sec-fetch-site");
  const openedByUser = c.req.method === "GET" && c.req.header("sec-fetch-mode") === "navigate";
  if (!openedByUser && site !== "same-origin" && site !== "none") return false;
  try {
    return await live(decrypt(cookie));
  } catch {
    return false;
  }
}
