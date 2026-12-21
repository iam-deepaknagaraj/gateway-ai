import { egressFetch } from "../lib/egress.js";
import { authHeaders, fetchModelIds, fetchModelInfos, trimUrl, type Adapter } from "./types.js";

/* ───────── OpenAI → Anthropic request ───────── */

type Json = Record<string, any>;
type Block = Json;

const textOf = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.filter((p) => p?.type === "text").map((p) => p.text).join("") : "";

const mark = (x: Json) => (x?.cache_control ? { cache_control: x.cache_control } : {});

function asBlocks(content: unknown): Block[] {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];
  const out: Block[] = [];
  for (const p of content) {
    if (p?.type === "text" && p.text) out.push({ type: "text", text: p.text, ...mark(p) });
    else if (p?.type === "image_url") {
      const url: string = typeof p.image_url === "string" ? p.image_url : p.image_url?.url ?? "";
      const m = /^data:([^;]+);base64,(.*)$/s.exec(url);
      out.push({ type: "image", source: m ? { type: "base64", media_type: m[1], data: m[2] } : { type: "url", url }, ...mark(p) });
    }
  }
  return out;
}

export function toAnthropicRequest(body: Json, model: string): Json {
  const system: Block[] = [];
  const messages: { role: "user" | "assistant"; content: Block[] }[] = [];
  const push = (role: "user" | "assistant", blocks: Block[]) => {
    if (!blocks.length) return;
    const last = messages.at(-1);
    if (last && last.role === role) last.content.push(...blocks); // Anthropic requires alternating roles
    else messages.push({ role, content: blocks });
  };

  for (const m of (body.messages as Json[]) ?? []) {
    if (m.role === "system" || m.role === "developer") system.push(...asBlocks(m.content));
    else if (m.role === "user") push("user", asBlocks(m.content));
    else if (m.role === "assistant") {
      const blocks = asBlocks(m.content);
      for (const tc of m.tool_calls ?? []) {
        let input: unknown = {};
        try {
          input = JSON.parse(tc.function?.arguments || "{}");
        } catch {
          /* keep {} */
        }
        blocks.push({ type: "tool_use", id: tc.id, name: tc.function?.name, input, ...mark(tc) });
      }
      push("assistant", blocks);
    } else if (m.role === "tool") {
      push("user", [{ type: "tool_result", tool_use_id: m.tool_call_id, content: textOf(m.content), ...mark(m) }]);
    }
  }

  const out: Json = {
    model,
    max_tokens: body.max_tokens ?? body.max_completion_tokens ?? 4096, // required by Anthropic
    messages,
  };
  if (system.length) out.system = system.some((b) => b.cache_control) ? system : system.map((b) => b.text).join("\n\n");
  if (typeof body.temperature === "number") out.temperature = Math.min(body.temperature, 1); // Anthropic caps at 1
  if (typeof body.top_p === "number") out.top_p = body.top_p;
  if (body.stop) out.stop_sequences = Array.isArray(body.stop) ? body.stop : [body.stop];
  if (body.stream === true) out.stream = true;

  const tools = (body.tools as Json[] | undefined)?.filter((t) => t?.type === "function");
  if (tools?.length && body.tool_choice !== "none") {
    out.tools = tools.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters ?? { type: "object", properties: {} },
      ...mark(t),
    }));
    const tc = body.tool_choice;
    if (tc === "required") out.tool_choice = { type: "any" };
    else if (tc && typeof tc === "object") out.tool_choice = { type: "tool", name: (tc as Json).function?.name };
    else if (tc === "auto") out.tool_choice = { type: "auto" };
  }
  return out;
}

/* ───────── Anthropic → OpenAI response ───────── */

/** OpenAI counts cached input inside prompt_tokens; Anthropic reports it beside input_tokens. */
function usageOf(u: Json | undefined, output: number) {
  const cached = u?.cache_read_input_tokens ?? 0;
  const input = (u?.input_tokens ?? 0) + cached + (u?.cache_creation_input_tokens ?? 0);
  return { prompt_tokens: input, completion_tokens: output, total_tokens: input + output, ...(cached ? { prompt_tokens_details: { cached_tokens: cached } } : {}) };
}

const finishReason = (r?: string | null) =>
  r === "max_tokens" ? "length" : r === "tool_use" ? "tool_calls" : r === "refusal" ? "content_filter" : "stop";

