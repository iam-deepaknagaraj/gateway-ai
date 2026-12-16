/**
 * Answers an identical request from memory instead of spending free quota on it again. Only requests that ask for a
 * repeatable answer (temperature 0, or embeddings) are kept, per gateway key, for a few minutes. Nothing goes to disk.
 */
import { createHash } from "node:crypto";

export type Cached = { at: number; headers: [string, string][]; body: string };

const KEEP_MS = 10 * 60_000;
const MAX_ENTRIES = 200;
const MAX_CHARS = 512_000;
const entries = new Map<string, Cached>();

/** The key for this request, or null when its answer should not be reused. */
export function cacheKey(scope: string, path: string, raw: string): string | null {
  if (!path.endsWith("/embeddings")) {
    try {
      if ((JSON.parse(raw) as { temperature?: unknown }).temperature !== 0) return null;
    } catch {
      return null;
    }
  }
  return createHash("sha256").update(`${scope}\n${path}\n${raw}`).digest("hex");
}

export function cached(key: string) {
  const e = entries.get(key);
  if (e && Date.now() - e.at >= KEEP_MS) entries.delete(key);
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
    })
    .catch(() => {}); // cut off part way: nothing to keep
  return new Response(out, res);
}

export const clearCache = () => entries.clear();
