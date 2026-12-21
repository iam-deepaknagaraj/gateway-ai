import { AsyncLocalStorage } from "node:async_hooks";
import { eq } from "drizzle-orm";
import { ProxyAgent, fetch as proxiedFetch } from "undici";
import { db } from "../db/client.js";
import { appSettings } from "../db/schema.js";
import { decrypt, encrypt } from "./crypto.js";

/**
 * Outbound proxy. Requests to providers go straight out unless a proxy is set: one for the whole gateway (Settings), or one
 * on a single key, which wins for that key. Only http:// and https:// proxies are supported. A proxy URL can carry a
 * user:password, so it is stored encrypted and never sent back to the browser (only its host is shown).
 */
const store = new AsyncLocalStorage<{ proxy: string | null }>();
const agents = new Map<string, ProxyAgent>();
let global: string | null = process.env.OUTBOUND_PROXY?.trim() || null;
const KEY = "outbound-proxy";

export const PROXY_ERROR = "A proxy must be a URL starting with http:// or https://, for example http://user:password@host:8080";

/** The URL cleaned up, "" for none, or null when it is not an http(s) proxy. */
export function normalizeProxy(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    return (u.protocol === "http:" || u.protocol === "https:") && u.hostname ? u.toString().replace(/\/$/, "") : null;
  } catch {
    return null;
  }
}

/** What may be shown: the host and port, never the user or password. */
export function proxyHost(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

export const storeProxy = (url: string) => (url ? encrypt(url) : null);
export const readProxy = (enc: string | null | undefined): string | null => {
  if (!enc) return null;
  try {
    return decrypt(enc) || null;
  } catch {
    return null;
  }
};

/** Run `fn` so that the provider requests it makes use this proxy (null = the gateway-wide one, if any). */
export const withProxy = <T>(proxy: string | null | undefined, fn: () => T): T => store.run({ proxy: proxy ?? null }, fn);
/** Same, for a key row. */
export const withAccountProxy = <T>(acc: { proxyEncrypted?: string | null }, fn: () => T): T => withProxy(readProxy(acc.proxyEncrypted), fn);

/** fetch() for provider requests. With no proxy set it is exactly the normal fetch. */
export function egressFetch(input: string | URL, init?: RequestInit): Promise<Response> {
  const proxy = store.getStore()?.proxy || global;
  if (!proxy) return fetch(input, init);
  let agent = agents.get(proxy);
  if (!agent) agents.set(proxy, (agent = new ProxyAgent(proxy)));
  return proxiedFetch(input, { ...(init as object), dispatcher: agent } as never) as unknown as Promise<Response>;
}

export async function loadGlobalProxy() {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, KEY));
  if (row) global = readProxy(row.value);
  return global;
}
export const getGlobalProxy = () => global;
export async function setGlobalProxy(url: string) {
  const value = url ? encrypt(url) : "";
  await db.insert(appSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  global = url || null;
}
