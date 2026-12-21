/**
 * Answers an identical request from memory instead of spending free quota on it again. Only requests that ask for a
 * repeatable answer (temperature 0, or embeddings) are kept, per gateway key, for a few minutes. Nothing goes to disk.
 */
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { responseCacheRows } from "../db/schema.js";
import { decrypt, encrypt } from "./crypto.js";

export type Cached = { at: number; headers: [string, string][]; body: string };

let keepMs = 10 * 60_000;
let toDisk = false;
const MAX_ENTRIES = 200;
const MAX_CHARS = 512_000;
const entries = new Map<string, Cached>();

/** A parameter set to its default does the same as one left out, so both must find the same saved answer. */
const DEFAULTS: Record<string, unknown> = { n: 1, top_p: 1, presence_penalty: 0, frequency_penalty: 0, stream: false, logprobs: false, parallel_tool_calls: true, user: undefined };
const sortKeys = (v: unknown): unknown => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v as object).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sortKeys(x)])) : v);
/** Bump when the way the key is made changes, so an old saved answer is never matched by a new kind of key. */
export const CACHE_KEY_VERSION = "v2";

/** The key for this request, or null when its answer should not be reused. */
export function cacheKey(scope: string, path: string, raw: string): string | null {
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!path.endsWith("/embeddings") && body.temperature !== 0) return null;
  const canon = Object.fromEntries(Object.entries(body).filter(([k, v]) => !(k in DEFAULTS) || JSON.stringify(v) !== JSON.stringify(DEFAULTS[k])));
  return createHash("sha256").update(`${CACHE_KEY_VERSION}\n${scope}\n${path}\n${JSON.stringify(sortKeys(canon))}`).digest("hex");
}

export function cached(key: string) {
  const e = entries.get(key);
  if (e && Date.now() - e.at >= keepMs) entries.delete(key);
  return entries.get(key);
}

/** A whole, successful answer only: a stream has to have reached its end. */
function complete(contentType: string, body: string) {
  if (body.length > MAX_CHARS) return false;
  if (contentType.includes("event-stream")) return /\[DONE\]|message_stop|response\.completed/.test(body) && !/(^|\n)event: error|data: \{"error"/.test(body);
  try {
    return !(JSON.parse(body) as { error?: unknown }).error;
  } catch {
    return false;
  }
}

/** Reads a copy of the answer in the background and keeps it if it is complete. */
export function keep(key: string, res: Response): Response {
  if (res.status !== 200 || !res.body) return res;
  const [out, copy] = res.body.tee();
  const headers = [...res.headers].filter(([k]) => k === "content-type" || k.startsWith("x-ai-routes-"));
  new Response(copy)
    .text()
    .then((body) => {
      if (!complete(res.headers.get("content-type") ?? "", body)) return;
      entries.delete(key);
      entries.set(key, { at: Date.now(), headers, body });
      if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
      if (toDisk) void save(key, entries.get(key)!).catch((e) => console.error("could not keep the answer", e));
    })
    .catch(() => {}); // cut off part way: nothing to keep
  return new Response(out, res);
}

export function clearCache() {
  entries.clear();
  void db.delete(responseCacheRows).catch(() => {});
}

/** How long answers are kept, and whether they also survive a restart (encrypted, in the database). */
export function configureCache(minutes: number, disk: boolean) {
  keepMs = minutes * 60_000;
  toDisk = disk;
}

async function save(key: string, value: Cached) {
  const data = encrypt(JSON.stringify(value));
  await db.insert(responseCacheRows).values({ key, data }).onConflictDoUpdate({ target: responseCacheRows.key, set: { data, at: new Date() } });
  await db.execute(sql`delete from response_cache where key not in (select key from response_cache order by at desc limit ${MAX_ENTRIES})`);
}

export async function cachedFromDisk(key: string): Promise<Cached | undefined> {
  if (!toDisk) return undefined;
  const [row] = await db.select().from(responseCacheRows).where(eq(responseCacheRows.key, key));
  if (!row) return undefined;
  try {
    const value = JSON.parse(decrypt(row.data)) as Cached;
    return Date.now() - value.at < keepMs ? value : undefined;
  } catch {
    return undefined;
  }
}
export const cacheSize = () => entries.size;
