// Translators between the OpenAI chat format (what every provider adapter speaks) and two other client formats:
// Anthropic's Messages API (/v1/messages) and OpenAI's Responses API (/v1/responses).
type J = Record<string, any>;

const rid = (p: string) => `${p}_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
const text = (v: unknown): string => (typeof v === "string" ? v : Array.isArray(v) ? v.map((b) => (typeof b === "string" ? b : (b?.text ?? ""))).join("") : "");

/* ----------------------------- Anthropic Messages ----------------------------- */

const imageUrl = (src: J) => (src?.type === "base64" ? `data:${src.media_type};base64,${src.data}` : String(src?.url ?? ""));

const mark = (x: J) => (x?.cache_control ? { cache_control: x.cache_control } : {});

export function anthropicToOpenAI(b: J): J {
  const messages: J[] = [];
  const sys = text(b.system);
  const marked = Array.isArray(b.system) && b.system.some((x: J) => x?.cache_control);
  if (sys) messages.push({ role: "system", content: marked ? b.system.filter((x: J) => x?.text).map((x: J) => ({ type: "text", text: x.text, ...mark(x) })) : sys });
  for (const m of Array.isArray(b.messages) ? b.messages : []) {
    if (typeof m.content === "string") {
      messages.push({ role: m.role, content: m.content });
      continue;
    }
    const parts: J[] = [];
    const calls: J[] = [];
    const results: J[] = [];
    const seen: J[] = []; // pictures a tool returned (a screenshot, an image file it read)
    for (const blk of Array.isArray(m.content) ? m.content : []) {
      if (blk.type === "text") parts.push({ type: "text", text: blk.text ?? "", ...mark(blk) });
      else if (blk.type === "image") parts.push({ type: "image_url", image_url: { url: imageUrl(blk.source) }, ...mark(blk) });
      else if (blk.type === "tool_use") calls.push({ id: blk.id, type: "function", function: { name: blk.name, arguments: JSON.stringify(blk.input ?? {}) }, ...mark(blk) });
      else if (blk.type === "tool_result") {
        const pictures = (Array.isArray(blk.content) ? blk.content : []).filter((x: J) => x?.type === "image");
        seen.push(...pictures.map((x: J) => ({ type: "image_url", image_url: { url: imageUrl(x.source) } })));
        results.push({ role: "tool", tool_call_id: blk.tool_use_id, content: text(blk.content) || (blk.is_error ? "error" : pictures.length ? "(the image follows)" : "") , ...mark(blk) });
      }
    }
    // A "tool" message can only hold text in this format, so the pictures go in a user message right after the results.
    if (seen.length) parts.unshift({ type: "text", text: "Image returned by the tool:" }, ...seen);
    results.forEach((r) => messages.push(r)); // tool results come first so they follow the assistant's tool call
    const marks = parts.some((p) => p.cache_control); // the parts stay apart only to carry them
    if (calls.length) messages.push({ role: "assistant", content: marks ? parts : parts.map((p) => p.text ?? "").join("") || null, tool_calls: calls });
    else if (parts.length) messages.push({ role: m.role, content: !marks && parts.every((p) => p.type === "text") ? parts.map((p) => p.text).join("") : parts });
  }
  const out: J = { model: b.model, messages, stream: b.stream === true };
  if (b.max_tokens != null) out.max_tokens = b.max_tokens;
  if (b.temperature != null) out.temperature = b.temperature;
  if (b.top_p != null) out.top_p = b.top_p;
  if (Array.isArray(b.stop_sequences) && b.stop_sequences.length) out.stop = b.stop_sequences;
  if (out.stream) out.stream_options = { include_usage: true };
  if (Array.isArray(b.tools) && b.tools.length) {
    out.tools = b.tools.map((t: J) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema ?? { type: "object", properties: {} } }, ...mark(t) }));
    const tc = b.tool_choice;
    if (tc?.type === "any") out.tool_choice = "required";
    else if (tc?.type === "tool") out.tool_choice = { type: "function", function: { name: tc.name } };
    else if (tc?.type === "none") out.tool_choice = "none";
  }
  return out;
}

const STOP: Record<string, string> = { stop: "end_turn", length: "max_tokens", tool_calls: "tool_use", function_call: "tool_use", content_filter: "end_turn" };

export function openAIToAnthropic(j: J, model: string): J {
  const msg = j.choices?.[0]?.message ?? {};
  const content: J[] = [];
  if (msg.content) content.push({ type: "text", text: text(msg.content) });
  for (const tc of msg.tool_calls ?? []) {
    let input: unknown = {};
    try {
      input = JSON.parse(tc.function?.arguments || "{}");
    } catch {
      /* keep empty input */
    }
    content.push({ type: "tool_use", id: tc.id ?? rid("toolu"), name: tc.function?.name, input });
  }
  if (!content.length) content.push({ type: "text", text: "" });
  return {
    id: rid("msg"),
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: STOP[j.choices?.[0]?.finish_reason] ?? "end_turn",
    stop_sequence: null,
    usage: anthropicUsage(j.usage?.prompt_tokens ?? 0, j.usage?.completion_tokens ?? 0, j.usage?.prompt_tokens_details?.cached_tokens),
  };
}

/** Anthropic counts what was read from the cache apart from the rest of the input. */
const anthropicUsage = (input: number, output: number, cached?: number) => ({ input_tokens: Math.max(0, input - (cached ?? 0)), output_tokens: output, ...(cached ? { cache_read_input_tokens: cached } : {}) });

export const anthropicErrorType = (status: number) =>
  status === 400 ? "invalid_request_error" : status === 401 ? "authentication_error" : status === 403 ? "permission_error" : status === 404 ? "not_found_error" : status === 429 ? "rate_limit_error" : status === 529 ? "overloaded_error" : "api_error";

export function openAIErrorMessage(body: string): string {
  try {
    const j = JSON.parse(body);
    return String(j?.error?.message ?? j?.message ?? j?.error ?? body).slice(0, 500);
  } catch {
    return body.slice(0, 500) || "Request failed";
  }
}

/* ------------------------------ stream plumbing ------------------------------ */

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Read an OpenAI SSE stream; call onChunk for each JSON chunk and onEnd once. Emits whatever the callbacks return. */
function sseTransform(onChunk: (j: J, emit: (s: string) => void) => void, onEnd: (emit: (s: string) => void) => void): TransformStream<Uint8Array, Uint8Array> {
  let buf = "";
  const handle = (line: string, emit: (s: string) => void) => {
    line = line.trim();
    if (!line.startsWith("data:")) return;
    const d = line.slice(5).trim();
    if (!d || d === "[DONE]") return;
    try {
      onChunk(JSON.parse(d), emit);
    } catch {
      /* ignore a malformed chunk */
    }
  };
  return new TransformStream({
    transform(chunk, ctl) {
      buf += dec.decode(chunk, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        handle(line, (s) => ctl.enqueue(enc.encode(s)));
      }
    },
    flush(ctl) {
      const emit = (s: string) => ctl.enqueue(enc.encode(s));
      if (buf) handle(buf, emit);
      onEnd(emit);
    },
  });
}
const ev = (name: string, data: J) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

/** OpenAI chat stream -> Anthropic Messages stream (text and tool calls). */
export function openAIStreamToAnthropic(model: string): TransformStream<Uint8Array, Uint8Array> {
  const id = rid("msg");
  let started = false;
  let idx = -1; // current content block index
  let open: "text" | "tool" | null = null;
  const tools = new Map<number, number>(); // openai tool index -> anthropic block index
  let finish: string | null = null;
  let tin = 0;
  let tout = 0;
  let tcached = 0;
  const start = (emit: (s: string) => void) => {
    if (started) return;
    started = true;
    emit(ev("message_start", { type: "message_start", message: { id, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } }));
  };
  const close = (emit: (s: string) => void) => {
    if (open) emit(ev("content_block_stop", { type: "content_block_stop", index: idx }));
    open = null;
  };
  return sseTransform(
    (j, emit) => {
      if (j.usage) {
        tin = j.usage.prompt_tokens ?? tin;
        tout = j.usage.completion_tokens ?? tout;
        tcached = j.usage.prompt_tokens_details?.cached_tokens ?? tcached;
      }
      const ch = j.choices?.[0];
      if (!ch) return;
      const d = ch.delta ?? {};
      if (typeof d.content === "string" && d.content) {
        start(emit);
        if (open !== "text") {
          close(emit);
          idx++;
          open = "text";
          emit(ev("content_block_start", { type: "content_block_start", index: idx, content_block: { type: "text", text: "" } }));
        }
        emit(ev("content_block_delta", { type: "content_block_delta", index: idx, delta: { type: "text_delta", text: d.content } }));
      }
      for (const tc of d.tool_calls ?? []) {
        start(emit);
        const k = tc.index ?? 0;
        if (!tools.has(k)) {
          close(emit);
          idx++;
          tools.set(k, idx);
          open = "tool";
          emit(ev("content_block_start", { type: "content_block_start", index: idx, content_block: { type: "tool_use", id: tc.id ?? rid("toolu"), name: tc.function?.name ?? "", input: {} } }));
        }
        const args = tc.function?.arguments;
        if (args) emit(ev("content_block_delta", { type: "content_block_delta", index: tools.get(k)!, delta: { type: "input_json_delta", partial_json: args } }));
      }
      if (ch.finish_reason) finish = ch.finish_reason;
    },
    (emit) => {
      start(emit);
      close(emit);
      emit(ev("message_delta", { type: "message_delta", delta: { stop_reason: STOP[finish ?? "stop"] ?? "end_turn", stop_sequence: null }, usage: anthropicUsage(tin, tout, tcached) }));
      emit(ev("message_stop", { type: "message_stop" }));
    },
  );
}

/* ------------------------------ Responses API ------------------------------ */

export function responsesToOpenAI(b: J): J {
  const messages: J[] = [];
  if (typeof b.instructions === "string" && b.instructions) messages.push({ role: "system", content: b.instructions });
  const input = b.input;
  if (typeof input === "string") messages.push({ role: "user", content: input });
  else if (Array.isArray(input)) {
    let pendingCalls: J[] = [];
    const flush = () => {
      if (pendingCalls.length) messages.push({ role: "assistant", content: null, tool_calls: pendingCalls });
      pendingCalls = [];
    };
    for (const it of input) {
      if (it.type === "function_call") {
        pendingCalls.push({ id: it.call_id ?? it.id, type: "function", function: { name: it.name, arguments: it.arguments ?? "{}" } });
        continue;
      }
      flush();
      if (it.type === "function_call_output") {
        messages.push({ role: "tool", tool_call_id: it.call_id, content: typeof it.output === "string" ? it.output : JSON.stringify(it.output ?? "") });
        continue;
      }
      const role = it.role === "developer" ? "system" : (it.role ?? "user");
      if (typeof it.content === "string") messages.push({ role, content: it.content });
      else {
        const parts: J[] = [];
        for (const p of Array.isArray(it.content) ? it.content : []) {
          if (p.type === "input_text" || p.type === "output_text" || p.type === "text") parts.push({ type: "text", text: p.text ?? "" });
          else if (p.type === "input_image") parts.push({ type: "image_url", image_url: { url: typeof p.image_url === "string" ? p.image_url : (p.image_url?.url ?? "") } });
        }
        messages.push({ role, content: parts.every((p) => p.type === "text") ? parts.map((p) => p.text).join("") : parts });
      }
    }
    flush();
  }
  const out: J = { model: b.model, messages, stream: b.stream === true };
  if (b.max_output_tokens != null) out.max_tokens = b.max_output_tokens;
  if (b.temperature != null) out.temperature = b.temperature;
  if (b.top_p != null) out.top_p = b.top_p;
  if (out.stream) out.stream_options = { include_usage: true };
  if (Array.isArray(b.tools)) {
    const fns = b.tools.filter((t: J) => t.type === "function"); // built-in tools (web search, file search) have no equivalent here
    if (fns.length) {
      out.tools = fns.map((t: J) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters ?? { type: "object", properties: {} } } }));
      const tc = b.tool_choice;
      if (tc === "required" || tc === "none" || tc === "auto") out.tool_choice = tc;
      else if (tc?.type === "function") out.tool_choice = { type: "function", function: { name: tc.name } };
    }
  }
  return out;
}

const usageOf = (j: J) => ({ input_tokens: j.usage?.prompt_tokens ?? 0, output_tokens: j.usage?.completion_tokens ?? 0, total_tokens: (j.usage?.prompt_tokens ?? 0) + (j.usage?.completion_tokens ?? 0) });

export function openAIToResponses(j: J, model: string): J {
  const msg = j.choices?.[0]?.message ?? {};
  const output: J[] = [];
  const t = text(msg.content);
  if (t) output.push({ id: rid("msg"), type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: t, annotations: [] }] });
  for (const tc of msg.tool_calls ?? []) output.push({ id: rid("fc"), type: "function_call", status: "completed", call_id: tc.id ?? rid("call"), name: tc.function?.name, arguments: tc.function?.arguments ?? "{}" });
  if (!output.length) output.push({ id: rid("msg"), type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "", annotations: [] }] });
  const cut = j.choices?.[0]?.finish_reason === "length";
  return { id: rid("resp"), object: "response", created_at: Math.floor(Date.now() / 1000), status: cut ? "incomplete" : "completed", ...(cut ? { incomplete_details: { reason: "max_output_tokens" } } : {}), model, output, usage: usageOf(j) };
}

/** OpenAI chat stream -> Responses API event stream. */
export function openAIStreamToResponses(model: string): TransformStream<Uint8Array, Uint8Array> {
  const respId = rid("resp");
  const created = Math.floor(Date.now() / 1000);
  let seq = 0;
  let started = false;
  let textId = "";
  let full = "";
  let outIdx = -1;
  const calls = new Map<number, { id: string; call_id: string; name: string; args: string; out: number }>();
  let finish: string | null = null;
  let tin = 0;
  let tout = 0;
  const e = (emit: (s: string) => void, type: string, data: J) => emit(ev(type, { type, sequence_number: seq++, ...data }));
  const base = (status: string, output: J[] = []) => ({ id: respId, object: "response", created_at: created, status, model, output });
  const begin = (emit: (s: string) => void) => {
    if (started) return;
    started = true;
    e(emit, "response.created", { response: base("in_progress") });
    e(emit, "response.in_progress", { response: base("in_progress") });
  };
  return sseTransform(
    (j, emit) => {
      if (j.usage) {
        tin = j.usage.prompt_tokens ?? tin;
        tout = j.usage.completion_tokens ?? tout;
      }
      const ch = j.choices?.[0];
      if (!ch) return;
      const d = ch.delta ?? {};
      if (typeof d.content === "string" && d.content) {
        begin(emit);
        if (!textId) {
          textId = rid("msg");
          outIdx++;
          e(emit, "response.output_item.added", { output_index: outIdx, item: { id: textId, type: "message", role: "assistant", status: "in_progress", content: [] } });
          e(emit, "response.content_part.added", { item_id: textId, output_index: outIdx, content_index: 0, part: { type: "output_text", text: "", annotations: [] } });
        }
        full += d.content;
        e(emit, "response.output_text.delta", { item_id: textId, output_index: outIdx, content_index: 0, delta: d.content });
      }
      for (const tc of d.tool_calls ?? []) {
        begin(emit);
        const k = tc.index ?? 0;
        if (!calls.has(k)) calls.set(k, { id: rid("fc"), call_id: tc.id ?? rid("call"), name: tc.function?.name ?? "", args: "", out: -1 });
        const c = calls.get(k)!;
        if (tc.function?.name && !c.name) c.name = tc.function.name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
      }
      if (ch.finish_reason) finish = ch.finish_reason;
    },
    (emit) => {
      begin(emit);
      const output: J[] = [];
      if (textId) {
        const part = { type: "output_text", text: full, annotations: [] };
        const item = { id: textId, type: "message", role: "assistant", status: "completed", content: [part] };
        e(emit, "response.output_text.done", { item_id: textId, output_index: 0, content_index: 0, text: full });
        e(emit, "response.content_part.done", { item_id: textId, output_index: 0, content_index: 0, part });
        e(emit, "response.output_item.done", { output_index: 0, item });
        output.push(item);
      }
      for (const c of calls.values()) {
        c.out = ++outIdx;
        const added = { id: c.id, type: "function_call", status: "in_progress", call_id: c.call_id, name: c.name, arguments: "" };
        e(emit, "response.output_item.added", { output_index: c.out, item: added });
        e(emit, "response.function_call_arguments.delta", { item_id: c.id, output_index: c.out, delta: c.args });
        e(emit, "response.function_call_arguments.done", { item_id: c.id, output_index: c.out, arguments: c.args });
        const item = { ...added, status: "completed", arguments: c.args };
        e(emit, "response.output_item.done", { output_index: c.out, item });
        output.push(item);
      }
      const cut = finish === "length";
      e(emit, cut ? "response.incomplete" : "response.completed", { response: { ...base(cut ? "incomplete" : "completed", output), usage: { input_tokens: tin, output_tokens: tout, total_tokens: tin + tout } } });
    },
  );
}
