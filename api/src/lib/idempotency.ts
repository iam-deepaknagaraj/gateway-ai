import { createHash } from "node:crypto";
import { eq, lt } from "drizzle-orm";
import { db } from "../db/client.js";
import { idempotencyClaims } from "../db/schema.js";

/**
 * Safe retries for non-streamed chat requests. A client that times out and retries with the same `Idempotency-Key` gets the answer
 * it already paid for instead of a second request. The same key with different content is a 409. Streams are never covered, an
 * answer cut off by the length limit is never stored, and only finished requests count (two that race both run). A database
 * failure means "no replay": this must never stop a request.
 */
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const idempotencyTtlMs = () => {
  const n = Number(process.env.IDEMPOTENCY_TTL_MS);
  return Number.isFinite(n) && n > 0 ? n : 24 * 3600_000;
};

/** The client's key, or null when absent, empty or longer than 255 bytes. */
export function normalizeIdempotencyKey(raw: string | null | undefined): string | null {
  const k = raw?.split(",")[0]?.trim(); // a repeated header arrives joined: the first value wins
  return k && Buffer.byteLength(k, "utf8") <= 255 ? k : null;
}
/** Stored under a hash that includes who asked, so two gateway keys can use the same word without meeting. */
export const hashIdempotencyKey = (scope: string | number | null, key: string) => sha(`${scope}\n${key}`);

/** Exactly the fields that make two requests "the same": a default left out is not the same as the default written. */
export function fingerprint(body: Record<string, unknown>): string {
  const pick = ["model", "messages", "temperature", "top_p", "max_tokens", "max_completion_tokens", "tools", "tool_choice", "stop", "response_format", "seed", "n", "reasoning_effort", "parallel_tool_calls"];
  return sha(JSON.stringify(pick.map((k) => [k, body[k] ?? null])));
}

export type Lookup = { state: "miss" } | { state: "replay"; status: number; body: string } | { state: "conflict" };

export async function lookup(keyHash: string, fp: string, now = Date.now()): Promise<Lookup> {
  try {
    const [row] = await db.select().from(idempotencyClaims).where(eq(idempotencyClaims.keyHash, keyHash));
    if (!row || row.expiresAt.getTime() <= now) return { state: "miss" };
    return row.fingerprint === fp ? { state: "replay", status: row.responseStatus, body: row.responseBody } : { state: "conflict" };
  } catch {
    return { state: "miss" };
  }
}

export async function store(keyHash: string, fp: string, status: number, body: string, now = Date.now()): Promise<void> {
  try {
    const expiresAt = new Date(now + idempotencyTtlMs());
    await db.insert(idempotencyClaims).values({ keyHash, fingerprint: fp, responseStatus: status, responseBody: body, expiresAt }).onConflictDoUpdate({
      target: idempotencyClaims.keyHash,
      set: { fingerprint: fp, responseStatus: status, responseBody: body, expiresAt, createdAt: new Date(now) },
    });
  } catch {
    /* best effort */
  }
}

/** Only a complete answer is worth replaying. */
export function storable(status: number, body: string): boolean {
  if (status !== 200) return false;
  try {
    const j = JSON.parse(body) as { error?: unknown; choices?: { finish_reason?: string }[] };
    return !j.error && Array.isArray(j.choices) && j.choices.length > 0 && !j.choices.some((c) => c?.finish_reason === "length");
  } catch {
    return false;
  }
}

export const pruneIdempotency = (now = Date.now()) => db.delete(idempotencyClaims).where(lt(idempotencyClaims.expiresAt, new Date(now))).catch(() => undefined);
