import { describe, expect, it } from "vitest";
import { conversationId, pickRoute, tokenParts } from "../src/gateway/auto-pick.js";

const routes = ["best", "coding", "reasoning", "chat", "fast"];
const ask = (content: string, extra: Record<string, unknown> = {}) => pickRoute({ messages: [{ role: "user", content }], ...extra }, routes)?.route;

describe("the auto model", () => {
  it("picks a route from what is asked", () => {
    expect(ask("add a login page", { tools: [{ type: "function", function: { name: "edit" } }] })).toBe("coding");
    expect(ask("Write a short title for this chat")).toBe("fast");
    expect(ask("why does this deadlock?")).toBe("reasoning");
    expect(ask("fix this function")).toBe("coding");
    expect(ask("hello there")).toBe("fast");
    expect(ask("tell me about gardens. ".repeat(200))).toBe("chat");
  });

  it("copes with routes that don't exist", () => {
    expect(pickRoute({ messages: [{ role: "user", content: "hi" }] }, ["mine"])?.route).toBe("mine");
    expect(pickRoute({ messages: [] }, [])).toBeNull();
  });

  it("splits the input into its parts and recognises a conversation by its opening", () => {
    const body = { tools: [{ name: "x".repeat(400) }], messages: [{ role: "system", content: "s".repeat(40) }, { role: "user", content: "first" }, { role: "assistant", content: "a".repeat(80) }, { role: "tool", content: "t".repeat(120) }, { role: "user", content: "n".repeat(20) }] };
    expect(tokenParts(body)).toEqual({ system: 10, tools: 100, history: 22, toolResults: 30, latest: 5 });
    expect(conversationId(1, body)).toBe(conversationId(1, { messages: [{ role: "user", content: "first" }] }));
    expect(conversationId(2, body)).not.toBe(conversationId(1, body));
  });
});
