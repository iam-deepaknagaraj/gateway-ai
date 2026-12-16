/**
 * Tab completion. Editors send the text before and after the cursor to /v1/completions (or /v1/fim/completions), but
 * most free providers only serve chat, so the request is put to a chat model and the answer is trimmed back to bare text.
 * That way it gets the same routing, fallback, limits and logging as everything else.
 */
type Body = Record<string, any>;

/** How common local-model templates mark up "before the cursor" and "after it" inside one prompt. */
const TEMPLATES: { re: RegExp; suffixFirst?: boolean }[] = [
  { re: /<(?:\|)?fim_prefix(?:\|)?>([\s\S]*?)<(?:\|)?fim_suffix(?:\|)?>([\s\S]*?)<(?:\|)?fim_middle(?:\|)?>/ },
  { re: /<PRE> ?([\s\S]*?) ?<SUF>([\s\S]*?) ?<MID>/ },
  { re: /<｜fim▁begin｜>([\s\S]*?)<｜fim▁hole｜>([\s\S]*?)<｜fim▁end｜>/ },
  { re: /\[SUFFIX\]([\s\S]*?)\[PREFIX\]([\s\S]*)/, suffixFirst: true },
];

export function splitPrompt(prompt: string, suffix = ""): { before: string; after: string } {
  for (const { re, suffixFirst } of TEMPLATES) {
    const m = re.exec(prompt);
    if (m) return suffixFirst ? { before: m[2], after: m[1] } : { before: m[1], after: m[2] };
  }
  return { before: prompt, after: suffix };
}

/** The one prompt of a request, or null when there is none (or several, which isn't offered). */
export function promptOf(body: Body): string | null {
  const p = Array.isArray(body.prompt) && body.prompt.length === 1 ? body.prompt[0] : body.prompt;
  return typeof p === "string" && p ? p : null;
}

const SYSTEM =
  "You complete code and text inside an editor. The user gives what comes before the cursor in <before> and what comes after it in <after>. Reply with only the text to insert at the cursor: no explanation, no markdown fences, and nothing already in <before> or <after>. Keep it short. Keep the indentation.";

export function completionToChat(body: Body): Body {
  const { before, after } = splitPrompt(promptOf(body) ?? "", typeof body.suffix === "string" ? body.suffix : "");
  return {
    model: body.model,
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: `<before>${before}</before>\n<after>${after}</after>` },
    ],
    // never tiny: a model that thinks first would spend it all before writing a word
    max_tokens: Math.max(256, Number(body.max_tokens) || 0),
    ...(typeof body.temperature === "number" ? { temperature: body.temperature } : { temperature: 0.2 }),
    // the answer is needed whole before it can be trimmed
    stream: false,
  };
}

const OPENER: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
const count = (s: string, ch: string) => s.split(ch).length - 1;

/** Models often write on into what already follows the cursor: cut that repeat off the end. */
function dropRepeat(text: string, after: string) {
  for (let n = Math.min(text.length, after.length); n > 0; n--) {
    const tail = after.slice(0, n);
    if (!text.endsWith(tail)) continue;
    // one or two characters are only a repeat when they close a bracket the insertion never opened
    const stray = OPENER[tail[0]] !== undefined && count(text, tail[0]) > count(text, OPENER[tail[0]]);
    return tail.trim().length >= 3 || stray ? text.slice(0, -n) : text;
  }
  return text;
}

/** The bare insertion: without fences, an echo of the line being typed, or anything from a stop sequence on. */
export function cleanCompletion(reply: string, body: Body): string {
  const { before, after } = splitPrompt(promptOf(body) ?? "", typeof body.suffix === "string" ? body.suffix : "");
  let text = reply.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, "");
  const fenced = /^\s*```[\w+.#-]*[ \t]*\n([\s\S]*?)(?:\n[ \t]*```\s*)?$/.exec(text);
  if (fenced) text = fenced[1].replace(/\n?```[\s\S]*$/, "");
  const line = before.slice(before.lastIndexOf("\n") + 1);
  if (line.trim() && text.startsWith(line)) text = text.slice(line.length);
  const stops: unknown[] = Array.isArray(body.stop) ? body.stop : [body.stop];
  for (const s of stops) {
    if (typeof s !== "string" || !s) continue;
    const at = text.indexOf(s);
    if (at >= 0) text = text.slice(0, at);
  }
  return dropRepeat(text, after);
}

/** `fim` answers also carry the chat-style fields that fill-in-the-middle clients read. */
export function chatToCompletion(j: Body, model: string, body: Body, fim = false) {
  const content = j.choices?.[0]?.message?.content;
  const text = cleanCompletion(typeof content === "string" ? content : "", body);
  return {
    id: `cmpl-${Date.now().toString(36)}`,
    object: "text_completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, text, logprobs: null, finish_reason: j.choices?.[0]?.finish_reason === "length" ? "length" : "stop", ...(fim ? { message: { role: "assistant", content: text } } : {}) }],
    ...(j.usage ? { usage: j.usage } : {}),
  };
}

/** Takes the whole chat answer and sends it on as a short event stream. */
export function completionStream(model: string, body: Body, fim = false): TransformStream<Uint8Array, Uint8Array> {
  const chunks: Uint8Array[] = [];
  return new TransformStream({
    transform(chunk) {
      chunks.push(chunk);
    },
    flush(ctl) {
      const done = chatToCompletion(JSON.parse(Buffer.concat(chunks).toString("utf8")), model, body);
      const [choice] = done.choices;
      const event = { ...done, choices: [{ ...choice, ...(fim ? { delta: { content: choice.text } } : {}) }] };
      ctl.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`));
    },
  });
}
