import { beforeAll, describe, expect, it } from "vitest";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "44".repeat(32);
process.env.AUTO_ROUTES_ON_ADD = "0";
process.env.KEYLESS_PROVIDERS = "yes";

let app: typeof import("../src/app.js").app;
const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const providers = async () => (await (await app.request("/api/providers")).json()) as { id: number; name: string }[];

beforeAll(async () => {
  await (await import("../src/db/migrate.js")).migrateDb();
  app = (await import("../src/app.js")).app;
});

describe("providers follow their keys", () => {
  it("removes a provider when its last key is deleted", async () => {
    const p = await (await app.request("/api/providers", j({ name: "Mine", baseUrl: "http://127.0.0.1:1/v1" }))).json();
    const a1 = await (await app.request("/api/accounts", j({ providerId: p.id, label: "one", apiKey: "k1" }))).json();
    const a2 = await (await app.request("/api/accounts", j({ providerId: p.id, label: "two", apiKey: "k2" }))).json();
    await app.request(`/api/accounts/${a1.id}`, { method: "DELETE" });
    expect((await providers()).some((x) => x.id === p.id)).toBe(true); // one key left
    await app.request(`/api/accounts/${a2.id}`, { method: "DELETE" });
    expect((await providers()).some((x) => x.id === p.id)).toBe(false);
  });

  it("clears a provider with no key at all, and keeps ones with a key", async () => {
    const { removeKeylessProviders } = await import("../src/db/maintenance.js");
    const empty = await (await app.request("/api/providers", j({ name: "Empty", baseUrl: "http://127.0.0.1:1/v1" }))).json();
    const keep = await (await app.request("/api/providers", j({ name: "Keep", baseUrl: "http://127.0.0.1:1/v1" }))).json();
    await app.request("/api/accounts", j({ providerId: keep.id, label: "k", apiKey: "secret" }));
    await removeKeylessProviders();
    const ids = (await providers()).map((x) => x.id);
    expect(ids).toContain(keep.id);
    expect(ids).not.toContain(empty.id);
  });
});

describe("providers that need no key", () => {
  it("are added once, with a key-less account, and stay removed", async () => {
    const { addKeylessProviders } = await import("../src/db/maintenance.js");
    const first = await addKeylessProviders();
    expect(first.length).toBeGreaterThan(0);
    const list = (await (await app.request("/api/providers")).json()) as { name: string; requiresKey: boolean }[];
    expect(list.some((p) => p.name === "Kilo Gateway" && !p.requiresKey)).toBe(true);
    expect(await addKeylessProviders()).toHaveLength(0); // only once
  });
});

describe("keyless providers across versions", () => {
  it("an install from before per-preset memory is not given back what it removed, but unsynced accounts are found", async () => {
    const { db } = await import("../src/db/client.js");
    const { appSettings, providers: provTable } = await import("../src/db/schema.js");
    const { addKeylessProviders, unsyncedKeylessAccounts, keylessPresets } = await import("../src/db/maintenance.js");
    const { eq } = await import("drizzle-orm");
    // pretend: the old single flag, and Kilo removed by the user
    await db.delete(appSettings).where(eq(appSettings.key, "keyless-providers-seeded"));
    await db.insert(appSettings).values({ key: "keyless-providers-added", value: "1" }).onConflictDoNothing();
    const kilo = keylessPresets().find((p) => p.id === "kilo")!;
    await db.delete(provTable).where(eq(provTable.baseUrl, kilo.baseUrl));
    expect(await addKeylessProviders()).toHaveLength(0);
    expect(((await (await app.request("/api/providers")).json()) as { name: string }[]).some((p) => p.name === kilo.name)).toBe(false);
    // the accounts the seeding made have never fetched their models
    expect((await unsyncedKeylessAccounts()).length).toBeGreaterThan(0);
  });
  it("picks up a keyless preset that a later version adds", async () => {
    const { db } = await import("../src/db/client.js");
    const { appSettings } = await import("../src/db/schema.js");
    const { addKeylessProviders, keylessPresets } = await import("../src/db/maintenance.js");
    const { eq } = await import("drizzle-orm");
    const row = (await db.select().from(appSettings).where(eq(appSettings.key, "keyless-providers-seeded")))[0]!;
    const ids = (JSON.parse(row.value) as string[]).filter((i) => i !== "pollinations"); // as if this one were new
    await db.update(appSettings).set({ value: JSON.stringify(ids) }).where(eq(appSettings.key, "keyless-providers-seeded"));
    const pol = keylessPresets().find((p) => p.id === "pollinations")!;
    const { providers: provTable } = await import("../src/db/schema.js");
    await db.delete(provTable).where(eq(provTable.baseUrl, pol.baseUrl));
    expect(await addKeylessProviders()).toHaveLength(1);
    expect(await addKeylessProviders()).toHaveLength(0);
  });
});
