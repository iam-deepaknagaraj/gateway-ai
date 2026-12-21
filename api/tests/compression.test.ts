import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "99".repeat(32);

import { compress, effectiveMode, fidelityOk } from "../src/gateway/compression/pipeline.js";
import { filterToolText, tidyWhitespace, trimToolText } from "../src/gateway/compression/engines.js";
import { sanitizeCompression, type CompressionSettings } from "../src/gateway/compression/settings.js";
import { compressionStats, resetCompressionStats } from "../src/gateway/compression/stats.js";

const base = (mode: CompressionSettings["mode"], extra: Partial<CompressionSettings> = {}): CompressionSettings => ({ ...sanitizeCompression({}), mode, ...extra });
const tool = (content: string) => ({ role: "tool", tool_call_id: "x", content });
/** a conversation with `n` tool results, the first `len` characters long */
const convo = (n: number, make: (i: number) => string) => ({
  messages: [{ role: "system", content: "  sys  \n\n\n\nprompt " }, ...Array.from({ length: n }, (_, i) => tool(make(i))), { role: "user", content: "last   question\n\n\n\nplease" }],
});

describe("pure engines", () => {
  it("whitespace: trailing spaces, CRLF and blank runs go; code fences are left alone", () => {
    expect(tidyWhitespace("a  \r\nb\n\n\n\nc")).toBe("a\nb\n\nc");
    expect(tidyWhitespace("```\nx  \n\n\n\ny\n```")).toBe("```\nx  \n\n\n\ny\n```");
  });
  it("tool filter: colour codes, progress redraws and repeated lines", () => {
    expect(filterToolText("\u001b[31mred\u001b[0m")).toBe("red");
    expect(filterToolText("10%\r50%\r100%")).toBe("100%");
    expect(filterToolText("same\nsame\nsame\nsame\nend")).toBe("same\n[the line above repeated 3 more times]\nend");
    expect(filterToolText("a\na\nb")).toBe("a\na\nb"); // two copies are not worth a note
  });
  it("trim: start and end stay, error lines from the middle are kept", () => {
    const text = `${"x".repeat(700)}\nboom: Error: disk full\n${"y".repeat(3000)}${"z".repeat(400)}`;
    const out = trimToolText(text);
    expect(out.length).toBeLessThan(text.length);
    expect(out).toContain("Error: disk full");
    expect(out.startsWith("xxx")).toBe(true);
    expect(out.endsWith("z".repeat(300))).toBe(true);
    expect(trimToolText("short")).toBe("short");
  });
});

describe("modes and the request header", () => {
  it("a header can lower the mode or turn it off, never raise it; on means the stored mode", () => {
    expect(effectiveMode("standard", "lossless")).toBe("lossless");
    expect(effectiveMode("standard", "off")).toBe("off");
    expect(effectiveMode("standard", "aggressive")).toBe("standard");
    expect(effectiveMode("standard", "on")).toBe("standard");
    expect(effectiveMode("off", "aggressive")).toBe("off");
    expect(effectiveMode("standard", "nonsense")).toBe("standard");
    expect(effectiveMode("lossless", undefined)).toBe("lossless");
  });
  it("off changes nothing", () => {
    const b = convo(6, () => "a  \n\n\n\nb");
    const r = compress(b, base("off"));
    expect(r.body).toBe(b);
    expect(r.header).toBeNull();
  });
});

