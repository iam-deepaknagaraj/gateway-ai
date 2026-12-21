/**
 * Three opt-in ways to send less. All fail open: when unsure, or when anything goes wrong, the request goes out unchanged.
 * The newest user message is never touched.
 */
import { createHash } from "node:crypto";

type J = Record<string, any>;
export type Saved = { body: J; savedTokens: number };

const textOf = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p: J) => p?.text ?? "").join(" ") : "");
const size = (v: unknown) => Math.round(JSON.stringify(v ?? "").length / 4);

/* ── only the tools likely to be needed ── */

const MANY = 20; // shorter lists are cheap enough to send whole
const FEWEST = 8; // if fewer than this look relevant, the guess is too thin to act on
// what editing agents need whatever the words of the request
const ALWAYS = /^(read|write|edit|bash|shell|run|exec|grep|glob|search|list|ls|apply|patch|todo|task)/i;
const chosen = new Map<string, Set<string>>(); // per conversation, only ever grows, so the list (and provider caching) settles
const words = (s: string) => new Set(s.toLowerCase().replace(/([a-z])([A-Z])/g, "$1 $2").split(/[^a-z0-9]+/).filter((w) => w.length > 3));

export function selectTools(body: J, conversation: string | null): Saved {
  const same = { body, savedTokens: 0 };
  const tools = body.tools as J[] | undefined;
  if (!Array.isArray(tools) || tools.length <= MANY) return same;
  const msgs = (body.messages ?? []) as J[];
  const used = new Set<string>(msgs.flatMap((m) => (m.tool_calls ?? []).map((t: J) => String(t.function?.name))));
  const asked = words(msgs.filter((m) => m.role === "user").map((m) => textOf(m.content)).join(" "));
  const forced = typeof body.tool_choice === "object" ? body.tool_choice?.function?.name : undefined;
  const key = conversation ?? "";
  const before = chosen.get(key);
  const keep = tools.filter((t) => {
    const f = t.function;
    if (!f?.name) return true;
    return used.has(f.name) || before?.has(f.name) || f.name === forced || ALWAYS.test(f.name) || [...words(`${f.name} ${f.description ?? ""}`.slice(0, 300))].some((w) => asked.has(w));
  });
  if (keep.length < FEWEST || keep.length === tools.length) return same;
  if (key) {
    chosen.set(key, new Set(keep.map((t) => String(t.function?.name))));
    if (chosen.size > 500) chosen.delete(chosen.keys().next().value!);
  }
  return { body: { ...body, tools: keep }, savedTokens: size(tools) - size(keep) };
}

/* ── a cap for small background jobs ── */

const SMALL_JOB = /\b(title|name this (chat|conversation)|commit message)\b/i;
export const SMALL_JOB_MAX = 1000; // room for a model that thinks first

export function capShortTask(body: J): J {
  if (body.max_tokens != null || body.max_completion_tokens != null || body.tools?.length) return body;
  const msgs = (body.messages ?? []) as J[];
  if (msgs.length > 3 || size(msgs) > 2000) return body;
  return SMALL_JOB.test(msgs.map((m) => textOf(m.content)).join(" ")) ? { ...body, max_tokens: SMALL_JOB_MAX } : body;
}

/* ── summarise old turns ── */

const KEEP_NEWEST = 6;
const STEP = 8; // the cut moves in jumps, so one summary serves several steps
const summaries = new Map<string, string>();

export const SUMMARY_PROMPT =
  "Summarise the conversation below so that another assistant can carry it on. Keep every file name, number, error message, decision and open task exactly. Do not answer anything in it.";

/** `ask` sends the old part to a model and returns its summary, or null. */
export async function summarizeOld(body: J, overTokens: number, ask: (transcript: string) => Promise<string | null>): Promise<Saved> {
  const same = { body, savedTokens: 0 };
  const msgs = body.messages as J[] | undefined;
  if (!Array.isArray(msgs) || size(msgs) <= overTokens) return same;
  const head = msgs.findIndex((m) => m.role !== "system" && m.role !== "developer");
  if (head < 0) return same;
  const limit = head + Math.floor(Math.max(0, msgs.length - head - KEEP_NEWEST) / STEP) * STEP;
  // cut where the user speaks, so a tool call is never separated from its result
  let cut = -1;
  for (let i = Math.min(limit, msgs.length - 1); i > head; i--)
    if (msgs[i].role === "user") {
      cut = i;
      break;
    }
  if (cut < 0) return same;
  const old = msgs.slice(head, cut);
  const id = createHash("sha256").update(JSON.stringify(old)).digest("hex");
  let summary = summaries.get(id);
  if (!summary) {
    const transcript = old.map((m) => `${m.role}: ${textOf(m.content)}${m.tool_calls ? ` [called ${m.tool_calls.map((t: J) => `${t.function?.name}(${String(t.function?.arguments).slice(0, 200)})`).join(", ")}]` : ""}`).join("\n\n");
    summary = (await ask(transcript).catch(() => null))?.trim() || undefined;
    if (!summary) return same;
    summaries.set(id, summary);
    if (summaries.size > 200) summaries.delete(summaries.keys().next().value!);
  }
  const note = { role: "user", content: `[Summary of the earlier part of this conversation]\n${summary}` };
  const next = [...msgs.slice(0, head), note, { role: "assistant", content: "Understood. I will carry on from there." }, ...msgs.slice(cut)];
  const saved = size(msgs) - size(next);
  return saved > 0 ? { body: { ...body, messages: next }, savedTokens: saved } : same;
}
