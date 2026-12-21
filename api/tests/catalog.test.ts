import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "55".repeat(32);
process.env.AUTO_ROUTES_ON_ADD = "0";

// a throwaway signing key for the tests; the real one is the owner's
const pair = generateKeyPairSync("ed25519");
const PUBLIC = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const signBytes = (bytes: Uint8Array) => sign(null, bytes, pair.privateKey).toString("base64");
const enc = (v: unknown) => new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v));

let app: typeof import("../src/app.js").app;
let upstream: ReturnType<typeof serve>;
let base = "";
let served: { body: Uint8Array; sig: string; status: number } = { body: enc("{}"), sig: "", status: 200 };
const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const json = async (res: Response) => (await res.json()) as any;
const file = (version: string, models: unknown[] = [], quirks: unknown[] = []) => ({ version, generatedAt: "2026-12-18T00:00:00Z", models, quirks });
const publish = (f: unknown, opts: { tamper?: boolean; status?: number } = {}) => {
  const body = enc(f);
  served = { body, sig: signBytes(body), status: opts.status ?? 200 };
  if (opts.tamper) served.body = enc({ ...(f as object), version: "2099.01.01" }); // signed one thing, served another
};

beforeAll(async () => {
  const mock = new Hono();
  mock.get("/v1/models", (c) => c.json({ data: ["llama-70b", "llama-3b", "whisper-large-v3"].map((id) => ({ id })) }));
  mock.get("/catalog.json", (c) => (served.status === 200 ? c.body(served.body as any) : c.text("no", served.status as 404)));
  mock.get("/catalog.json.sig", (c) => (served.status === 200 ? c.text(served.sig) : c.text("no", served.status as 404)));
  mock.get("/free-limits.json", (c) => c.text("no", 404));
  upstream = serve({ fetch: mock.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => upstream.once("listening", r));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  process.env.CATALOG_URL = `${base}/catalog.json`;
  process.env.FREE_LIMITS_URL = `${base}/free-limits.json`;
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
});
afterAll(() => {
  upstream.close();
  delete process.env.CATALOG_PUBLIC_KEY;
});

describe("catalog file format", () => {
  it("accepts a minimal model, and a model that gives its source and the day it was read", async () => {
    const { catalogFileSchema } = await import("../src/providers/catalog-file.js");
    expect(catalogFileSchema.safeParse(file("2026.12.18", [{ platform: "groq", modelId: "m" }])).success).toBe(true);
    const full = { platform: "groq", modelId: "m", intelligenceRank: 3, sizeLabel: "Large", limits: { rpd: 100, tpd: 200000 }, monthlyTokenBudget: "~6M", source: "https://console.groq.com/docs/rate-limits", checked: "2026-12-18" };
    expect(catalogFileSchema.safeParse(file("2026.12.18", [full])).success).toBe(true);
  });
  it("refuses a limit or budget with no source or no date, so no number is accepted unsourced", async () => {
    const { catalogFileSchema } = await import("../src/providers/catalog-file.js");
    for (const bad of [{ limits: { rpd: 100 } }, { monthlyTokenBudget: "~6M" }, { limits: { tpd: 1 }, source: "https://x.example/a" }, { limits: { tpd: 1 }, checked: "2026-12-18" }]) {
      expect(catalogFileSchema.safeParse(file("2026.12.18", [{ platform: "groq", modelId: "m", ...bad }])).success).toBe(false);
    }
  });
  it("refuses a bad version, an out-of-range rank and an unknown size tier", async () => {
    const { catalogFileSchema } = await import("../src/providers/catalog-file.js");
    expect(catalogFileSchema.safeParse(file("v1")).success).toBe(false);
    expect(catalogFileSchema.safeParse(file("2026.12.18", [{ platform: "p", modelId: "m", intelligenceRank: 0 }])).success).toBe(false);
    expect(catalogFileSchema.safeParse(file("2026.12.18", [{ platform: "p", modelId: "m", sizeLabel: "Huge" }])).success).toBe(false);
  });
  it("compares versions number by number", async () => {
    const { compareCatalogVersions: c } = await import("../src/providers/catalog-file.js");
    expect(c("2026.12.18", "2026.12.18")).toBe(0);
    expect(c("2026.12.19", "2026.12.18")).toBeGreaterThan(0);
    expect(c("2026.12.18", "2026.12.18.2")).toBeLessThan(0);
    expect(c("2026.12.18.10", "2026.12.18.9")).toBeGreaterThan(0);
    expect(c("2027.01.01", "2026.12.31")).toBeGreaterThan(0);
  });
});

describe("signature", () => {
  it("accepts the signed bytes and nothing else", async () => {
    const { verifyCatalogSignature: v } = await import("../src/providers/catalog-file.js");
    const bytes = enc(file("2026.12.18"));
    const sig = signBytes(bytes);
    expect(v(bytes, sig, PUBLIC)).toBe(true);
    expect(v(enc(file("2026.12.19")), sig, PUBLIC)).toBe(false); // one byte changed
    expect(v(bytes, sig, generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64"))).toBe(false); // another key
    expect(v(bytes, "", PUBLIC)).toBe(false);
    expect(v(bytes, sig, "")).toBe(false);
    expect(v(bytes, "not base64 !!", PUBLIC)).toBe(false);
    expect(v(bytes, sig, "garbage")).toBe(false);
  });
});

describe("merging a catalog", () => {
  it("adds models, keeps hand edits, updates derived rows with only the fields given, and stores advisories", async () => {
    const { db } = await import("../src/db/client.js");
    const { modelCatalog } = await import("../src/db/schema.js");
    const { applyCatalog, catalogFileSchema, getCatalogQuirks, getCatalogState } = await import("../src/providers/catalog-file.js");
    await db.insert(modelCatalog).values([
      { platform: "groq", modelId: "derived-m", intelligenceRank: 9, sizeLabel: "Small", contextWindow: 8000, source: "derived" },
      { platform: "groq", modelId: "mine", intelligenceRank: 1, sizeLabel: "Frontier", source: "user" },
    ]);
    const parsed = catalogFileSchema.parse(
      file(
        "2026.12.18",
        [
          { platform: "groq", modelId: "new-m", intelligenceRank: 2, sizeLabel: "Large", limits: { rpd: 100 }, source: "https://console.groq.com/docs/rate-limits", checked: "2026-12-18" },
          { platform: "groq", modelId: "derived-m", sizeLabel: "Medium" }, // gives no rank: the derived rank stays
          { platform: "groq", modelId: "mine", sizeLabel: "Small" }, // a hand edit wins
        ],
        [{ platform: "mistral", note: "The free plan does not include API use.", severity: "warning" }],
      ),
    );
    expect(await applyCatalog(parsed)).toMatchObject({ applied: true, models: 3 });
    const rows = Object.fromEntries((await db.select().from(modelCatalog)).map((r) => [r.modelId, r]));
    expect(rows["new-m"]).toMatchObject({ intelligenceRank: 2, sizeLabel: "Large", rpd: 100, source: "catalog" });
    expect(rows["derived-m"]).toMatchObject({ intelligenceRank: 9, sizeLabel: "Medium", contextWindow: 8000, source: "catalog" });
    expect(rows["mine"]).toMatchObject({ intelligenceRank: 1, sizeLabel: "Frontier", source: "user" });
    expect((await getCatalogState())?.version).toBe("2026.12.18");
    expect(await getCatalogQuirks()).toEqual([{ platform: "mistral", severity: "warning", note: "The free plan does not include API use." }]);
  });
  it("never goes back: the same or an older version is refused, a newer one is applied", async () => {
    const { applyCatalog, catalogFileSchema, getCatalogState } = await import("../src/providers/catalog-file.js");
    const make = (v: string) => catalogFileSchema.parse(file(v, [{ platform: "groq", modelId: "later-m" }]));
    expect((await applyCatalog(make("2026.12.18"))).applied).toBe(false);
    expect((await applyCatalog(make("2026.12.01"))).applied).toBe(false);
    expect((await applyCatalog(make("2026.12.18.2"))).applied).toBe(true);
    expect((await getCatalogState())?.version).toBe("2026.12.18.2");
  });
  it("is all or nothing", async () => {
    const { db } = await import("../src/db/client.js");
    const { modelCatalog } = await import("../src/db/schema.js");
    const { applyCatalog, catalogFileSchema, getCatalogState } = await import("../src/providers/catalog-file.js");
    const before = (await db.select().from(modelCatalog)).length;
    const tooLong = catalogFileSchema.parse(file("2026.12.20", [{ platform: "groq", modelId: "ok-1" }, { platform: "groq", modelId: "ok-2" }]));
    (tooLong.models[1] as any).platform = null; // the database refuses this row, after the first was written
    await expect(applyCatalog(tooLong)).rejects.toThrow();
    expect((await db.select().from(modelCatalog)).length).toBe(before);
    expect((await getCatalogState())?.version).toBe("2026.12.18.2");
  });
});

describe("downloading the catalog", () => {
  it("applies nothing while the file is not signed by the key the app trusts", async () => {
    const { checkCatalog } = await import("../src/gateway/catalog-sync.js");
    delete process.env.CATALOG_PUBLIC_KEY; // the key built into the app does not match the test's throwaway one
    publish(file("2026.12.30", [{ platform: "groq", modelId: "must-not-appear" }]));
    const r = await checkCatalog();
    expect(r).toMatchObject({ ok: false, changed: false });
    expect(r.message).toMatch(/signature|signing key/);
  });
  it("applies a correctly signed, newer catalog", async () => {
    const { checkCatalog } = await import("../src/gateway/catalog-sync.js");
    process.env.CATALOG_PUBLIC_KEY = PUBLIC;
    publish(file("2026.12.30", [{ platform: "groq", modelId: "from-feed", intelligenceRank: 4 }]));
    expect(await checkCatalog()).toMatchObject({ ok: true, changed: true });
    const { db } = await import("../src/db/client.js");
    const { modelCatalog } = await import("../src/db/schema.js");
    expect((await db.select().from(modelCatalog)).some((r) => r.modelId === "from-feed")).toBe(true);
  });
  it("ignores a catalog whose signature does not match what was served", async () => {
    const { checkCatalog } = await import("../src/gateway/catalog-sync.js");
    publish(file("2026.12.31", [{ platform: "groq", modelId: "tampered" }]), { tamper: true });
    const r = await checkCatalog();
    expect(r).toMatchObject({ ok: false, changed: false });
    expect(r.message).toMatch(/signature/);
  });
  it("says so when the file is signed but not a valid catalog, not newer, or missing", async () => {
    const { checkCatalog } = await import("../src/gateway/catalog-sync.js");
    publish({ version: "nope", models: [] });
    expect((await checkCatalog()).message).toMatch(/not valid/);
    publish(file("2026.12.30"));
    expect(await checkCatalog()).toMatchObject({ ok: true, changed: false });
    publish(file("2027.01.01"), { status: 404 });
    expect((await checkCatalog()).message).toMatch(/Could not check/);
  });
  it("remembers when it last checked and what came of it", async () => {
    const { getCatalogSettings } = await import("../src/gateway/catalog-sync.js");
    const s = await getCatalogSettings();
    expect(s.lastCheckAt).toMatch(/^\d{4}-/);
    expect(s.lastResult?.ok).toBe(false);
    expect(s.autoUpdate).toBe(true); // on by default
  });
});

describe("seeding derived rows", () => {
  let providerId = 0;
  it("gives each chat model of a known provider a rank, tier and the published limits, and skips the rest", async () => {
    const { db } = await import("../src/db/client.js");
    const { accountModels, modelCatalog } = await import("../src/db/schema.js");
    const { seedCatalog } = await import("../src/gateway/catalog-seed.js");
    providerId = (await json(await app.request("/api/providers", j({ name: "Groq", baseUrl: `${base}/v1` })))).id;
    await app.request("/api/accounts", j({ providerId, label: "a", apiKey: "k" }));
    const custom = (await json(await app.request("/api/providers", j({ name: "My own relay", baseUrl: `${base}/v1` })))).id;
    await app.request("/api/accounts", j({ providerId: custom, label: "b", apiKey: "k" }));
    await db.update(accountModels).set({ contextWindow: 32000 });
    const { seeded } = await seedCatalog();
    expect(seeded).toBe(2); // llama-70b and llama-3b of Groq; the whisper model is not chat; the custom relay has no preset
    const rows = (await db.select().from(modelCatalog)).filter((r) => r.source === "derived" && ["llama-70b", "llama-3b"].includes(r.modelId));
    const by = Object.fromEntries(rows.map((r) => [r.modelId, r]));
    expect(by["llama-70b"]).toMatchObject({ platform: "groq", intelligenceRank: 1, contextWindow: 32000 });
    expect(by["llama-3b"]!.intelligenceRank).toBe(2);
    expect(by["llama-70b"]!.sizeLabel).not.toBe(by["llama-3b"]!.sizeLabel);
  });
  it("can run again without changing rows that came from the catalog or a person", async () => {
    const { db } = await import("../src/db/client.js");
    const { modelCatalog } = await import("../src/db/schema.js");
    const { seedCatalog } = await import("../src/gateway/catalog-seed.js");
    const { eq, and } = await import("drizzle-orm");
    await db.update(modelCatalog).set({ source: "user", intelligenceRank: 77 }).where(and(eq(modelCatalog.platform, "groq"), eq(modelCatalog.modelId, "llama-3b")));
    await seedCatalog();
    const [row] = await db.select().from(modelCatalog).where(and(eq(modelCatalog.platform, "groq"), eq(modelCatalog.modelId, "llama-3b")));
    expect(row).toMatchObject({ source: "user", intelligenceRank: 77 });
    expect((await db.select().from(modelCatalog).where(eq(modelCatalog.modelId, "llama-70b"))).filter((r) => r.endpointScope === "")).toHaveLength(1); // no duplicate
  });
});

describe("advisories on models", () => {
  it("show up as notes on the models of that provider", async () => {
    const { applyCatalog, catalogFileSchema } = await import("../src/providers/catalog-file.js");
    await applyCatalog(catalogFileSchema.parse(file("2027.02.01", [], [{ platform: "groq", modelId: "llama-70b", note: "Needs the paid plan" }, { platform: "groq", note: "Limits shown are per key" }, { platform: "mistral", note: "not for groq" }])));
    const r = await json(await app.request("/api/ranking"));
    const m = r.models.find((x: any) => x.model === "llama-70b");
    const other = r.models.find((x: any) => x.model === "llama-3b");
    expect(m.notes.sort()).toEqual(["Limits shown are per key", "Needs the paid plan"]);
    expect(other.notes).toEqual(["Limits shown are per key"]);
  });
});

describe("catalog routes", () => {
  it("report the state, switch automatic updates, and check now", async () => {
    process.env.CATALOG_PUBLIC_KEY = PUBLIC;
    const s = await json(await app.request("/api/catalog"));
    expect(s).toMatchObject({ version: "2027.02.01", keyConfigured: true, autoUpdate: true });
    expect(s.models.catalog).toBeGreaterThan(0);
    expect(s.quirks).toHaveLength(3);
    expect((await json(await app.request("/api/catalog/settings", j({ autoUpdate: false }, "PUT")))).autoUpdate).toBe(false);
    expect((await app.request("/api/catalog/settings", j({ autoUpdate: "yes" }, "PUT"))).status).toBe(400);
    publish(file("2027.03.01", [{ platform: "groq", modelId: "march" }]));
    const check = await json(await app.request("/api/catalog/check", { method: "POST" }));
    expect(check.catalog).toMatchObject({ ok: true, changed: true });
    expect(check.limits.ok).toBe(false); // the published-limits file is a 404 in this test
    expect(check.status.version).toBe("2027.03.01");
  });
});
