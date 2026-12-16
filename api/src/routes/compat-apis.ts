/**
 * The Gemini and Ollama APIs, for tools that only speak those. Each request is turned into an OpenAI chat request and sent
 * through /v1 itself, so keys, limits, routing, fallback, the cache and logging are exactly the same.
 */
import { Hono, type Context } from "hono";
import { v1 } from "./v1.js";

type J = Record<string, any>;

const call = (c: Context, path: string, key: string | undefined, body?: J) =>
  v1.request(path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: c.req.raw.signal }, c.env);

const bearer = (c: Context) => c.req.header("authorization")?.replace(/^Bearer\s+/i, "");

const failureOf = async (res: Response) => {
  const text = await res.text();
  try {
    return String(JSON.parse(text)?.error?.message ?? text);
  } catch {
    return text;
  }
};

const args = (text: unknown): J => {
  try {
    const v = JSON.parse(String(text || "{}"));
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};

/** Calls onData for every `data:` object of an OpenAI stream. */
async function eachChunk(body: ReadableStream<Uint8Array>, onData: (j: J) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { value, done } = await reader.read();
    rest += done ? "\n" : decoder.decode(value, { stream: true });
    const lines = rest.split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data && data !== "[DONE]") {
        try {
          onData(JSON.parse(data));
        } catch {
          /* a half line is not expected; skip anything unreadable */
        }
      }
    }
    if (done) return;
  }
}

/** A new stream written from an OpenAI one: `write` turns chunks into text, `end` adds the closing lines. */
function rewrite(res: Response, contentType: string, write: (j: J) => string, end: () => string) {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(out) {
      const send = (s: string) => s && out.enqueue(encoder.encode(s));
      try {
        await eachChunk(res.body!, (j) => send(write(j)));
        send(end());
        out.close();
      } catch (e) {
        out.error(e);
      }
    },
  });
  return new Response(body, { headers: { "content-type": contentType, "cache-control": "no-cache" } });
}

/** Tool calls arrive in pieces; this puts them back together. */
function toolCollector() {
  const calls: { name: string; args: string }[] = [];
  return {
    add(deltas: J[] | undefined) {
      for (const d of deltas ?? []) {
        const at = (calls[d.index ?? 0] ??= { name: "", args: "" });
        if (d.function?.name) at.name = d.function.name;
        at.args += d.function?.arguments ?? "";
      }
    },
    list: () => calls.filter((x) => x?.name),
  };
}

/* ───────── Gemini ───────── */

/** Gemini writes schema types in capitals. */
function schema(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(schema);
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "type" && typeof x === "string" ? x.toLowerCase() : schema(x)]));
}

