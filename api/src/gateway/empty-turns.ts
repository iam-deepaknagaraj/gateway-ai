/**
 * When a reply is cut off, some editors keep an empty assistant turn in the history. Several providers reject the whole
 * conversation for it ("must have non-empty content or tool calls"), so every retry fails. It says nothing: leave it out.
 */
import { saysSomething } from "./first-data.js";

export function dropEmptyTurns(body: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(body.messages)) return body;
  const kept = (body.messages as any[]).filter((m) => m?.role !== "assistant" || saysSomething(m));
  return kept.length === body.messages.length ? body : { ...body, messages: kept };
}
