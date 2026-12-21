/** Is there something plainly wrong with a finished (not streamed) answer? Returns what, or null. */
type J = Record<string, any>;

const REFUSAL = /^\s*(i['’]?m sorry,? (but )?i (can['’]?t|cannot|am unable)|i (can['’]?t|cannot|am unable to|won['’]?t) (help|assist|comply|provide))/i;

const parses = (s: string) => {
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
};

export function replyFlaw(reply: J, request: J, offered: Set<string>): string | null {
  const choice = reply.choices?.[0];
  if (!choice) return null;
  const msg = choice.message ?? {};
  const text = typeof msg.content === "string" ? msg.content : "";
  // a limit the app set itself is its own business
  if (choice.finish_reason === "length" && request.max_tokens == null && request.max_completion_tokens == null) return "it was cut off";
  for (const t of msg.tool_calls ?? []) {
    if (offered.size && !offered.has(t.function?.name)) return "it called a tool that does not exist";
    if (!parses(t.function?.arguments || "{}")) return "its tool call was not valid JSON";
  }
  if (!msg.tool_calls?.length && /^json/.test(request.response_format?.type ?? "") && !parses(text.replace(/^\s*```(json)?|```\s*$/g, ""))) return "it was not the JSON asked for";
  if (msg.refusal || choice.finish_reason === "content_filter" || REFUSAL.test(text)) return "it refused";
  return null;
}