export function geminiToOpenAI(b: J, model: string, stream: boolean): J {
  const messages: J[] = [];
  const system = (b.systemInstruction ?? b.system_instruction)?.parts?.map((p: J) => p.text ?? "").join("\n");
  if (system) messages.push({ role: "system", content: system });
  const waiting = new Map<string, string[]>(); // tool name -> ids still unanswered
  let calls = 0;
  for (const turn of b.contents ?? []) {
    const content: J[] = [];
    const toolCalls: J[] = [];
    for (const p of turn.parts ?? []) {
      const image = p.inlineData ?? p.inline_data;
      if (typeof p.text === "string") content.push({ type: "text", text: p.text });
      else if (image) content.push({ type: "image_url", image_url: { url: `data:${image.mimeType ?? image.mime_type};base64,${image.data}` } });
      else if (p.functionCall) {
        const id = `call_${++calls}`;
        waiting.set(p.functionCall.name, [...(waiting.get(p.functionCall.name) ?? []), id]);
        toolCalls.push({ id, type: "function", function: { name: p.functionCall.name, arguments: JSON.stringify(p.functionCall.args ?? {}) } });
      } else if (p.functionResponse) {
        const id = waiting.get(p.functionResponse.name)?.shift() ?? `call_${++calls}`;
        messages.push({ role: "tool", tool_call_id: id, content: JSON.stringify(p.functionResponse.response ?? {}) });
      }
    }
    const text = content.every((x) => x.type === "text") ? content.map((x) => x.text).join("") : content;
    if (turn.role === "model") {
      if (content.length || toolCalls.length) messages.push({ role: "assistant", content: content.length ? text : null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) });
    } else if (content.length) messages.push({ role: "user", content: text });
  }
  const g = b.generationConfig ?? b.generation_config ?? {};
  const tools = (b.tools ?? []).flatMap((t: J) => t.functionDeclarations ?? t.function_declarations ?? []).map((f: J) => ({ type: "function", function: { name: f.name, description: f.description, parameters: schema(f.parameters ?? f.parametersJsonSchema ?? { type: "object", properties: {} }) } }));
  const mode = (b.toolConfig ?? b.tool_config)?.functionCallingConfig?.mode;
  return {
    model,
    messages,
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    ...(g.temperature != null ? { temperature: g.temperature } : {}),
    ...(g.topP != null ? { top_p: g.topP } : {}),
    ...(g.maxOutputTokens != null ? { max_tokens: g.maxOutputTokens } : {}),
    ...(g.stopSequences?.length ? { stop: g.stopSequences } : {}),
    ...(g.responseMimeType === "application/json" ? { response_format: { type: "json_object" } } : {}),
    ...(tools.length ? { tools, ...(mode === "ANY" ? { tool_choice: "required" } : mode === "NONE" ? { tool_choice: "none" } : {}) } : {}),
  };
}

const geminiUsage = (u: J | undefined) => (u ? { usageMetadata: { promptTokenCount: u.prompt_tokens ?? 0, candidatesTokenCount: u.completion_tokens ?? 0, totalTokenCount: u.total_tokens ?? (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0) } } : {});
const geminiAnswer = (parts: J[], model: string, finish: string | null, usage?: J) => ({
  candidates: [{ content: { role: "model", parts }, ...(finish ? { finishReason: finish === "length" ? "MAX_TOKENS" : "STOP" } : {}), index: 0 }],
  modelVersion: model,
  ...geminiUsage(usage),
});
const geminiError = (c: Context, code: number, message: string) => c.json({ error: { code, message, status: code === 401 ? "UNAUTHENTICATED" : code === 429 ? "RESOURCE_EXHAUSTED" : code === 404 ? "NOT_FOUND" : code >= 500 ? "INTERNAL" : "INVALID_ARGUMENT" } }, code as 400);

export const gemini = new Hono();
const geminiKey = (c: Context) => c.req.header("x-goog-api-key") ?? c.req.query("key") ?? bearer(c);

const geminiModel = (id: string) => ({ name: `models/${id}`, displayName: id, supportedGenerationMethods: ["generateContent", "streamGenerateContent", "countTokens"] });

gemini.get("/models", async (c) => {
  const res = await call(c, "/models", geminiKey(c));
  if (!res.ok) return geminiError(c, res.status, await failureOf(res));
  return c.json({ models: ((await res.json()) as J).data.map((m: J) => geminiModel(m.id)) });
});

gemini.get("/models/*", (c) => c.json(geminiModel(decodeURIComponent(c.req.path.split("/models/")[1] ?? ""))));

