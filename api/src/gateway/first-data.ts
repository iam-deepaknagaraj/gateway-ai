/**
 * Holds a streamed reply back until the model has actually said something. Until a byte has gone to the caller the model
 * can still be left for the next one, so two bad cases are caught here: a stream that opens and then stays silent, and
 * one that finishes without an answer (the provider still calls that a success, and editors report it as interrupted).
 */

export const EMPTY_ANSWER = "The model returned an empty answer";

const filled = (v: unknown) => (Array.isArray(v) || typeof v === "string" ? v.length > 0 : !!v);

/** Does a choice's `delta` or `message` carry anything the caller can use? */
export const saysSomething = (part: any) => ["content", "reasoning", "reasoning_content", "tool_calls", "function_call", "refusal", "audio"].some((k) => filled(part?.[k]));

/** A whole (not streamed) reply with nothing in it. Cut off by the token limit is not counted: the caller asked for that. */
export function emptyReply(json: any) {
  if (!Array.isArray(json?.choices)) return false; // not this shape, so not ours to judge
  return !json.choices.some((c: any) => c?.finish_reason === "length" || filled(c?.text) || saysSomething(c?.message));
}

export async function untilFirstData(res: Response, giveUp: AbortSignal): Promise<Response> {
  if (!res.body) return res;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const held: Uint8Array[] = [];
  let rest = ""; // the unfinished line
  let answered = false;
  let chunks = 0; // data lines that were completion chunks or errors
  let started = false; // any data line at all
  let problem = "";

  const look = (line: string) => {
    if (!line.startsWith("data:")) return;
    started = true;
    const data = line.slice(5).trim();
    if (data === "[DONE]") return;
    let j: any;
    try {
      j = JSON.parse(data);
    } catch {
      answered = true; // a format we don't know is passed on as it is
      return;
    }
    if (j?.error) {
      chunks++;
      problem = String(j.error.message ?? j.error).slice(0, 200);
    } else if (Array.isArray(j?.choices)) {
      chunks++;
      if (j.choices.some((c: any) => c?.finish_reason === "length" || filled(c?.text) || saysSomething(c?.delta) || saysSomething(c?.message))) answered = true;
    } else if (j?.type) answered = true;
  };

  let stop!: (reason: unknown) => void;
  const gaveUp = new Promise<never>((_, reject) => (stop = reject));
  gaveUp.catch(() => {});
  const onAbort = () => stop(giveUp.reason);
  if (giveUp.aborted) onAbort();
  else giveUp.addEventListener("abort", onAbort, { once: true });

  let ended = false;
  let pending: ReturnType<typeof reader.read> | null = null;
  try {
    while (!answered) {
      pending = reader.read();
      const { done, value } = await Promise.race([pending, gaveUp]);
      pending = null;
      if (done) {
        ended = true;
        look(rest + dec.decode());
        break;
      }
      held.push(value);
      const lines = (rest + dec.decode(value, { stream: true })).split("\n");
      rest = lines.pop()!;
      lines.forEach(look);
    }
  } catch (e) {
    // out of time: silent from the start is a failure, but one that is busy without words yet is left to carry on
    if (!started) {
      void reader.cancel(e).catch(() => {});
      throw e;
    }
  } finally {
    giveUp.removeEventListener("abort", onAbort);
  }

  if (ended && !answered && chunks) {
    return Response.json({ error: { message: problem ? `${EMPTY_ANSWER}: ${problem}` : EMPTY_ANSWER, type: "server_error" } }, { status: 502 });
  }

  const body = new ReadableStream<Uint8Array>({
    start(ctl) {
      for (const chunk of held) ctl.enqueue(chunk);
      if (ended) ctl.close();
    },
    async pull(ctl) {
      const { done, value } = await (pending ?? reader.read());
      pending = null;
      if (done) ctl.close();
      else ctl.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return new Response(body, { status: res.status, headers: res.headers });
}
