import { beforeAll, describe, expect, it } from "vitest";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "44".repeat(32);
process.env.AUTO_ROUTES_ON_ADD = "0";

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