describe("the pipeline", () => {
  it("lossless tidies tool results, reports the saving, and leaves the last user turn and system prompt as they were", () => {
    resetCompressionStats();
    const b = convo(2, () => `line  \n\n\n\n${JSON.stringify({ a: 1, b: [1, 2, 3] }, null, 2)}`);
    const r = compress(b, base("lossless"));
    expect(r.savedTokens).toBeGreaterThan(0);
    expect(r.header).toMatch(/^lossless; saved~=\d+$/);
    const m = r.body.messages as any[];
    expect(m[0]).toEqual((b.messages as any[])[0]);
    expect(m.at(-1)).toEqual((b.messages as any[]).at(-1));
    expect(m[1].content).not.toMatch(/ \n/);
    expect(compressionStats().requests).toBe(1);
    expect(compressionStats().engines.whitespace.runs).toBe(1);
  });
  it("JSON is minified", () => {
    const r = compress({ messages: [tool(JSON.stringify({ k: "v", list: [1, 2] }, null, 4)), { role: "user", content: "q" }] }, base("lossless"));
    expect((r.body.messages as any[])[0].content).toBe('{"k":"v","list":[1,2]}');
  });
  it("standard filters older output only; the newest four results are untouched", () => {
    const noisy = `\u001b[32mok\u001b[0m\n${"row\n".repeat(30)}`;
    const b = convo(7, () => noisy);
    const r = compress(b, base("standard"));
    const out = (r.body.messages as any[]).filter((m) => m.role === "tool").map((m) => m.content);
    expect(out.slice(0, 3).every((t) => !t.includes("\u001b") && t.includes("repeated"))).toBe(true);
    expect(out.slice(3)).toEqual([noisy, noisy, noisy, noisy]);
  });
  it("aggressive trims long older results but keeps their error lines", () => {
    const long = (i: number) => `${"a".repeat(800)}\nERROR job ${i} failed\n${"b".repeat(3000)}${"c".repeat(500)}`;
    const r = compress(convo(6, long), base("aggressive"));
    const out = (r.body.messages as any[]).filter((m) => m.role === "tool").map((m) => m.content as string);
    expect(out[0]!.length).toBeLessThan(long(0).length / 2);
    expect(out[0]).toContain("ERROR job 0 failed");
    expect(out.at(-1)).toBe(long(5)); // recent
  });
  it("engines can be switched off one by one", () => {
    const b = convo(2, () => "x  \n\n\n\ny");
    const off = compress(b, base("lossless", { engines: { ...base("lossless").engines, whitespace: false } }));
    expect(off.savedTokens).toBe(0);
  });
  it("a target size stops the lossy engines once met", () => {
    const long = (i: number) => `${"a".repeat(800)}\n${"b".repeat(3000)}${"c".repeat(500)} ${i}`;
    const r = compress(convo(6, long), base("aggressive", { targetTokens: 1_000_000 }));
    expect(r.engines.find((e) => e.engine === "trim")).toBeUndefined();
  });
  it("auto trigger lifts a lower mode to aggressive for a big request", () => {
    const long = (i: number) => `${"a".repeat(800)}\n${"b".repeat(3000)}${"c".repeat(500)} ${i}`;
    const r = compress(convo(6, long), base("lossless", { autoTriggerTokens: 500 }));
    expect(r.engines.some((e) => e.engine === "trim" && e.savedTokens > 0)).toBe(true);
    // but a header that lowers the mode still wins
    expect(compress(convo(6, long), base("lossless", { autoTriggerTokens: 500 }), "off").savedTokens).toBe(0);
  });
  it("fidelity: a lossless result that loses a number is refused, and a lossy one that loses an error line", () => {
    const before = { messages: [tool("total 1.50 and 007"), { role: "user", content: "q" }] };
    expect(fidelityOk(before, { messages: [tool("total 1.5 and 007"), { role: "user", content: "q" }] }, true)).toBe(false);
    expect(fidelityOk(before, before, true)).toBe(true);
    const err = { messages: [tool("fine\nError: nope\nfine")] };
    expect(fidelityOk(err, { messages: [tool("fine\nfine")] }, false)).toBe(false);
    expect(fidelityOk(err, { messages: [tool("Error: nope")] }, false)).toBe(true);
  });
  it("an engine that would not make the request smaller changes nothing", () => {
    const b = { messages: [tool('{"a":1}'), { role: "user", content: "q" }] };
    const r = compress(b, base("lossless"));
    expect(r.savedTokens).toBe(0);
    expect(r.body).toBe(b);
  });
  it("settings: nonsense falls back, the target must be a sensible whole number", () => {
    expect(sanitizeCompression({ mode: "loud" }).mode).toBe("off");
    expect(sanitizeCompression({ targetTokens: 5 }).targetTokens).toBeNull();
    expect(sanitizeCompression({ targetTokens: 4000 }).targetTokens).toBe(4000);
    expect(sanitizeCompression({ engines: { trim: false, whitespace: "no" } }).engines).toMatchObject({ trim: false, whitespace: true });
  });
});

