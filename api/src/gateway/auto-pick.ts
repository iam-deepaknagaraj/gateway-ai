/**
 * The "auto" model: looks at a request and picks which of your routes should take it, using plain rules (no extra model
 * call, so it adds no time or tokens). A conversation then stays on what it started with: switching model halfway through a
 * task hurts the result and throws away whatever the provider had cached.
 */
import { createHash } from "node:crypto";

export const AUTO = "auto";

type Msg = { role?: string; content?: unknown };

/** Rough tokens (about 4 characters each), skipping image data, which providers count their own way. */
function size(v: unknown): number {
  if (typeof v === "string") return Math.ceil(v.length / 4);
  if (Array.isArray(v)) return v.reduce<number>((n, x) => n + size(x), 0);
  if (v && typeof v === "object") return Object.entries(v).reduce((n, [k, x]) => (k === "image_url" || k === "url" || k === "role" || k === "type" ? n : n + size(x)), 0);
  return 0;
}

export type TokenParts = { system: number; tools: number; history: number; toolResults: number; latest: number };

/** Where a request's input goes: instructions, tool list, earlier turns, tool output, and the newest message from the user. */
export function tokenParts(body: Record<string, unknown>): TokenParts {
  const msgs = Array.isArray(body.messages) ? (body.messages as Msg[]) : [];
  const parts: TokenParts = { system: 0, tools: size(body.tools), history: 0, toolResults: 0, latest: 0 };
  const lastUser = msgs.map((m) => m.role).lastIndexOf("user");
  msgs.forEach((m, i) => {
    const n = size(m);
    if (m.role === "system" || m.role === "developer") parts.system += n;
    else if (m.role === "tool" || m.role === "function") parts.toolResults += n;
    else if (i === lastUser) parts.latest += n;
    else parts.history += n;
  });
  return parts;
}

const textOf = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((p) => (typeof p?.text === "string" ? p.text : "")).join("\n") : "";

const THINKING = /\b(why|debug|root cause|design|architect\w*|trade-?offs?|prove|analy[sz]e|compare|step by step|plan out|diagnose)\b/i;
const CODING = /```|\b(code|function|class|bug|error|exception|stack ?trace|implement|refactor|compile|build|test|script|api|sql|component)\b/i;
const HOUSEKEEPING = /\b(title|summari[sz]e (this|the) (chat|conversation)|name this (chat|conversation)|commit message)\b/i;

/** The first of these routes that exists, else the first route there is. */
export function pickRoute(body: Record<string, unknown>, routes: string[]): { route: string; why: string } | null {
  const have = (...wanted: string[]) => wanted.find((w) => routes.some((r) => r.toLowerCase() === w));
  const choose = (why: string, ...wanted: string[]) => {
    const route = have(...wanted, "best", "coding", "chat", "fast") ?? routes[0];
    return route ? { route, why } : null;
  };
  const msgs = Array.isArray(body.messages) ? (body.messages as Msg[]) : [];
  const asked = textOf([...msgs].reverse().find((m) => m.role === "user")?.content);
  const parts = tokenParts(body);
  const total = parts.system + parts.tools + parts.history + parts.toolResults + parts.latest;
  if (Array.isArray(body.tools) && body.tools.length) return choose("uses tools", "coding");
  const shortReply = typeof body.max_tokens === "number" && body.max_tokens <= 200;
  if (total < 2000 && (shortReply || HOUSEKEEPING.test(asked))) return choose("small background job", "fast");
  if (THINKING.test(asked)) return choose("needs thinking through", "reasoning");
  if (CODING.test(asked)) return choose("about code", "coding");
  if (total < 500) return choose("short question", "fast", "chat");
  return choose("general request", "chat");
}

/* ── staying put ── */

type Memo = { route: string; why: string; at: number };
const memos = new Map<string, Memo>();
const KEEP_MS = 30 * 60_000;
const MAX_MEMOS = 500;

/* Which model (as "accountId:model") answered each conversation last, per route: it goes first next time, on any strategy. */
const pins = new Map<string, { on: string; at: number; keep: number }>();
const MAX_PINS = 5000;
const pinKey = (id: string, route: string) => `${id}|${route.toLowerCase()}`;

export function pinned(id: string, route: string) {
  const p = pins.get(pinKey(id, route));
  return p && Date.now() - p.at < p.keep ? p.on : undefined;
}

/** `cached` conversations stay longer: their model holds a prompt cache worth coming back to. */
export function pin(id: string, route: string, on: string, cached = false) {
  const key = pinKey(id, route);
  pins.delete(key);
  pins.set(key, { on, at: Date.now(), keep: cached ? 2 * KEEP_MS : KEEP_MS });
  if (pins.size > MAX_PINS) pins.delete(pins.keys().next().value!);
}

/** Only a conversation that already has a reply in it has something to stay with; one-off requests are spread as usual. */
export const isFollowUp = (body: Record<string, unknown>) => Array.isArray(body.messages) && (body.messages as Msg[]).some((m) => m.role === "assistant");

/** The same conversation again: same key and same opening message, or the same `x-session-id` when the client sends one. */
export function conversationId(keyId: number | null, body: Record<string, unknown>, sessionId?: string | null) {
  const given = sessionId?.trim();
  if (given) return createHash("sha256").update(`${keyId}\nsession:${given.slice(0, 200)}`).digest("hex");
  const first = Array.isArray(body.messages) ? (body.messages as Msg[]).find((m) => m.role === "user") : undefined;
  return createHash("sha256").update(`${keyId}\n${textOf(first?.content).slice(0, 4000)}`).digest("hex");
}

export function recall(id: string) {
  const m = memos.get(id);
  return m && Date.now() - m.at < KEEP_MS ? m : undefined;
}

export function remember(id: string, memo: Omit<Memo, "at">) {
  memos.delete(id);
  memos.set(id, { ...memo, at: Date.now() });
  if (memos.size > MAX_MEMOS) memos.delete(memos.keys().next().value!);
}
