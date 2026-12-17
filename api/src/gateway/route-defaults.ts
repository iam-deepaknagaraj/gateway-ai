/**
 * Per-route defaults for the answer: a cap on its length and a short note asking for brevity. Both are off until set on the route.
 * They only fill in what the caller left out, so a request that sets its own max_tokens keeps it.
 */
export const CONCISE_NOTE = "Answer briefly and directly. Skip preambles, restating the question and closing offers of more help.";

export interface RouteDefaults {
  maxTokens: number | null;
  concise: boolean;
}

type Msg = { role?: string; content?: unknown };

export function applyRouteDefaults(body: Record<string, unknown>, d: RouteDefaults | null | undefined): Record<string, unknown> {
  if (!d || (!d.maxTokens && !d.concise)) return body;
  let out = body;
  if (d.maxTokens && body.max_tokens == null && body.max_completion_tokens == null) out = { ...out, max_tokens: d.maxTokens };
  if (d.concise && Array.isArray(body.messages)) {
    const msgs = body.messages as Msg[];
    const first = msgs[0];
    if (first?.role === "system" && typeof first.content === "string") {
      if (!first.content.includes(CONCISE_NOTE)) out = { ...out, messages: [{ ...first, content: `${first.content}\n\n${CONCISE_NOTE}` }, ...msgs.slice(1)] };
    } else if (first?.role !== "system") {
      out = { ...out, messages: [{ role: "system", content: CONCISE_NOTE }, ...msgs] };
    }
  }
  return out;
}
