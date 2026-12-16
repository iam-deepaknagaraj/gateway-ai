import { describe, expect, it } from "vitest";
import { answeredBy, needsNote, withNote } from "../src/gateway/handoff.js";
import { parseToolCalls, repairReply, repairStream } from "../src/gateway/tool-repair.js";

const names = new Set(["read_file"]);
const args = (calls: ReturnType<typeof parseToolCalls>) => calls?.map((c) => [c.function.name, JSON.parse(c.function.arguments)]);

describe("tool calls written as text", () => {
  it("are read in the common shapes", () => {
    const want = [["read_file", { path: "a" }]];
    expect(args(parseToolCalls('<tool_call>\n{"name":"read_file","arguments":{"path":"a"}}\n</tool_call>', names))).toEqual(want);
    expect(args(parseToolCalls('<function=read_file>{"path":"a",}</function>', names))).toEqual(want);
    expect(args(parseToolCalls('```json\n{"name":"read_file","parameters":{"path":"a"}}\n```', names))).toEqual(want);
    expect(args(parseToolCalls('[TOOL_CALLS][{"name":"read_file","arguments":{"path":"a"}}]', names))).toEqual(want);
  });

  it("leaves ordinary answers alone", () => {
    expect(parseToolCalls('{"name":"delete_all","arguments":{}}', names)).toBeNull();
    expect(parseToolCalls('{"name":"read_file"}', names)).toBeNull();
    expect(parseToolCalls('Use it like this: <tool_call>{"name":"read_file","arguments":{}}</tool_call>', names)).toBeNull();
    expect(parseToolCalls("plain text", names)).toBeNull();
  });

  it("repairs a whole reply and bad arguments", () => {
    const reply = { choices: [{ message: { content: '{"name":"read_file","arguments":{"path":"a"}}' } as any, finish_reason: "stop" }] };
    expect(repairReply(reply, names)).toBe(true);
    expect(reply.choices[0].finish_reason).toBe("tool_calls");
    expect(reply.choices[0].message.tool_calls).toHaveLength(1);
    const bad = { choices: [{ message: { tool_calls: [{ function: { name: "read_file", arguments: '{"path":"a",}' } }] } }] };
    expect(repairReply(bad, names)).toBe(true);
    expect(bad.choices[0].message.tool_calls[0].function.arguments).toBe('{"path":"a"}');
  });

  const stream = async (...pieces: string[]) => {
    let repaired = false;
    const events = [...pieces.map((content) => `data: ${JSON.stringify({ id: "x", choices: [{ delta: { content } }] })}\n\n`), `data: ${JSON.stringify({ id: "x", choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2 } })}\n\n`, "data: [DONE]\n\n"];
    const source = new Response(events.join("")).body!;
    const out = await new Response(source.pipeThrough(repairStream(names, () => (repaired = true)))).text();
    return { out, repaired, sent: events.join("") };
  };

  it("works on streams, and passes everything else through unchanged", async () => {
    const fixed = await stream("<tool", '_call>{"name":"read_file",', '"arguments":{"path":"a"}}</tool_call>');
    expect(fixed.repaired).toBe(true);
    expect(fixed.out).toContain('"finish_reason":"tool_calls"');
    expect(fixed.out).toContain('"prompt_tokens":3');
    expect(fixed.out).not.toContain("<tool");
    expect(fixed.out.trimEnd().endsWith("data: [DONE]")).toBe(true);
    for (const pieces of [["Hello ", "there"], ['{"a":', "1}"], ["<p>", "html</p>"]]) {
      const same = await stream(...pieces);
      expect([same.repaired, same.out]).toEqual([false, same.sent]);
    }
  });
});

describe("hand-over note", () => {
  const body = { messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "go" }, { role: "assistant", content: "ok" }, { role: "user", content: "more" }] };

  it("is added only when another model takes over, and then stays", () => {
    expect(needsNote("c1", "a", body)).toBe(false);
    answeredBy("c1", "a", false);
    expect(needsNote("c1", "a", body)).toBe(false);
    expect(needsNote("c1", "b", body)).toBe(true);
    expect(needsNote("c1", "b", { messages: [{ role: "user", content: "go" }] })).toBe(false);
    answeredBy("c1", "b", true);
    expect(needsNote("c1", "b", body)).toBe(true);
    const messages = withNote(body).messages as { content: string }[];
    expect(messages).toHaveLength(4);
    expect(messages[0].content).toMatch(/^Be brief\.\n\nNote from the gateway/);
  });
});
