import { describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

describe("images from IDEs", () => {
  it("drops media_type before the request leaves", async () => {
    let sent: any;
    const mock = new Hono().post("/chat/completions", async (c) => {
      sent = await c.req.json();
      return c.json({});
    });
    const server = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
    await new Promise((r) => server.once("listening", r));
    const { getAdapter } = await import("../src/providers/registry.js");
    await getAdapter("openai-compat").chat({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, apiKey: "k", model: "m", body: { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:x", media_type: "image/png" } }] }] } });
    server.close();
    expect(sent.messages[0].content[0].image_url).toEqual({ url: "data:x" });
  });
});
