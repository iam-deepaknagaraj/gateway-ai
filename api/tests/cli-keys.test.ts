import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";

process.env.PGLITE_DIR = "memory://";
process.env.AUTH_DISABLED = "0"; // the command has to sign in
process.env.MASTER_KEY = "91".repeat(32);

let server: ReturnType<typeof serve>;
let upstream: ReturnType<typeof serve>;
let origin = "";
const address = (s: ReturnType<typeof serve>) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
const listen = async (fetch: Parameters<typeof serve>[0]["fetch"]) => {
  const s = serve({ fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => s.once("listening", r));
  return s;
};

async function keys(action: string, preset: string | undefined, typed: string[], env: Record<string, string> = {}) {
  // @ts-expect-error plain script without types
  const { runKeys } = await import("../../bin/keys.mjs");
  const input = new PassThrough();
  const output = new PassThrough();
  let text = "";
  output.on("data", (d) => (text += d));
  input.end(typed.map((x) => `${x}\n`).join(""));
  await runKeys({ action, preset, origin, env, input, output });
  return text;
}

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) => c.json({ data: [{ id: "m" }] }));
  upstream = await listen(mock.fetch);
  await (await import("../src/db/migrate.js")).migrateDb();
  const { app } = await import("../src/app.js");
  server = await listen(app.fetch);
  origin = address(server);
  const made = await (await fetch(`${origin}/api/auth/setup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "cli", password: "cli-test-only" }) })).json();
  await fetch(`${origin}/api/providers`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${made.token}` }, body: JSON.stringify({ name: "Mock", baseUrl: `${address(upstream)}/v1` }) });
});
afterAll(() => (server.close(), upstream.close()));

describe("gateway-ai keys", () => {
  it("signs in, adds a key, tests it and lists it without ever printing it", async () => {
    const added = await keys("add", "mock", ["cli", "cli-test-only", "sk-secret-1234567890"]);
    expect(added).toContain("It works: 1 models.");
    const listed = await keys("list", undefined, ["cli", "cli-test-only"]);
    expect(listed).toContain("Mock");
    expect(added + listed).not.toContain("sk-secret-1234567890");
    expect(added + listed).not.toContain("cli-test-only");
  });

  it("refuses a wrong password and an unknown provider", async () => {
    await expect(keys("list", undefined, ["cli", "wrong-password"])).rejects.toThrow("Wrong username or password");
    await expect(keys("add", "nope", ["cli", "cli-test-only"])).rejects.toThrow('Unknown provider "nope"');
  });
});
