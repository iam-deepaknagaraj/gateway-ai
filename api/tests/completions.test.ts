import { describe, expect, it } from "vitest";
import { chatToCompletion, cleanCompletion, completionStream, completionToChat, promptOf, splitPrompt } from "../src/gateway/completions.js";

describe("tab completion", () => {
  it("reads the text around the cursor from the request or from a template", () => {
    expect(splitPrompt("a = ", "\nprint(a)")).toEqual({ before: "a = ", after: "\nprint(a)" });
    expect(splitPrompt("<fim_prefix>a = <fim_suffix>;<fim_middle>")).toEqual({ before: "a = ", after: ";" });
    expect(splitPrompt("<|fim_prefix|>x<|fim_suffix|>y<|fim_middle|>")).toEqual({ before: "x", after: "y" });
    expect(splitPrompt("[SUFFIX]y[PREFIX]x")).toEqual({ before: "x", after: "y" });
  });

  it("asks a chat model, without streaming and with room to answer", () => {
    const chat = completionToChat({ model: "fast", prompt: "def add(a, b):", max_tokens: 20, stream: true });
    expect(chat).toMatchObject({ model: "fast", stream: false, max_tokens: 256 });
    expect(chat.messages[1].content).toContain("<before>def add(a, b):</before>");
  });

  it("trims the answer to the bare insertion", () => {
    expect(cleanCompletion("```python\n    return a + b\n```", { prompt: "def add(a, b):\n" })).toBe("    return a + b");
    expect(cleanCompletion("total = a + b", { prompt: "x = 1\ntotal = " })).toBe("a + b");
    expect(cleanCompletion("one\n\ntwo", { prompt: "p", stop: ["\n\n"] })).toBe("one");
  });

  it("does not repeat what already follows the cursor", () => {
    expect(cleanCompletion('"Mar", "Apr"]', { prompt: 'm = ["Jan", ', suffix: "]" })).toBe('"Mar", "Apr"');
    expect(cleanCompletion("max(a, b)", { prompt: "x = f(", suffix: ")" })).toBe("max(a, b)");
    expect(cleanCompletion("a + b\nprint(a)", { prompt: "y = ", suffix: "\nprint(a)" })).toBe("a + b");
  });

  it("answers in completion form, streamed or not", async () => {
    const reply = { choices: [{ message: { content: "42" }, finish_reason: "stop" }] };
    expect(chatToCompletion(reply, "fast", { prompt: "x = " }).choices[0]).toMatchObject({ text: "42", finish_reason: "stop" });
    const stream = new Response(JSON.stringify(reply)).body!.pipeThrough(completionStream("fast", { prompt: "x = " }, true));
    const sent = await new Response(stream).text();
    expect(sent).toContain('"delta":{"content":"42"}');
    expect(sent.endsWith("data: [DONE]\n\n")).toBe(true);
  });

  it("wants one prompt", () => {
    expect([promptOf({ prompt: ["a"] }), promptOf({ prompt: ["a", "b"] }), promptOf({})]).toEqual(["a", null, null]);
  });
});
