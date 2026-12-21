/**
 * The engines of the prompt-compression pipeline. Each takes a request body and returns a new one with an estimate of the tokens
 * it left out (characters / 4). They only ever rewrite the text of tool results: the last user turn, system prompts, assistant
 * text and tool definitions are never touched here. An engine never mutates its input.
 */
export type Body = Record<string, unknown>;
export type EngineResult = { body: Body; savedTokens: number };
export type Engine = { name: EngineName; lossless: boolean; run: (body: Body, o: { target: number | null }) => EngineResult };
export const ENGINE_NAMES = ["whitespace", "jsonCompact", "toolFilter", "trim"] as const;
export type EngineName = (typeof ENGINE_NAMES)[number];

type Msg = { role?: string; content?: unknown };
const isTool = (m: Msg) => m.role === "tool" || m.role === "function";
const textOf = (c: unknown): string | null => (typeof c === "string" ? c : null); // arrays of parts and images are left alone
const KEEP_RECENT = 4;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
export const stripAnsi = (s: string) => s.replace(ANSI, "");

/** Rewrites the text of selected tool results. `pick` says which (by index among the tool results), `fn` returns the new text. */
function mapToolText(body: Body, pick: (i: number, total: number) => boolean, fn: (t: string) => string): EngineResult {
  const same = { body, savedTokens: 0 };
  if (!Array.isArray(body.messages)) return same;
  const msgs = body.messages as Msg[];
  const total = msgs.filter(isTool).length;
  let n = -1;
  let saved = 0;
  const messages = msgs.map((m) => {
    if (!isTool(m)) return m;
    n++;
    const t = textOf(m.content);
    if (t == null || !pick(n, total)) return m;
    const out = fn(t);
    if (out.length >= t.length) return m;
    saved += t.length - out.length;
    return { ...m, content: out };
  });
  return saved ? { body: { ...body, messages }, savedTokens: Math.round(saved / 4) } : same;
}
const old = (i: number, total: number) => i < total - KEEP_RECENT;

/** Trailing spaces, Windows line ends and long runs of blank lines, outside code fences. */
export function tidyWhitespace(t: string): string {
  let fenced = false;
  const out: string[] = [];
  let blanks = 0;
  for (const raw of t.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) fenced = !fenced;
    const line = fenced ? raw : raw.replace(/[ \t]+$/, "");
    if (!fenced && line === "") {
      if (++blanks > 1) continue;
    } else blanks = 0;
    out.push(line);
  }
  return out.join("\n");
}

const whitespace: Engine = { name: "whitespace", lossless: true, run: (b) => mapToolText(b, () => true, tidyWhitespace) };

/** JSON that was pretty-printed is sent as one line. Same data, fewer characters. */
const jsonCompact: Engine = {
  name: "jsonCompact",
  lossless: true,
  run: (b) =>
    mapToolText(
      b,
      () => true,
      (t) => {
        const s = t.trim();
        if (!(s.startsWith("{") || s.startsWith("["))) return t;
        try {
          return JSON.stringify(JSON.parse(s));
        } catch {
          return t;
        }
      },
    ),
};

/** Colour codes, progress-bar redraws and runs of identical lines in older tool output. */
export function filterToolText(t: string): string {
  const lines = stripAnsi(t)
    .split("\n")
    .map((l) => (l.includes("\r") ? (l.split("\r").filter(Boolean).pop() ?? "") : l));
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    let j = i;
    while (j + 1 < lines.length && lines[j + 1] === lines[i]) j++;
    out.push(lines[i]!);
    if (j - i >= 2) out.push(`[the line above repeated ${j - i} more times]`);
    else for (let k = i + 1; k <= j; k++) out.push(lines[k]!);
    i = j + 1;
  }
  return out.join("\n");
}
const toolFilter: Engine = { name: "toolFilter", lossless: false, run: (b) => mapToolText(b, old, filterToolText) };

const HEAD = 600;
const TAIL = 300;
const MIN = 1800;
const ERROR_LINE = /\b(error|exception|traceback|fatal|failed|panic)\b/i;
/** Long older tool output shrinks to its start and end, plus any lines of it that report an error. */
export function trimToolText(t: string): string {
  if (t.length <= MIN) return t;
  const middle = t.slice(HEAD, t.length - TAIL);
  const errors = middle.split("\n").filter((l) => ERROR_LINE.test(l)).slice(0, 20);
  const kept = errors.length ? `\nLines with errors from the part that was left out:\n${errors.join("\n")}\n` : "";
  return `${t.slice(0, HEAD)}\n[${middle.length} characters of this older result were left out to save tokens.]${kept}\n${t.slice(-TAIL)}`;
}
const trim: Engine = { name: "trim", lossless: false, run: (b) => mapToolText(b, old, trimToolText) };

export const ENGINES: Record<EngineName, Engine> = { whitespace, jsonCompact, toolFilter, trim };
