/**
 * Some models answer a tool request with the call written out as text, or with arguments that aren't quite JSON. The agent
 * then sees an ordinary reply and stalls. Here such replies are turned back into proper tool calls. Only when the request
 * offered tools, only for names it offered, and only when the whole reply is the call, so ordinary answers are left alone.
 */
import { randomUUID } from "node:crypto";

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

export function toolNames(body: Record<string, unknown>): Set<string> {
  const tools = Array.isArray(body.tools) ? (body.tools as { function?: { name?: unknown } }[]) : [];
  return new Set(tools.map((t) => t?.function?.name).filter((n): n is string => typeof n === "string"));
}

const unfence = (s: string) => s.trim().replace(/^```[a-z]*\s*\n?/i, "").replace(/\n?```$/, "").trim();

/** JSON as models tend to write it: maybe fenced, maybe with a trailing comma. Undefined when it can't be read. */
function looseJson(s: string): unknown {
  const t = unfence(s);
  for (const attempt of [t, t.replace(/,(\s*[}\]])/g, "$1")]) {
    try {
      return JSON.parse(attempt);
    } catch {
      /* try the next one */
    }
  }
  return undefined;
}

const call = (name: string, args: unknown): ToolCall => ({
  id: `call_${randomUUID().replaceAll("-", "").slice(0, 24)}`,
  type: "function",
  function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args ?? {}) },
});

function fromObject(v: unknown, names: Set<string>): ToolCall | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const args = o.arguments ?? o.parameters;
  return typeof o.name === "string" && names.has(o.name) && args !== undefined ? call(o.name, args) : null;
}

/** The calls, if the whole reply is nothing but tool calls; otherwise null. */
export function parseToolCalls(text: string, names: Set<string>): ToolCall[] | null {
  const t = text.trim();
  if (!t || !names.size) return null;

  const tagged = /<tool_call>([\s\S]*?)<\/tool_call>|<function=([\w.-]+)>([\s\S]*?)<\/function>/g;
  const found = [...t.matchAll(tagged)];
  if (found.length) {
    if (t.replace(tagged, "").trim()) return null;
    const calls = found.map((m) => {
      if (m[1] != null) return fromObject(looseJson(m[1]), names);
      const args = looseJson(m[3]);
      return names.has(m[2]) && args !== undefined ? call(m[2], args) : null;
    });
    return calls.every((c) => c !== null) ? (calls as ToolCall[]) : null;
  }

  const value = looseJson(t.replace(/^\[TOOL_CALLS\]/, ""));
  if (value === undefined) return null;
  const list = Array.isArray(value) ? value : [value];
  const calls = list.map((v) => fromObject(v, names));
  return list.length && calls.every((c) => c !== null) ? (calls as ToolCall[]) : null;
}

/** Fixes a non-streamed reply in place. Returns true if anything was repaired. */
export function repairReply(json: unknown, names: Set<string>): boolean {
  if (!names.size) return false;
  const choice = (json as { choices?: { message?: { content?: unknown; tool_calls?: any[] }; finish_reason?: string }[] })?.choices?.[0];
  const message = choice?.message;
  if (!choice || !message) return false;
  if (message.tool_calls?.length) {
    let fixed = false;
    for (const c of message.tool_calls) {
      const args = c?.function?.arguments;
      if (args && typeof args === "object") (c.function.arguments = JSON.stringify(args)), (fixed = true);
      else if (typeof args === "string" && args.trim()) {
        try {
          JSON.parse(args);
        } catch {
          const value = looseJson(args);
          if (value !== undefined) (c.function.arguments = JSON.stringify(value)), (fixed = true);
        }
      }
    }
    return fixed;
  }
  const calls = typeof message.content === "string" ? parseToolCalls(message.content, names) : null;
  if (!calls) return false;
  message.content = null;
  message.tool_calls = calls;
  choice.finish_reason = "tool_calls";
  return true;
}

const STARTS = ["<tool_call>", "<function=", "[TOOL_CALLS]", "[{", "{", "```json", "```\n{"];
const GIVE_UP = 100_000; // characters held back before deciding it is just a long answer

/**
 * The streamed version. Replies that don't start like a tool call pass straight through; ones that do are held until the
 * end, then sent either as tool calls or exactly as they came.
 */
export function repairStream(names: Set<string>, onRepair: () => void): TransformStream<Uint8Array, Uint8Array> {
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  let rest = "";
  let mode: "undecided" | "hold" | "pass" = "undecided";
  let text = "";
  let held: string[] = [];

  type Out = TransformStreamDefaultController<Uint8Array>;
  const send = (ctl: Out, event: string) => ctl.enqueue(enc.encode(`${event}\n\n`));
  const release = (ctl: Out) => {
    for (const e of held) send(ctl, e);
    held = [];
    mode = "pass";
  };
  const parse = (event: string): any => {
    const data = event.split("\n").find((l) => l.startsWith("data:"));
    try {
      return data ? JSON.parse(data.slice(5)) : null;
    } catch {
      return null;
    }
  };

  const finish = (ctl: Out) => {
    if (mode === "pass") return;
    const calls = parseToolCalls(text, names);
    if (!calls) return release(ctl);
    onRepair();
    const chunks = held.map(parse).filter(Boolean);
    const base = { id: chunks[0]?.id, object: "chat.completion.chunk", created: chunks[0]?.created, model: chunks[0]?.model };
    const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason }] })}`;
    send(ctl, chunk({ role: "assistant", tool_calls: calls.map((c, index) => ({ index, ...c })) }, null));
    send(ctl, chunk({}, "tool_calls"));
    const usage = [...chunks].reverse().find((c) => c.usage)?.usage;
    if (usage) send(ctl, `data: ${JSON.stringify({ ...base, choices: [], usage })}`);
    if (held.some((e) => e.includes("[DONE]"))) send(ctl, "data: [DONE]");
    held = [];
    mode = "pass";
  };

  const take = (ctl: Out, event: string) => {
    if (mode === "pass") return send(ctl, event);
    const delta = parse(event)?.choices?.[0]?.delta;
    if (delta?.tool_calls) {
      release(ctl); // the model is making proper calls after all
      return send(ctl, event);
    }
    const piece = typeof delta?.content === "string" ? delta.content : "";
    // thinking, role and keep-alive events carry no reply text: the caller can have them at once
    if (!piece && !held.length) return send(ctl, event);
    held.push(event);
    text += piece;
    if (mode === "undecided") {
      const t = text.trimStart();
      if (STARTS.some((s) => t.startsWith(s))) mode = "hold";
      else if (t && !STARTS.some((s) => s.startsWith(t))) release(ctl);
    }
    if (text.length > GIVE_UP) release(ctl);
  };

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      rest += dec.decode(chunk, { stream: true });
      const events = rest.split(/\r?\n\r?\n/);
      rest = events.pop()!;
      for (const e of events) if (e) take(ctl, e);
    },
    flush(ctl) {
      if (rest.trim()) take(ctl, rest.trim());
      finish(ctl);
    },
  });
}