gemini.post("/models/*", async (c) => {
  // the model may hold slashes and colons (Provider/model:free), so the method is what follows the last colon
  const rest = decodeURIComponent(c.req.path.split("/models/")[1] ?? "");
  const colon = rest.lastIndexOf(":");
  const [model, method] = [rest.slice(0, colon), rest.slice(colon + 1)];
  const body = (await c.req.json().catch(() => null)) as J | null;
  if (!body || colon < 1) return geminiError(c, 400, "Send a JSON body to models/<model>:generateContent");
  if (method === "countTokens") return c.json({ totalTokens: Math.ceil(JSON.stringify((body.generateContentRequest ?? body).contents ?? []).length / 4) });
  if (method !== "generateContent" && method !== "streamGenerateContent") return geminiError(c, 404, `Unknown method ${method}`);
  const sse = method === "streamGenerateContent" && c.req.query("alt") === "sse";
  const res = await call(c, "/chat/completions", geminiKey(c), geminiToOpenAI(body, model, sse));
  if (!res.ok) return geminiError(c, res.status, await failureOf(res));

  if (sse) {
    const tools = toolCollector();
    let finish = "stop";
    let usage: J | undefined;
    const line = (x: J) => `data: ${JSON.stringify(x)}\n\n`;
    return rewrite(
      res,
      "text/event-stream",
      (j) => {
        const choice = j.choices?.[0];
        tools.add(choice?.delta?.tool_calls);
        if (choice?.finish_reason) finish = choice.finish_reason;
        usage = j.usage ?? usage;
        return choice?.delta?.content ? line(geminiAnswer([{ text: choice.delta.content }], model, null)) : "";
      },
      () => line(geminiAnswer(tools.list().map((t) => ({ functionCall: { name: t.name, args: args(t.args) } })), model, finish, usage)),
    );
  }
  const j = (await res.json()) as J;
  const message = j.choices?.[0]?.message ?? {};
  const parts = [...(message.content ? [{ text: message.content }] : []), ...(message.tool_calls ?? []).map((t: J) => ({ functionCall: { name: t.function.name, args: args(t.function.arguments) } }))];
  const answer = geminiAnswer(parts, model, j.choices?.[0]?.finish_reason ?? "stop", j.usage);
  // without alt=sse a stream is a JSON list of answers
  return c.json(method === "streamGenerateContent" ? [answer] : answer);
});

/* ───────── Ollama ───────── */

export function ollamaToOpenAI(b: J, messages: J[]): J {
  const o = b.options ?? {};
  const stream = b.stream !== false; // Ollama streams unless told not to
  return {
    model: String(b.model ?? "").replace(/:latest$/, ""),
    messages,
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    ...(o.temperature != null ? { temperature: o.temperature } : {}),
    ...(o.top_p != null ? { top_p: o.top_p } : {}),
    ...(o.num_predict > 0 ? { max_tokens: o.num_predict } : {}),
    ...(o.stop?.length ? { stop: o.stop } : {}),
    ...(b.format === "json" ? { response_format: { type: "json_object" } } : {}),
    ...(b.tools?.length ? { tools: b.tools } : {}),
  };
}

const withImages = (text: string, images?: string[]) => (images?.length ? [{ type: "text", text }, ...images.map((d) => ({ type: "image_url", image_url: { url: `data:image/png;base64,${d}` } }))] : text);

function ollamaMessages(list: J[]): J[] {
  const waiting: string[] = [];
  let calls = 0;
  return list.map((m) => {
    if (m.role === "assistant" && m.tool_calls?.length)
      return {
        role: "assistant",
        content: m.content || null,
        tool_calls: m.tool_calls.map((t: J) => {
          const id = `call_${++calls}`;
          waiting.push(id);
          return { id, type: "function", function: { name: t.function.name, arguments: JSON.stringify(t.function.arguments ?? {}) } };
        }),
      };
    if (m.role === "tool") return { role: "tool", tool_call_id: waiting.shift() ?? `call_${++calls}`, content: m.content ?? "" };
    return { role: m.role, content: withImages(m.content ?? "", m.images) };
  });
}

