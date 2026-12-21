/**
 * Opt-in: secrets and personal data are swapped for placeholders before a request leaves this machine, and swapped back in
 * the reply, so a file the model writes back still holds the real values. Nothing is stored: the list lives only for the request.
 */
import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { appSettings } from "../db/schema.js";

type J = Record<string, any>;
export type Masking = { secrets: boolean; personal: boolean };

const KEY = "masking";
let current: Masking | null = null;
export async function getMasking(): Promise<Masking> {
  if (current) return current;
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, KEY));
  try {
    current = { secrets: false, personal: false, ...(row ? JSON.parse(row.value) : {}) };
  } catch {
    current = { secrets: false, personal: false };
  }
  return current!;
}
export async function setMasking(v: Masking) {
  const value = JSON.stringify(v);
  await db.insert(appSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  current = v;
}

/** In each pattern, the last group (if any) is the part that is hidden; the rest stays readable. */
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(?:sk-[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|ar[sk]?[-_][A-Za-z0-9]{32,})\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /(\bBearer )([A-Za-z0-9._~+/=-]{20,})/g,
  /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)([^\s@/]+)(?=@)/gi,
  // password = "…": only values with a digit and no code punctuation, so `token = getToken()` is left alone
  /(\b[\w-]*(?:password|passwd|secret|token|api[_-]?key)["']?\s*[:=]\s*["']?)((?=[^\s"',;()$<{]*\d)[^\s"',;()$<{]{8,})/gi,
];
const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;
const CARD = /\b(?:\d[ -]?){12,18}\d\b/g;
const luhn = (s: string) => {
  const d = [...s.replace(/\D/g, "")].reverse().map(Number);
  return d.reduce((sum, n, i) => sum + (i % 2 ? (n > 4 ? n * 2 - 9 : n * 2) : n), 0) % 10 === 0;
};

export function maskRequest(body: J, rules: Masking): { body: J; originals: string[] } {
  const originals: string[] = [];
  if ((!rules.secrets && !rules.personal) || !Array.isArray(body.messages)) return { body, originals };
  const hide = (value: string) => {
    let i = originals.indexOf(value);
    if (i < 0) i = originals.push(value) - 1;
    return `[[MASKED_${i + 1}]]`;
  };
  const text = (s: string) => {
    let out = s;
    if (rules.secrets) for (const re of SECRETS) out = out.replace(re, (all: string, a?: unknown, b?: unknown) => (typeof a === "string" && typeof b === "string" ? `${a}${hide(b)}` : hide(all))); // without groups, `a` is the position
    if (rules.personal) out = out.replace(EMAIL, hide).replace(CARD, (m) => (luhn(m) ? hide(m) : m));
    return out;
  };
  const deep = (v: unknown): unknown => (typeof v === "string" ? text(v) : Array.isArray(v) ? v.map(deep) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) : v);
  const args = (s: string) => {
    try {
      return JSON.stringify(deep(JSON.parse(s)));
    } catch {
      return text(s);
    }
  };
  const messages = (body.messages as J[]).map((m) => ({
    ...m,
    ...(typeof m.content === "string" ? { content: text(m.content) } : Array.isArray(m.content) ? { content: m.content.map((p: J) => (typeof p?.text === "string" ? { ...p, text: text(p.text) } : p)) } : {}),
    ...(Array.isArray(m.tool_calls) ? { tool_calls: m.tool_calls.map((t: J) => ({ ...t, function: { ...t.function, arguments: args(String(t.function?.arguments ?? "")) } })) } : {}),
  }));
  return originals.length ? { body: { ...body, messages }, originals } : { body, originals };
}

const PLACEHOLDER = /\[\[MASKED_(\d+)\]\]/g;
/** `json`: the text is itself JSON (tool arguments), so what goes back in has to be escaped. */
const restore = (s: string, originals: string[], json = false) =>
  s.replace(PLACEHOLDER, (all, n) => {
    const v = originals[Number(n) - 1];
    return v === undefined ? all : json ? JSON.stringify(v).slice(1, -1) : v;
  });

function restoreMessage(m: J, originals: string[]) {
  if (typeof m.content === "string") m.content = restore(m.content, originals);
  if (typeof m.reasoning_content === "string") m.reasoning_content = restore(m.reasoning_content, originals);
  for (const t of m.tool_calls ?? []) if (typeof t.function?.arguments === "string") t.function.arguments = restore(t.function.arguments, originals, true);
}

/** How much of the end of a piece could be the start of a placeholder that the next piece finishes. */
function unfinished(s: string) {
  const at = s.lastIndexOf("[[") >= 0 && !/\]\]/.test(s.slice(s.lastIndexOf("[["))) ? s.lastIndexOf("[[") : s.endsWith("[") ? s.length - 1 : -1;
  if (at < 0) return 0;
  const tail = s.slice(at);
  return "[[MASKED_".startsWith(tail) || /^\[\[MASKED_\d*\]?$/.test(tail) ? tail.length : 0;
}

function restoreStream(originals: string[]): TransformStream<Uint8Array, Uint8Array> {
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  let buf = "";
  const held = new Map<string, string>();
  const piece = (key: string, text: string, json: boolean, last: boolean) => {
    const all = (held.get(key) ?? "") + text;
    const keep = last ? 0 : unfinished(all);
    held.set(key, all.slice(all.length - keep));
    return restore(all.slice(0, all.length - keep), originals, json);
  };
  const line = (l: string) => {
    if (!l.startsWith("data:") || l.includes("[DONE]")) return l;
    try {
      const j = JSON.parse(l.slice(5));
      for (const ch of j.choices ?? []) {
        const d = (ch.delta ??= {});
        const last = !!ch.finish_reason;
        for (const field of ["content", "reasoning_content"]) {
          const key = `${ch.index ?? 0}:${field}`;
          if (typeof d[field] === "string" || (last && held.get(key))) d[field] = piece(key, d[field] ?? "", false, last);
        }
        for (const t of d.tool_calls ?? []) if (typeof t.function?.arguments === "string") t.function.arguments = piece(`${ch.index ?? 0}:tool${t.index ?? 0}`, t.function.arguments, true, last);
        if (last)
          for (const [key, rest] of held) {
            const tool = /^(\d+):tool(\d+)$/.exec(key);
            if (rest && tool && Number(tool[1]) === (ch.index ?? 0)) (d.tool_calls ??= []).push({ index: Number(tool[2]), function: { arguments: piece(key, "", true, true) } });
          }
      }
      return `data: ${JSON.stringify(j)}`;
    } catch {
      return l;
    }
  };
  return new TransformStream({
    transform(chunk, ctl) {
      buf += dec.decode(chunk, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop()!;
      if (lines.length) ctl.enqueue(enc.encode(lines.map(line).join("\n") + "\n"));
    },
    flush(ctl) {
      if (buf) ctl.enqueue(enc.encode(line(buf)));
    },
  });
}

export async function restoreReply(res: Response, originals: string[]): Promise<Response> {
  if (!originals.length || !res.ok || !res.body) return res;
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  if (headers.get("content-type")?.includes("event-stream")) return new Response(res.body.pipeThrough(restoreStream(originals)), { status: res.status, headers });
  const raw = await res.text();
  try {
    const j = JSON.parse(raw);
    for (const ch of j.choices ?? []) if (ch.message) restoreMessage(ch.message, originals);
    return new Response(JSON.stringify(j), { status: res.status, headers });
  } catch {
    return new Response(raw, { status: res.status, headers });
  }
}