describe("through the gateway", () => {
  let app: typeof import("../src/app.js").app;
  let upstream: ReturnType<typeof serve>;
  let key = "";
  let sent: any = null;
  const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const ask = (headers: Record<string, string> = {}) =>
    app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}`, ...headers }, body: JSON.stringify({ model: "smart", ...convo(2, () => "a  \n\n\n\nb") }) });

  beforeAll(async () => {
    const mock = new Hono();
    mock.post("/p/v1/chat/completions", async (c) => {
      sent = await c.req.json();
      return c.json({ choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    });
    upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
    await new Promise((r) => upstream.once("listening", r));
    const port = (upstream.address() as AddressInfo).port;
    await (await import("../src/db/migrate.js")).migrateDb();
    ({ app } = await import("../src/app.js"));
    app = (await import("./support/routes-shim.js")).withRoutes(app);
    const p = await (await app.request("/api/providers", j({ name: "P", baseUrl: `http://127.0.0.1:${port}/p/v1` }))).json();
    await app.request("/api/accounts", j({ providerId: p.id, label: "P", apiKey: "k", planKind: "free" }));
    await app.request("/api/routes", j({ alias: "smart", strategy: "priority", targets: [{ providerId: p.id, upstreamModel: "m" }] }));
    key = (await (await app.request("/api/keys", j({ name: "k" }))).json()).key;
  });
  beforeEach(() => void (sent = null));
  afterAll(() => upstream.close());

  it("is off by default: the request goes out as sent, with no header", async () => {
    const r = await ask();
    expect(r.headers.get("x-gateway-compress")).toBeNull();
    expect(sent.messages[1].content).toBe("a  \n\n\n\nb");
  });
  it("settings are read and saved, and a bad value is ignored", async () => {
    const g = await (await app.request("/api/settings/compression")).json();
    expect(g.mode).toBe("off");
    expect(g.modes).toEqual(["off", "lossless", "standard", "aggressive"]);
    const put = await (await app.request("/api/settings/compression", j({ mode: "lossless", targetTokens: 3 }, "PUT"))).json();
    expect(put.mode).toBe("lossless");
    expect(put.targetTokens).toBeNull();
    expect((await app.request("/api/settings/compression", j([1], "PUT"))).status).toBe(400);
  });
  it("when on, the provider gets the smaller request and the answer says how much was saved; a header can turn it off", async () => {
    const on = await ask();
    expect(on.headers.get("x-gateway-compress")).toMatch(/^lossless; saved~=\d+$/);
    expect(sent.messages[1].content).toBe("a\n\nb");
    expect(sent.messages.at(-1).content).toBe("last   question\n\n\n\nplease"); // the last user turn is never touched
    const off = await ask({ "x-gateway-compress": "off" });
    expect(off.headers.get("x-gateway-compress")).toBeNull();
    expect(sent.messages[1].content).toBe("a  \n\n\n\nb");
    expect((await ask({ "x-gateway-compress": "aggressive" })).headers.get("x-gateway-compress")).toMatch(/^lossless/); // cannot raise
  });
  it("preview shows the result without sending anything, and does not count in the stats", async () => {
    const before = (await (await app.request("/api/compression/stats")).json()).requests;
    sent = null;
    const r = await (await app.request("/api/compression/preview", j({ messages: convo(1, () => "z  \n\n\n\nz").messages, mode: "lossless" }))).json();
    expect(r.savedTokens).toBeGreaterThan(0);
    expect(r.messages[1].content).toBe("z\n\nz");
    expect(sent).toBeNull();
    expect((await (await app.request("/api/compression/stats")).json()).requests).toBe(before);
    expect((await app.request("/api/compression/preview", j({}))).status).toBe(400);
  });
  it("different compression settings never share a saved answer", async () => {
    await app.request("/api/settings/compression", j({ mode: "off" }, "PUT"));
    const { cacheKey } = await import("../src/lib/response-cache.js");
    const raw = JSON.stringify({ model: "m", temperature: 0, messages: [] });
    expect(cacheKey("s\n{\"mode\":\"off\"}", "/v1/chat/completions", raw)).not.toBe(cacheKey("s\n{\"mode\":\"lossless\"}", "/v1/chat/completions", raw));
  });
});

describe("system-date injection", () => {
  it("adds one date line to the system message, and not twice", async () => {
    const { withDate } = await import("../src/gateway/compression/pipeline.js");
    const at = new Date("2026-12-18T10:00:00Z");
    const once = withDate({ messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "hi" }] }, at) as { messages: { content: string }[] };
    expect(once.messages[0].content).toBe("Be brief.\n\nCurrent date: 2026-12-18 (UTC).");
    expect(once.messages[1].content).toBe("hi");
    expect(withDate(once as never, at)).toBe(once);
  });
  it("adds a system message when there is none, and leaves a body without messages alone", async () => {
    const { withDate } = await import("../src/gateway/compression/pipeline.js");
    const r = withDate({ messages: [{ role: "user", content: "hi" }] }, new Date("2026-01-02T00:00:00Z")) as { messages: { role: string; content: string }[] };
    expect(r.messages[0]).toEqual({ role: "system", content: "Current date: 2026-01-02 (UTC)." });
    const odd = { input: "x" };
    expect(withDate(odd as never)).toBe(odd);
  });
  it("is saved with the settings and defaults to off", async () => {
    const { sanitizeCompression } = await import("../src/gateway/compression/settings.js");
    expect(sanitizeCompression({}).injectDate).toBe(false);
    expect(sanitizeCompression({ injectDate: true }).injectDate).toBe(true);
    expect(sanitizeCompression({ injectDate: "yes" }).injectDate).toBe(false);
  });
});