export function fromAnthropicResponse(j: Json): Json {
  const blocks: Block[] = j.content ?? [];
  const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
  const calls = blocks
    .filter((b) => b.type === "tool_use")
    .map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
  return {
    id: `chatcmpl-${j.id}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: j.model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: text || (calls.length ? null : ""), ...(calls.length ? { tool_calls: calls } : {}) },
        finish_reason: finishReason(j.stop_reason),
      },
    ],
    usage: usageOf(j.usage, j.usage?.output_tokens ?? 0),
  };
}

/* ───────── Anthropic SSE → OpenAI SSE ───────── */

export function anthropicStreamToOpenAI(src: ReadableStream<Uint8Array>, model: string): ReadableStream<Uint8Array> {
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  let buf = "";
  let id = `chatcmpl-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);
  let started: Json | undefined; // input counts arrive with the first event
  let toolCount = 0;
  const toolOfBlock = new Map<number, number>();

  const chunk = (delta: Json, finish: string | null = null, usage?: Json) =>
    `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;

  const handle = (ev: Json, emit: (s: string) => void) => {
    switch (ev.type) {
      case "message_start":
        id = `chatcmpl-${ev.message?.id ?? Date.now()}`;
        started = ev.message?.usage;
        emit(chunk({ role: "assistant", content: "" }));
        break;
      case "content_block_start":
        if (ev.content_block?.type === "tool_use") {
          const idx = toolCount++;
          toolOfBlock.set(ev.index, idx);
          emit(chunk({ tool_calls: [{ index: idx, id: ev.content_block.id, type: "function", function: { name: ev.content_block.name, arguments: "" } }] }));
        }
        break;
      case "content_block_delta":
        if (ev.delta?.type === "text_delta") emit(chunk({ content: ev.delta.text }));
        else if (ev.delta?.type === "input_json_delta")
          emit(chunk({ tool_calls: [{ index: toolOfBlock.get(ev.index) ?? 0, function: { arguments: ev.delta.partial_json } }] }));
        break;
      case "message_delta": {
        const out = ev.usage?.output_tokens ?? 0;
        emit(chunk({}, finishReason(ev.delta?.stop_reason), usageOf(started, out)));
        break;
      }
      case "error":
        emit(`data: ${JSON.stringify({ error: { message: ev.error?.message ?? "upstream stream error", type: ev.error?.type ?? "upstream_error" } })}\n\n`);
        break;
    }
  };

  return src.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(bytes, ctl) {
        buf += dec.decode(bytes, { stream: true }).replace(/\r\n/g, "\n");
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const frame = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = frame.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
          if (!data) continue;
          try {
            handle(JSON.parse(data), (s) => ctl.enqueue(enc.encode(s)));
          } catch {
            /* ignore malformed frame */
          }
        }
      },
      flush(ctl) {
        ctl.enqueue(enc.encode("data: [DONE]\n\n"));
      },
    }),
  );
}

/* ───────── Adapter ───────── */

// Default is Anthropic's x-api-key header. "bearer" is for Anthropic-compatible proxies and gateways that expect an Authorization token instead.
const headers = (apiKey: string, auth?: string | null) => ({
  "content-type": "application/json",
  ...authHeaders(auth, apiKey, "x-api-key"),
  "anthropic-version": "2023-06-01",
});

export const anthropic: Adapter = {
  type: "anthropic",
  requiresKey: true,
  async chat({ baseUrl, apiKey, auth, model, body, signal }) {
    const req = toAnthropicRequest(body, model);
    const res = await egressFetch(`${trimUrl(baseUrl)}/messages`, { method: "POST", headers: headers(apiKey, auth), body: JSON.stringify(req), signal });
    if (!res.ok) {
      const text = await res.text();
      let message = text;
      try {
        message = JSON.parse(text).error?.message ?? text;
      } catch {
        /* keep raw text */
      }
      const h: Record<string, string> = { "content-type": "application/json" };
      const ra = res.headers.get("retry-after");
      if (ra) h["retry-after"] = ra;
      return new Response(JSON.stringify({ error: { message, type: "upstream_error" } }), { status: res.status, headers: h });
    }
    if (req.stream && res.body) {
      return new Response(anthropicStreamToOpenAI(res.body, model), { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    return new Response(JSON.stringify(fromAnthropicResponse(await res.json())), { status: 200, headers: { "content-type": "application/json" } });
  },
  listModels: (baseUrl, apiKey, auth) => fetchModelIds(baseUrl, headers(apiKey, auth)),
    listModelInfo: (baseUrl, apiKey, auth) => fetchModelInfos(baseUrl, headers(apiKey, auth)),
};
