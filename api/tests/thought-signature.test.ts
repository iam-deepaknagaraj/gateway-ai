import { describe, expect, it } from "vitest";
import { noNullContent, postUrl, signToolCalls } from "../src/providers/openai-compat.js";
import { chats } from "../src/gateway/chat-capable.js";

const call = (extra?: object) => ({ id: "a", type: "function", function: { name: "glob", arguments: "{}" }, ...extra });
const GEMINI = "https://generativelanguage.googleapis.com/v1beta/openai";

describe("Gemini tool history", () => {
  it("adds the stand-in signature only where one is missing, and only for Google", () => {
    const own = { extra_content: { google: { thought_signature: "real" } } };
    const messages = [{ role: "user", content: "x" }, { role: "assistant", content: null, tool_calls: [call(), call(own)] }];
    const out = (signToolCalls(GEMINI, messages) as { messages: any[] }).messages;
    expect(out[0]).toEqual(messages[0]);
    expect(out[1].tool_calls.map((t: any) => t.extra_content.google.thought_signature)).toEqual(["skip_thought_signature_validator", "real"]);
    expect(signToolCalls("https://api.groq.com/openai/v1", messages)).toEqual({});
    for (const other of ["https://generativelanguage.googleapis.com.example.com/v1", "https://example.com/generativelanguage.googleapis.com", "not an address"])
      expect(signToolCalls(other, messages), other).toEqual({});
  });

  it("gives Workers AI an empty string where a tool-calling turn had no content", () => {
    const messages = [{ role: "assistant", content: null, tool_calls: [call()] }, { role: "user", content: "x" }];
    expect((noNullContent({ messages }).messages as any[]).map((m) => m.content)).toEqual(["", "x"]);
  });
});

describe("models that don't chat", () => {
  it("sends Cohere reranking to Cohere's own API, and everything else to the given address", () => {
    expect(postUrl("https://api.cohere.ai/compatibility/v1", "/rerank")).toBe("https://api.cohere.com/v2/rerank");
    expect(postUrl("https://api.cohere.ai/compatibility/v1", "/embeddings")).toBe("https://api.cohere.ai/compatibility/v1/embeddings");
    expect(postUrl("https://api.jina.ai/v1", "/rerank")).toBe("https://api.jina.ai/v1/rerank");
  });

  it("are not judged by a chat test", () => {
    expect(["rerank-v3.5", "embed-v4.0", "whisper-large-v3", "@cf/black-forest-labs/flux-1-schnell", "gemini-2.5-flash-preview-tts"].filter(chats)).toEqual([]);
    expect(["command-a-03-2025", "gemini-3.5-flash", "gpt-oss-120b"].every(chats)).toBe(true);
  });
});
