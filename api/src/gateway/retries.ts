/**
 * The same app sending the very same request again moments after it was answered usually means the answer was no good.
 * Only requests made with a gateway key count: someone trying prompts in the app is comparing, not complaining.
 */
import { createHash } from "node:crypto";

const WITHIN_MS = 2 * 60_000;
const answered = new Map<string, { requestId: string; at: number }>();

export const requestPrint = (keyId: number, body: Record<string, unknown>) => createHash("sha256").update(JSON.stringify([keyId, body.model, body.messages])).digest("hex");

/** The request this one repeats, once. */
export function repeats(print: string): string | null {
  const before = answered.get(print);
  answered.delete(print);
  return before && Date.now() - before.at < WITHIN_MS ? before.requestId : null;
}

export function noteAnswered(print: string, requestId: string) {
  answered.set(print, { requestId, at: Date.now() });
  if (answered.size > 1000) answered.delete(answered.keys().next().value!);
}
