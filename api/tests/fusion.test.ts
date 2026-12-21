import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "55".repeat(32);

import { fusionRoute, isFusion } from "../src/gateway/merge.js";
import { sanitizeFusion } from "../src/gateway/fusion-settings.js";

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let key = "";
let calls: { provider: string; model: string; judge: boolean; body: any }[] = [];
const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const ask = (extra: object = {}, model = "fusion") =>
  app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }], ...extra }) });

describe("names", () => {
  it("fusion and fusion/auto are the same; merge/x keeps its route", () => {
    expect(isFusion("fusion")).toBe(true);
    expect(isFusion("Fusion/auto")).toBe(true);
    expect(isFusion("merge/coding")).toBe(true);
    expect(isFusion("fusionx")).toBe(false);
    expect(isFusion("auto")).toBe(false);
    expect(fusionRoute("fusion")).toBe("auto");
    expect(fusionRoute("fusion/auto")).toBe("auto");
    expect(fusionRoute("merge/coding")).toBe("coding");
  });
  it("settings: bounds and fallbacks", () => {
    expect(sanitizeFusion({ panelSize: 9 }).panelSize).toBe(3);
    expect(sanitizeFusion({ panelSize: 4 }).panelSize).toBe(4);
    expect(sanitizeFusion({ judgeMs: 10 }).judgeMs).toBe(60_000);
    expect(sanitizeFusion({ judge: "A/x" }).judge).toBe("A/x");
    expect(sanitizeFusion({ judge: "  " }).judge).toBeNull();
  });
});

describe("the fusion model", () => {
  beforeAll(async () => {
    const mock = new Hono();
    for (const name of ["a", "b", "c"]) {
      mock.post(`/${name}/v1/chat/completions`, async (c) => {
        const body = await c.req.json();
        const judge = String(body.messages?.[0]?.content ?? "").includes("<draft 1>");
        calls.push({ provider: name, model: body.model, judge, body });
        if (judge && body.model === "slow") await new Promise((r) => setTimeout(r, 2600));
        if (judge && body.model === "broken") return c.json({ error: { message: "nope" } }, 500);
        return c.json({ choices: [{ index: 0, message: { role: "assistant", content: judge ? `final by ${name}/${body.model}` : `draft from ${name}` }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
      });
    }
    upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
    await new Promise((r) => upstream.once("listening", r));
    const port = (upstream.address() as AddressInfo).port;
    await (await import("../src/db/migrate.js")).migrateDb();
    ({ app } = await import("../src/app.js"));
    app = (await import("./support/routes-shim.js")).withRoutes(app);
    const ids: number[] = [];
    for (const name of ["a", "b", "c"]) {
      const p = await (await app.request("/api/providers", j({ name: name.toUpperCase(), baseUrl: `http://127.0.0.1:${port}/${name}/v1` }))).json();
      await app.request("/api/accounts", j({ providerId: p.id, label: name, apiKey: "k", planKind: "free" }));
      ids.push(p.id);
    }
    await app.request("/api/routes", j({ alias: "auto", strategy: "priority", targets: ids.map((providerId) => ({ providerId, upstreamModel: "m" })) }));
    key = (await (await app.request("/api/keys", j({ name: "k" }))).json()).key;
  });
  beforeEach(() => void (calls = []));
  afterAll(() => upstream.close());

  it("asks a panel in parallel, then one judge writes the answer", async () => {
    const r = await ask();
    expect(r.status).toBe(200);
    expect(r.headers.get("x-ai-routes-merged")).toBe("3");
    expect(calls.filter((c) => !c.judge)).toHaveLength(3);
    expect(calls.filter((c) => c.judge)).toHaveLength(1);
    expect((await r.json()).choices[0].message.content).toMatch(/^final by /);
  });
  it("fusion/auto is the same thing", async () => {
    expect((await ask({}, "fusion/auto")).headers.get("x-ai-routes-merged")).toBe("3");
  });
  it("the panel size is a setting", async () => {
    await app.request("/api/fusion", j({ panelSize: 2 }, "PUT"));
    const r = await ask();
    expect(r.headers.get("x-ai-routes-merged")).toBe("2");
    expect(calls.filter((c) => !c.judge)).toHaveLength(2);
    await app.request("/api/fusion", j({ panelSize: 3 }, "PUT"));
  });
  it("a request can name its own panel and judge, and the fusion field is not passed on", async () => {
    const r = await ask({ fusion: { panel: ["A/m", "B/m"], judge: "C/judge-model" } });
    expect(r.headers.get("x-ai-routes-merged")).toBe("2");
    expect(calls.filter((c) => c.judge).map((c) => `${c.provider}/${c.model}`)).toEqual(["c/judge-model"]);
    expect(calls.every((c) => c.body.fusion === undefined)).toBe(true);
  });
  it("a judge that fails still gets you the best draft", async () => {
    const r = await ask({ fusion: { judge: "A/broken" } });
    expect(r.status).toBe(200);
    expect(r.headers.get("x-ai-routes-merged")).toBe("draft");
    expect((await r.json()).choices[0].message.content).toMatch(/^draft from /);
  });
  it("a judge that is too slow is given up on at the limit", async () => {
    await app.request("/api/fusion", j({ judgeMs: 2000 }, "PUT"));
    const t = Date.now();
    const r = await ask({ fusion: { judge: "B/slow" } });
    expect(r.headers.get("x-ai-routes-merged")).toBe("draft");
    expect(Date.now() - t).toBeLessThan(2500);
    await app.request("/api/fusion", j({ judgeMs: 60000 }, "PUT"));
  });
  it("the draft fallback also works for a streamed request", async () => {
    const r = await ask({ stream: true, fusion: { judge: "A/broken" } });
    expect(r.headers.get("content-type")).toContain("text/event-stream");
    expect(await r.text()).toMatch(/draft from[\s\S]*\[DONE\]/);
  });
  it("tool requests are not fused", async () => {
    await ask({ tools: [{ type: "function", function: { name: "f", parameters: {} } }] });
    expect(calls).toHaveLength(1);
  });
});

describe("fusion panel models setting", () => {
  it("keeps up to five distinct, non-empty names and defaults to none", async () => {
    const { sanitizeFusion } = await import("../src/gateway/fusion-settings.js");
    expect(sanitizeFusion({}).panelModels).toEqual([]);
    expect(sanitizeFusion({ panelModels: ["A/x", " A/x ", "", 3, "B/y", "C/z", "D/1", "E/2", "F/3"] }).panelModels).toEqual(["A/x", "B/y", "C/z", "D/1", "E/2"]);
    expect(sanitizeFusion({ panelModels: "nope" }, { panelSize: 3, judge: null, judgeMs: 60000, panelModels: ["K/k"] }).panelModels).toEqual(["K/k"]);
  });
});
