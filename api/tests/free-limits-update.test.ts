import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "66".repeat(32);

let mod: typeof import("../src/providers/free-limits.js");
const newer = { version: 99, updated: "2999-01-01", providers: [{ match: "api\\.example\\.test", source: "https://example.test/limits", checked: "2999-01-01", models: [{ model: "tiny", rpm: 1, rpd: 2 }] }] };
const reply = (body: unknown, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })));

beforeAll(async () => {
  await (await import("../src/db/migrate.js")).migrateDb();
  mod = await import("../src/providers/free-limits.js");
});
afterEach(() => vi.unstubAllGlobals());

describe("Update catalog", () => {
  it("publishes SambaNova's free-tier rows", () => {
    expect(mod.modelLimits("https://api.sambanova.ai/v1", "gpt-oss-120b")).toMatchObject({ rpm: 20, rpd: 20, tpd: 200000, scope: "model" });
    expect(mod.modelLimits("https://api.sambanova.ai/v1", "Gemma-4-31B-IT")).toMatchObject({ rpm: 20 });
  });

  it("refuses a broken file and keeps what it had", async () => {
    reply({ nonsense: true });
    const r = await mod.updateCatalog();
    expect(r.ok).toBe(false);
    expect(mod.modelLimits("https://api.example.test/v1", "tiny")).toBeNull();
  });

  it("reports a server error without changing anything", async () => {
    reply({}, 503);
    expect((await mod.updateCatalog()).message).toMatch(/503/);
  });

  it("takes a newer catalog, uses it straight away and keeps it for next start", async () => {
    reply(newer);
    const r = await mod.updateCatalog();
    expect(r).toMatchObject({ ok: true, changed: true });
    expect(mod.modelLimits("https://api.example.test/v1", "tiny")).toMatchObject({ rpm: 1, rpd: 2 });
    expect(mod.catalogInfo().updated).toBe("2999-01-01");
    await mod.loadCatalog(); // what a restart does
    expect(mod.modelLimits("https://api.example.test/v1", "tiny")).toMatchObject({ rpm: 1 });
  });

  it("says so when it is already up to date", async () => {
    reply(newer);
    expect(await mod.updateCatalog()).toMatchObject({ ok: true, changed: false });
  });
});
