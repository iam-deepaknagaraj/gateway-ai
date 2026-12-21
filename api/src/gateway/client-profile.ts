/**
 * Client profiles: a gateway key can carry a system prompt that the gateway puts on the front of every request made with
 * that key, so one tool (a coding agent, a support bot) always gets its own instructions whatever it sends. The prompt is
 * added as the first system message and the client's own messages follow unchanged. A request that already starts with
 * this exact prompt is left alone, so a retry or replay never doubles it.
 */
export const MAX_PROFILE_PROMPT = 8000;

export function withClientPrompt(body: Record<string, unknown>, prompt: string | null | undefined): Record<string, unknown> {
  const text = (prompt ?? "").trim();
  if (!text || !Array.isArray(body.messages)) return body;
  const first = body.messages[0] as { role?: string; content?: unknown } | undefined;
  if (first?.role === "system" && first.content === text) return body;
  return { ...body, messages: [{ role: "system", content: text }, ...body.messages] };
}
