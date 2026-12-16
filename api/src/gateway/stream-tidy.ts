/**
 * Puts a provider's stream into the standard OpenAI shape. Some (Cloudflare among them) attach `usage` to every piece of
 * a reply. Clients such as Continue take any piece carrying usage to be only the token count, so the reply vanishes.
 * The counts are taken off the pieces and sent once, on their own, at the end.
 */
type Usage = Record<string, unknown> & { total_tokens?: number; prompt_tokens?: number; completion_tokens?: number };

const size = (u: Usage) => u.total_tokens ?? (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0);

export function tidyStream(): TransformStream<Uint8Array, Uint8Array> {
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  let rest = "";
  let usage: Usage | null = null; // the fullest count seen among the pieces
  let last: Record<string, unknown> = {};
  let sent = false; // a count has gone out on its own

  const total = () => {
    if (sent || !usage) return "";
    sent = true;
    const { id, object, created, model } = last;
    return `data: ${JSON.stringify({ id, object, created, model, choices: [], usage })}\n\n`;
  };

  const line = (l: string) => {
    if (!l.startsWith("data:")) return `${l}\n`;
    const data = l.slice(5).trim();
    if (data === "[DONE]") return `${total()}${l}\n`;
    let j: Record<string, any>;
    try {
      j = JSON.parse(data);
    } catch {
      return `${l}\n`;
    }
    if (!Array.isArray(j?.choices) || !j.choices.length) {
      if (j?.usage) sent = true; // already the standard form
      return `${l}\n`;
    }
    last = j;
    let changed = false;
    if (j.usage !== undefined) {
      if (j.usage && (!usage || size(j.usage) >= size(usage))) usage = j.usage;
      delete j.usage;
      changed = true;
    }
    for (const choice of j.choices) {
      // an empty delta written as a list
      if (Array.isArray(choice?.delta)) {
        choice.delta = {};
        changed = true;
      }
    }
    return changed ? `data: ${JSON.stringify(j)}\n` : `${l}\n`;
  };

  return new TransformStream({
    transform(chunk, ctl) {
      const lines = (rest + dec.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop()!;
      const out = lines.map((l) => line(l.replace(/\r$/, ""))).join("");
      if (out) ctl.enqueue(enc.encode(out));
    },
    flush(ctl) {
      const out = (rest ? line(rest.replace(/\r$/, "")) : "") + total();
      if (out) ctl.enqueue(enc.encode(out));
    },
  });
}
