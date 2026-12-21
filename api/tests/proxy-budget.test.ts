import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "ee".repeat(32);

let app: typeof import("../src/app.js").app;
let upstream: http.Server;
let proxy: http.Server;
let upPort = 0;
let proxyPort = 0;
let tunnelled = 0;
const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: [{ id: "m1" }] }));
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  upPort = (upstream.address() as AddressInfo).port;
  // a minimal forward proxy: plain http requests arrive with the full URL, https ones as CONNECT
  proxy = http.createServer((req, res) => {
    tunnelled++;
    const u = new URL(req.url ?? "");
    const out = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    out.on("error", () => res.writeHead(502).end());
    req.pipe(out);
  });
  proxy.on("connect", (req, socket, head) => {
    tunnelled++;
    const [host, port] = (req.url ?? "").split(":");
    const out = net.connect(Number(port), host, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      out.write(head);
      out.pipe(socket);
      socket.pipe(out);
    });
    out.on("error", () => socket.destroy());
    socket.on("error", () => out.destroy());
  });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  proxyPort = (proxy.address() as AddressInfo).port;
  await (await import("../src/db/migrate.js")).migrateDb();
  app = (await import("../src/app.js")).app;
});
afterAll(() => {
  upstream?.close();
  proxy?.close();
});

describe("proxy", () => {
  it("accepts only http(s) proxy URLs and never gives the password back", async () => {
    const { normalizeProxy, proxyHost } = await import("../src/lib/egress.js");
    expect(normalizeProxy("")).toBe("");
    expect(normalizeProxy("socks5://h:1080")).toBeNull();
    expect(normalizeProxy("nonsense")).toBeNull();
    expect(proxyHost("http://u:secret@10.0.0.1:8080")).toBe("10.0.0.1:8080");
    const p = await (await app.request("/api/providers", j({ name: "Up", baseUrl: `http://127.0.0.1:${upPort}/v1` }))).json();
    const a = await (await app.request("/api/accounts", j({ providerId: p.id, label: "k", apiKey: "x", proxy: "http://u:secret@10.0.0.1:8080" }))).json();
    expect(a.hasProxy).toBe(true);
    expect(a.proxyHost).toBe("10.0.0.1:8080");
    expect(JSON.stringify(a)).not.toContain("secret");
    expect(JSON.stringify(await (await app.request("/api/accounts")).json())).not.toContain("secret");
    expect((await app.request(`/api/accounts/${a.id}`, j({ proxy: "ftp://x" }, "PATCH"))).status).toBe(400);
    const cleared = await (await app.request(`/api/accounts/${a.id}`, j({ proxy: "" }, "PATCH"))).json();
    expect(cleared.hasProxy).toBe(false);
  });

  it("sends a key's requests through its proxy, and others straight", async () => {
    const { withProxy, egressFetch } = await import("../src/lib/egress.js");
    const url = `http://127.0.0.1:${upPort}/v1/models`;
    const before = tunnelled;
    expect((await egressFetch(url)).status).toBe(200);
    expect(tunnelled).toBe(before); // no proxy: direct
    const r = await withProxy(`http://127.0.0.1:${proxyPort}`, () => egressFetch(url));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ data: [{ id: "m1" }] });
    expect(tunnelled).toBe(before + 1);
  });

  it("the gateway-wide proxy is stored encrypted and used when a key has none", async () => {
    const { egressFetch, getGlobalProxy, setGlobalProxy } = await import("../src/lib/egress.js");
    const r = await app.request("/api/proxy", j({ url: `http://u:pw@127.0.0.1:${proxyPort}` }, "PUT"));
    expect(await r.json()).toEqual({ configured: true, host: `127.0.0.1:${proxyPort}` });
    const before = tunnelled;
    await egressFetch(`http://127.0.0.1:${upPort}/v1/models`);
    expect(tunnelled).toBe(before + 1);
    const { db } = await import("../src/db/client.js");
    const { appSettings } = await import("../src/db/schema.js");
    const rows = await db.select().from(appSettings);
    expect(JSON.stringify(rows)).not.toContain("pw@");
    await setGlobalProxy("");
    expect(getGlobalProxy()).toBeNull();
  });
});

describe("budget typed on a key", () => {
  it("is checked, and replaces the published budget in the monthly card", async () => {
    const p = await (await app.request("/api/providers", j({ name: "Budgeted", baseUrl: "https://example.invalid/v1" }))).json();
    const a = await (await app.request("/api/accounts", j({ providerId: p.id, label: "k", apiKey: "x" }))).json();
    expect((await app.request(`/api/accounts/${a.id}`, j({ monthlyTokenBudget: "40 RPM" }, "PATCH"))).status).toBe(400);
    const ok = await (await app.request(`/api/accounts/${a.id}`, j({ monthlyTokenBudget: "30000000" }, "PATCH"))).json();
    expect(ok.monthlyTokenBudget).toBe("30M");
    const { db } = await import("../src/db/client.js");
    const { accountModels } = await import("../src/db/schema.js");
    await db.insert(accountModels).values({ accountId: a.id, model: "custom-model", free: true, available: true, enabled: true, testStatus: "ok" } as never);
    const b = (await (await app.request("/api/ranking/budget")).json()) as { monthly: { rows: { provider: string; budget: number }[] } };
    expect(b.monthly.rows.find((r) => r.provider === "Budgeted")?.budget).toBe(30_000_000);
  });
});
