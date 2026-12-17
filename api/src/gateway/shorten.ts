/**
 * Shortens old tool output (file contents, command results) before a request goes upstream. Agents resend all of it on
 * every step, although they mostly work from the latest few results. The newest results are never touched.
 */
const KEEP_RECENT = 4;
/** The boundary moves this many results at a time, so the start of a conversation stays identical between steps and provider caching still works. */
const STEP = 4;
const LIMIT = 4000; // characters; shorter results are left as they are
const HEAD = 1500;
const TAIL = 700;

type Msg = { role?: string; content?: unknown };

const textOf = (content: unknown): string | null => {
  if (typeof content === "string") return content;
  if (Array.isArray(content) && content.every((p) => p?.type === "text" && typeof p.text === "string")) return content.map((p) => p.text).join("\n");
  return null; // images and the like are left alone
};

/** Which tool results count as old: the same boundary for every step that trims them. */
function oldResults(msgs: Msg[]) {
  const results = msgs.flatMap((m, i) => (m.role === "tool" || m.role === "function" ? [i] : []));
  return new Set(results.slice(0, Math.floor(Math.max(0, results.length - KEEP_RECENT) / STEP) * STEP));
}

const REPEAT_MIN = 400; // characters; short results are cheaper to repeat than to explain

/**
 * An agent often reads the same file or runs the same command again, and every copy is sent on every step. An older result that
 * is word for word the same as an earlier one is replaced by a short pointer to it. The first copy and the newest results stay whole.
 */
export function dropRepeats(body: Record<string, unknown>): { body: Record<string, unknown>; savedTokens: number } {
  const same = { body, savedTokens: 0 };
  if (!Array.isArray(body.messages)) return same;
  const msgs = body.messages as Msg[];
  const old = oldResults(msgs);
  if (!old.size) return same;
  const seen = new Set<string>();
  let saved = 0;
  const messages = msgs.map((m, i) => {
    if (m.role !== "tool" && m.role !== "function") return m;
    const text = textOf(m.content);
    if (text == null || text.length < REPEAT_MIN) return m;
    if (!seen.has(text)) {
      seen.add(text);
      return m;
    }
    if (!old.has(i)) return m;
    const note = `[Same result as an earlier tool message in this conversation (${text.length} characters). ai-routes left the repeat out to save tokens.]`;
    saved += text.length - note.length;
    return { ...m, content: note };
  });
  return saved > 0 ? { body: { ...body, messages }, savedTokens: Math.round(saved / 4) } : same;
}

export function shortenToolOutput(body: Record<string, unknown>): { body: Record<string, unknown>; savedTokens: number } {
  const same = { body, savedTokens: 0 };
  if (!Array.isArray(body.messages)) return same;
  const msgs = body.messages as Msg[];
  const old = oldResults(msgs);
  if (!old.size) return same;

  let saved = 0;
  const messages = msgs.map((m, i) => {
    const text = old.has(i) ? textOf(m.content) : null;
    if (text == null || text.length <= LIMIT) return m;
    const cut = text.length - HEAD - TAIL;
    const short = `${text.slice(0, HEAD)}\n\n[ai-routes left out ${cut} characters of this older result to save tokens. Run the tool again if you need them.]\n\n${text.slice(-TAIL)}`;
    saved += text.length - short.length;
    return { ...m, content: short };
  });
  return saved ? { body: { ...body, messages }, savedTokens: Math.round(saved / 4) } : same;
}

/* ── tool lists ── */

const TOOL_TEXT = 600; // characters of a tool's description that are kept
const FIELD_TEXT = 200; // and of each parameter's

/** Cut at the end of a sentence or line where one is near, so the text still reads. */
function cut(text: string, max: number) {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const stop = Math.max(head.lastIndexOf(". "), head.lastIndexOf("\n"));
  return `${head.slice(0, stop > max / 2 ? stop + 1 : max).trimEnd()} …`;
}

function slim(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(slim);
  if (!schema || typeof schema !== "object") return schema;
  return Object.fromEntries(Object.entries(schema).filter(([k]) => k !== "$schema").map(([k, v]) => [k, k === "description" && typeof v === "string" ? cut(v, FIELD_TEXT) : slim(v)]));
}

/**
 * Editors send dozens of tools with very long descriptions on every step. Names and parameters stay exactly as they are;
 * only the prose is cut. The same list always comes out the same, so provider caching still works.
 */
export function shortenTools(body: Record<string, unknown>): { body: Record<string, unknown>; savedTokens: number } {
  if (!Array.isArray(body.tools) || !body.tools.length) return { body, savedTokens: 0 };
  const tools = (body.tools as any[]).map((t) =>
    t?.function ? { ...t, function: { ...t.function, ...(typeof t.function.description === "string" ? { description: cut(t.function.description, TOOL_TEXT) } : {}), ...(t.function.parameters ? { parameters: slim(t.function.parameters) } : {}) } } : t,
  );
  const saved = JSON.stringify(body.tools).length - JSON.stringify(tools).length;
  return saved > 0 ? { body: { ...body, tools }, savedTokens: Math.round(saved / 4) } : { body, savedTokens: 0 };
}
