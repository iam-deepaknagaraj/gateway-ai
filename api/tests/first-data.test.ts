import { describe, expect, it } from "vitest";
import { untilFirstData } from "../src/gateway/first-data.js";
import { emptyReply } from "../src/gateway/first-data.js";
import { dropEmptyTurns } from "../src/gateway/empty-turns.js";

const enc = new TextEncoder();
/** A reply that sends these pieces, then either ends or hangs. */
const reply = (pieces: string[], end = true) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(ctl) {
        for (const p of pieces) ctl.enqueue(enc.encode(p));
        if (end) ctl.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );

describe("waiting for a stream to say something", () => {
  it("passes the whole reply on unchanged", async () => {
    const res = await untilFirstData(reply([": keep-alive\n\n", "data: one\n\n", "data: [DONE]\n\n"]), new AbortController().signal);
    expect(await res.text()).toBe(": keep-alive\n\ndata: one\n\ndata: [DONE]\n\n");
    expect(res.headers.get("content-type")).toBe("text/event-stream");
  });

  it("gives up on a stream that only sends keep-alives", async () => {
    const slow = new AbortController();
    setTimeout(() => slow.abort(new Error("No reply within 1 seconds")), 20);
    await expect(untilFirstData(reply([": processing\n\n"], false), slow.signal)).rejects.toThrow("No reply");
  });

  it("lets an empty stream through", async () => {
    const res = await untilFirstData(reply([]), new AbortController().signal);
    expect(await res.text()).toBe("");
  });
});

describe("empty answers", () => {
  const sse = (...chunks: object[]) => new Response([...chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`), "data: [DONE]\n\n"].join(""));
  const delta = (d: object, finish: string | null = null) => ({ choices: [{ index: 0, delta: d, finish_reason: finish }] });
  const never = new AbortController().signal;

  it("turns a stream with no answer into an error", async () => {
    const out = await untilFirstData(sse(delta({ role: "assistant", content: "" }), delta({}, "stop")), never);
    expect(out.status).toBe(502);
  });

  it("passes on words, tool calls and a reply cut off by the token limit, unchanged", async () => {
    for (const d of [delta({ content: "hi" }), delta({ tool_calls: [{ index: 0 }] }), delta({}, "length")]) {
      const out = await untilFirstData(sse(d), never);
      expect(out.status).toBe(200);
      expect(await out.text()).toContain("[DONE]");
    }
  });

  it("judges whole replies the same way", () => {
    expect(emptyReply({ choices: [] })).toBe(true);
    expect(emptyReply({ choices: [{ message: { content: "" }, finish_reason: "stop" }] })).toBe(true);
    expect(emptyReply({ choices: [{ message: { content: null, tool_calls: [{}] } }] })).toBe(false);
    expect(emptyReply({ choices: [{ message: { content: "" }, finish_reason: "length" }] })).toBe(false);
  });

  it("drops an empty assistant turn left in the history", () => {
    const messages = [{ role: "user", content: "a" }, { role: "assistant", content: "" }, { role: "assistant", content: null, tool_calls: [{}] }];
    expect((dropEmptyTurns({ messages }).messages as unknown[]).length).toBe(2);
  });
});
