import { describe, expect, it } from "vitest";
import { anthropicStreamToOpenAI, fromAnthropicResponse, toAnthropicRequest } from "../src/providers/anthropic.js";

describe("OpenAI → Anthropic request", () => {
  it("lifts system, defaults max_tokens, clamps temperature, maps stop", () => {
    const r = toAnthropicRequest(
      { messages: [{ role: "system", content: "be brief" }, { role: "developer", content: "no emoji" }, { role: "user", content: "hi" }], temperature: 1.7, stop: "END" },
      "claude-x",
    );
    expect(r).toMatchObject({ model: "claude-x", system: "be brief\n\nno emoji", max_tokens: 4096, temperature: 1, stop_sequences: ["END"] });
    expect(r.messages).toEqual([{ role: "user", content: [{ type: "text", text: "hi" }] }]);
  });

  it("honors max_tokens / max_completion_tokens", () => {
    expect(toAnthropicRequest({ messages: [], max_completion_tokens: 50 }, "m").max_tokens).toBe(50);
    expect(toAnthropicRequest({ messages: [], max_tokens: 7 }, "m").max_tokens).toBe(7);
  });

  it("merges consecutive same-role messages", () => {
    const r = toAnthropicRequest({ messages: [{ role: "user", content: "a" }, { role: "user", content: "b" }] }, "m");
    expect(r.messages).toHaveLength(1);
    expect(r.messages[0].content).toHaveLength(2);
  });

  it("maps images (data URL and http URL)", () => {
    const r = toAnthropicRequest(
      { messages: [{ role: "user", content: [{ type: "text", text: "see" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }, { type: "image_url", image_url: { url: "https://x/y.png" } }] }] },
      "m",
    );
    expect(r.messages[0].content.slice(1)).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
      { type: "image", source: { type: "url", url: "https://x/y.png" } },
    ]);
  });

  it("maps tools, tool_choice, tool calls and tool results", () => {
    const r = toAnthropicRequest(
      {
        tools: [{ type: "function", function: { name: "get_weather", description: "w", parameters: { type: "object", properties: { city: { type: "string" } } } } }],
        tool_choice: { type: "function", function: { name: "get_weather" } },
        messages: [
          { role: "user", content: "weather?" },
          { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"Pune"}' } }] },
          { role: "tool", tool_call_id: "call_1", content: "31C" },
        ],
      },
      "m",
    );
    expect(r.tools[0]).toMatchObject({ name: "get_weather", input_schema: { type: "object" } });
    expect(r.tool_choice).toEqual({ type: "tool", name: "get_weather" });
    expect(r.messages[1]).toEqual({ role: "assistant", content: [{ type: "tool_use", id: "call_1", name: "get_weather", input: { city: "Pune" } }] });
    expect(r.messages[2]).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "31C" }] });
  });

  it("tool_choice 'none' drops tools; 'required' becomes any", () => {
    const tools = [{ type: "function", function: { name: "f" } }];
    expect(toAnthropicRequest({ messages: [], tools, tool_choice: "none" }, "m").tools).toBeUndefined();
    expect(toAnthropicRequest({ messages: [], tools, tool_choice: "required" }, "m").tool_choice).toEqual({ type: "any" });
  });
});

describe("Anthropic → OpenAI response", () => {
  it("maps text, usage and finish reason", () => {
    const r = fromAnthropicResponse({ id: "msg_1", model: "claude-x", content: [{ type: "text", text: "hel" }, { type: "text", text: "lo" }], stop_reason: "max_tokens", usage: { input_tokens: 3, output_tokens: 4 } });
    expect(r.choices[0]).toMatchObject({ message: { role: "assistant", content: "hello" }, finish_reason: "length" });
    expect(r.usage).toEqual({ prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 });
    expect(r.id).toBe("chatcmpl-msg_1");
  });
  it("maps tool_use to tool_calls", () => {
    const r = fromAnthropicResponse({ id: "m", model: "x", content: [{ type: "tool_use", id: "tu_1", name: "f", input: { a: 1 } }], stop_reason: "tool_use", usage: {} });
    expect(r.choices[0].finish_reason).toBe("tool_calls");
    expect(r.choices[0].message.content).toBeNull();
    expect(r.choices[0].message.tool_calls).toEqual([{ id: "tu_1", type: "function", function: { name: "f", arguments: '{"a":1}' } }]);
  });
});

describe("Anthropic SSE → OpenAI SSE", () => {
  const sse = (events: [string, object][]) => events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
  const run = async (raw: string, split = raw.length) => {
    const enc = new TextEncoder();
    const src = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < raw.length; i += split) c.enqueue(enc.encode(raw.slice(i, i + split)));
        c.close();
      },
    });
    const text = await new Response(anthropicStreamToOpenAI(src, "claude-x")).text();
    return text.split("\n\n").filter(Boolean);
  };
  const parse = (frames: string[]) => frames.filter((f) => !f.includes("[DONE]")).map((f) => JSON.parse(f.slice(6)));

  const textStream = sse([
    ["message_start", { type: "message_start", message: { id: "msg_9", usage: { input_tokens: 11 } } }],
    ["ping", { type: "ping" }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 6 } }],
    ["message_stop", { type: "message_stop" }],
  ]);

  it("emits role, content deltas, final usage chunk and [DONE]", async () => {
    const frames = await run(textStream);
    expect(frames.at(-1)).toBe("data: [DONE]");
    const c = parse(frames);
    expect(c[0].choices[0].delta).toEqual({ role: "assistant", content: "" });
    expect(c.map((x) => x.choices[0].delta.content).filter(Boolean).join("")).toBe("Hello");
    const last = c.at(-1);
    expect(last.choices[0].finish_reason).toBe("stop");
    expect(last.usage).toEqual({ prompt_tokens: 11, completion_tokens: 6, total_tokens: 17 });
    expect(c[0].id).toBe("chatcmpl-msg_9");
  });

  it("survives arbitrary chunk boundaries", async () => {
    const whole = parse(await run(textStream));
    expect(parse(await run(textStream, 7))).toEqual(whole);
  });

  it("streams tool calls with incremental arguments", async () => {
    const raw = sse([
      ["message_start", { type: "message_start", message: { id: "m", usage: { input_tokens: 1 } } }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu_1", name: "f", input: {} } }],
      ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"a":' } }],
      ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "1}" } }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 2 } }],
    ]);
    const c = parse(await run(raw));
    const calls = c.flatMap((x) => x.choices[0].delta.tool_calls ?? []);
    expect(calls[0]).toMatchObject({ index: 0, id: "tu_1", function: { name: "f" } });
    expect(calls.slice(1).map((x) => x.function.arguments).join("")).toBe('{"a":1}');
    expect(c.at(-1).choices[0].finish_reason).toBe("tool_calls");
  });
});
