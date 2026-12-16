import { describe, expect, it } from "vitest";
import { tidyStream } from "../src/gateway/stream-tidy.js";

const run = async (text: string, at = 7) => {
  // cut into small pieces, as a network would
  const source = new ReadableStream<Uint8Array>({
    start(ctl) {
      for (let i = 0; i < text.length; i += at) ctl.enqueue(new TextEncoder().encode(text.slice(i, i + at)));
      ctl.close();
    },
  });
  const out = await new Response(source.pipeThrough(tidyStream())).text();
  return out.split("\n").filter((l) => l.startsWith("data:")).map((l) => (l.includes("[DONE]") ? "DONE" : JSON.parse(l.slice(5))));
};
const piece = (delta: unknown, usage?: object) => `data: ${JSON.stringify({ id: "a", choices: [{ index: 0, delta }], ...(usage ? { usage } : {}) })}\n\n`;

describe("tidying a provider's stream", () => {
  it("moves token counts off the pieces of a reply into one at the end", async () => {
    const events = await run(piece({ content: "Hel" }, { total_tokens: 1 }) + piece({ content: "lo" }, { total_tokens: 61, prompt_tokens: 36, completion_tokens: 25 }) + piece({}, { total_tokens: 0 }) + "data: [DONE]\n\n");
    expect(events.slice(0, 3).map((e) => [e.choices[0].delta.content, e.usage])).toEqual([["Hel", undefined], ["lo", undefined], [undefined, undefined]]);
    expect(events[3]).toMatchObject({ choices: [], usage: { prompt_tokens: 36, completion_tokens: 25 } });
    expect(events[4]).toBe("DONE");
  });

  it("leaves a standard stream as it was", async () => {
    const standard = piece({ content: "hi" }) + 'data: {"choices":[],"usage":{"total_tokens":8}}\n\ndata: [DONE]\n\n';
    expect(await new Response(new Response(standard).body!.pipeThrough(tidyStream())).text()).toBe(standard);
  });

  it("turns an empty delta written as a list into an object", async () => {
    expect((await run(piece([]) + "data: [DONE]\n\n"))[0].choices[0].delta).toEqual({});
  });
});
