/** What kind of work a request is, read from the request itself: no model is asked, so it costs nothing. */
export type TaskType = "agent" | "vision" | "reasoning" | "code" | "chat";

const THINKING = /\b(why|debug|root cause|design|architect\w*|trade-?offs?|prove|analy[sz]e|compare|step by step|plan out|diagnose)\b/i;
const CODING = /```|\b(code|function|class|bug|error|exception|stack ?trace|implement|refactor|compile|build|test|script|api|sql|component)\b/i;

export function taskType(body: Record<string, any>, vision: boolean): TaskType {
  if (vision) return "vision";
  if (Array.isArray(body.tools) && body.tools.length) return "agent";
  const last = Array.isArray(body.messages) ? [...body.messages].reverse().find((m: any) => m?.role === "user") : null;
  const text = typeof last?.content === "string" ? last.content : Array.isArray(last?.content) ? last.content.map((p: any) => p?.text ?? "").join(" ") : "";
  return THINKING.test(text) ? "reasoning" : CODING.test(text) ? "code" : "chat";
}
