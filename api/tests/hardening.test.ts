import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "44".repeat(32);

let app: typeof import("../src/app.js").app;
const UI_DIR = join(process.cwd(), "tests", ".tmp-ui");

beforeAll(async () => {
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
});
afterEach(() => {
  delete process.env.ADMIN_TOKEN;
});
afterAll(() => rmSync(UI_DIR, { recursive: true, force: true }));

describe("admin guard", () => {
  beforeAll(() => {
    process.env.AUTH_DISABLED = "0";
  });
  afterAll(() => {
    process.env.AUTH_DISABLED = "1";
  });

  it("requires sign-in for /api/* but not /health or the status endpoint", async () => {
    const denied = await app.request("/api/providers");
    expect(denied.status).toBe(401);
    expect((await denied.json()).error.type).toBe("authentication_error");
    expect((await app.request("/health")).status).toBe(200);
    expect((await app.request("/api/auth/status")).status).toBe(200);
    expect((await app.request("/v1/models")).status).toBe(401); // gateway-key auth, separate
  });

  it("accepts ADMIN_TOKEN as a bearer for scripts", async () => {
    process.env.ADMIN_TOKEN = "s3cret-token";
    expect((await app.request("/api/providers", { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    expect((await app.request("/api/providers", { headers: { authorization: "Bearer s3cret-token" } })).status).toBe(200);
    expect((await app.request("/v1/models", { headers: { authorization: "Bearer s3cret-token" } })).status).toBe(401);
    const s = await (await app.request("/api/settings", { headers: { authorization: "Bearer s3cret-token" } })).json();
    expect(s.adminProtected).toBe(true);
  });
});

describe("errors and limits", () => {
  it("returns JSON 404 for unknown routes", async () => {
    const r = await app.request("/nope");
    expect(r.status).toBe(404);
    expect((await r.json()).error.message).toContain("/nope");
  });

  it("rejects oversized gateway bodies with 413", async () => {
    const big = "x".repeat(26 * 1024 * 1024);
    const r = await app.request("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", "content-length": String(big.length) }, body: big });
    expect(r.status).toBe(413);
  });

  it("only allows localhost origins via CORS", async () => {
    const ok = await app.request("/health", { headers: { origin: "http://localhost:5173" } });
    expect(ok.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    const bad = await app.request("/health", { headers: { origin: "https://evil.example" } });
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("log retention", () => {
  it("prunes only logs older than the window", async () => {
    const { db } = await import("../src/db/client.js");
    const { usageLogs } = await import("../src/db/schema.js");
    const { pruneLogs } = await import("../src/db/maintenance.js");
    const base = { model: "m", status: 200, latencyMs: 1 };
    await db.insert(usageLogs).values([
      { ...base, ts: new Date(Date.now() - 40 * 86_400_000) },
      { ...base, ts: new Date(Date.now() - 31 * 86_400_000) },
      { ...base, ts: new Date(Date.now() - 2 * 86_400_000) },
      { ...base },
    ]);
    expect(await pruneLogs(30)).toBe(2);
    expect((await db.select().from(usageLogs)).length).toBe(2);
    expect(await pruneLogs(0)).toBe(0); // 0 = keep forever
  });
});

describe("migrations", () => {
  it("creates the schema on a fresh database and is idempotent", async () => {
    const { runMigrations } = await import("../src/db/migrate.js");
    const c = new PGlite("memory://");
    const d = drizzle(c);
    const first = await runMigrations(c, d);
    expect(first.baselined).toBe(false);
    const { rows } = await c.query<{ n: number }>(`select count(*)::int as n from information_schema.tables where table_schema='public'`);
    expect(rows[0].n).toBe(26); // 13 original tables + the 12 added by redesign phase 1 (catalog, quota ledger, chains) + idempotency claims (phase 5)
    await runMigrations(c, d); // second run: nothing to do, no error
    await c.close();
  });

  it("adopts a legacy database (tables but no history) without recreating tables", async () => {
    const { runMigrations, findMigrationsDir } = await import("../src/db/migrate.js");
    const dir = findMigrationsDir();
    const journal = JSON.parse(readFileSync(join(dir, "meta", "_journal.json"), "utf8"));
    const sql = readFileSync(join(dir, `${journal.entries[0].tag}.sql`), "utf8");
    const c = new PGlite("memory://");
    for (const stmt of sql.split("--> statement-breakpoint")) await c.exec(stmt); // what the old startup SQL produced
    await c.exec(`insert into providers (name, base_url) values ('keep-me', 'http://x')`);
    const r = await runMigrations(c, drizzle(c));
    expect(r.baselined).toBe(true);
    const { rows } = await c.query<{ name: string }>(`select name from providers`);
    expect(rows).toEqual([{ name: "keep-me" }]); // data untouched
    expect((await runMigrations(c, drizzle(c))).baselined).toBe(false);
    await c.close();
  });
});

describe("serving the built UI", () => {
  it("serves index, assets and SPA fallback but keeps API 404s as JSON", async () => {
    mkdirSync(join(UI_DIR, "assets"), { recursive: true });
    writeFileSync(join(UI_DIR, "index.html"), "<!doctype html><title>ai-routes-ui</title>");
    writeFileSync(join(UI_DIR, "assets", "app.js"), "console.log(1)");
    const { mountUi } = await import("../src/ui.js");
    const { Hono } = await import("hono");
    // Fresh app (like index.ts: mount before serving). Same JSON 404 handler as the real app.
    const ui = new Hono();
    ui.get("/health", (c) => c.json({ ok: true }));
    ui.notFound((c) => c.json({ error: { message: "Not found" } }, 404));
    mountUi(ui, UI_DIR);
    const app = ui;

    expect(await (await app.request("/")).text()).toContain("ai-routes-ui");
    expect(await (await app.request("/assets/app.js")).text()).toBe("console.log(1)");
    expect(await (await app.request("/providers/deep/link")).text()).toContain("ai-routes-ui"); // SPA route
    const api404 = await app.request("/api/does-not-exist");
    expect(api404.status).toBe(404);
    expect(api404.headers.get("content-type")).toContain("application/json");
    expect((await app.request("/health")).status).toBe(200);
  });
});