export const ollama = new Hono();
// Most Ollama clients cannot send a key, so it may also be part of the address: /ollama/ar-.../api/chat
const ollamaKey = (c: Context) => bearer(c) || c.req.path.match(/\/(ar-[A-Za-z0-9_-]+)\//)?.[1];
const ollamaError = (c: Context, status: number, message: string) => c.json({ error: message }, status as 400);

async function answer(c: Context, b: J | null, messages: J[] | null, shape: (content: string, toolCalls?: J[]) => J) {
  if (!b?.model || !messages) return ollamaError(c, 400, "model and messages (or prompt) are required");
  const req = ollamaToOpenAI(b, messages);
  const res = await call(c, "/chat/completions", ollamaKey(c), req);
  if (!res.ok) return ollamaError(c, res.status, await failureOf(res));
  const head = () => ({ model: b.model, created_at: new Date().toISOString() });
  const last = (content: string, finish: string, usage: J | undefined, toolCalls: { name: string; args: string }[]) => ({
    ...head(),
    ...shape(content, toolCalls.length ? toolCalls.map((t) => ({ function: { name: t.name, arguments: args(t.args) } })) : undefined),
    done: true,
    done_reason: finish === "length" ? "length" : "stop",
    prompt_eval_count: usage?.prompt_tokens ?? 0,
    eval_count: usage?.completion_tokens ?? 0,
  });
  const tools = toolCollector();
  if (req.stream) {
    let finish = "stop";
    let usage: J | undefined;
    return rewrite(
      res,
      "application/x-ndjson",
      (j) => {
        const choice = j.choices?.[0];
        tools.add(choice?.delta?.tool_calls);
        if (choice?.finish_reason) finish = choice.finish_reason;
        usage = j.usage ?? usage;
        return choice?.delta?.content ? `${JSON.stringify({ ...head(), ...shape(choice.delta.content), done: false })}\n` : "";
      },
      () => `${JSON.stringify(last("", finish, usage, tools.list()))}\n`,
    );
  }
  const j = (await res.json()) as J;
  const message = j.choices?.[0]?.message ?? {};
  tools.add((message.tool_calls ?? []).map((t: J, index: number) => ({ ...t, index })));
  return c.json(last(message.content ?? "", j.choices?.[0]?.finish_reason ?? "stop", j.usage, tools.list()));
}

async function embed(c: Context, model: string, input: unknown) {
  const res = await call(c, "/embeddings", ollamaKey(c), { model: model.replace(/:latest$/, ""), input });
  if (!res.ok) return { error: await failureOf(res), status: res.status };
  return { vectors: ((await res.json()) as J).data.map((d: J) => d.embedding) as number[][] };
}

const routes = new Hono();
routes.get("/", (c) => c.text("Ollama is running"));
routes.get("/api/version", (c) => c.json({ version: "0.6.0" }));
routes.get("/api/tags", async (c) => {
  const res = await call(c, "/models", ollamaKey(c));
  if (!res.ok) return ollamaError(c, res.status, await failureOf(res));
  return c.json({ models: ((await res.json()) as J).data.map((m: J) => ({ name: m.id, model: m.id, modified_at: "2026-01-01T00:00:00Z", size: 0, digest: "", details: { family: "ai-routes" } })) });
});
routes.post("/api/show", (c) => c.json({ modelfile: "", parameters: "", template: "", details: { family: "ai-routes" }, model_info: {}, capabilities: ["completion", "tools"] }));
routes.post("/api/chat", async (c) => {
  const b = (await c.req.json().catch(() => null)) as J | null;
  return answer(c, b, Array.isArray(b?.messages) ? ollamaMessages(b.messages) : null, (content, tool_calls) => ({ message: { role: "assistant", content, ...(tool_calls ? { tool_calls } : {}) } }));
});
routes.post("/api/generate", async (c) => {
  const b = (await c.req.json().catch(() => null)) as J | null;
  const messages = typeof b?.prompt === "string" ? [...(b.system ? [{ role: "system", content: b.system }] : []), { role: "user", content: withImages(b.prompt, b.images) }] : null;
  return answer(c, b, messages, (response) => ({ response }));
});
routes.post("/api/embed", async (c) => {
  const b = (await c.req.json().catch(() => null)) as J | null;
  const out = await embed(c, String(b?.model ?? ""), b?.input);
  return "vectors" in out ? c.json({ model: b?.model, embeddings: out.vectors }) : ollamaError(c, out.status, out.error);
});
routes.post("/api/embeddings", async (c) => {
  const b = (await c.req.json().catch(() => null)) as J | null;
  const out = await embed(c, String(b?.model ?? ""), b?.prompt);
  return "vectors" in out ? c.json({ embedding: out.vectors?.[0] ?? [] }) : ollamaError(c, out.status, out.error);
});

ollama.route("/:key{ar-[A-Za-z0-9_-]+}", routes);
ollama.route("/", routes);
