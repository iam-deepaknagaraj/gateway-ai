import { beforeAll, describe, expect, it } from "vitest";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "45".repeat(32);
process.env.AUTO_ROUTES_ON_ADD = "0";
delete process.env.AUTH_DISABLED;
delete process.env.ADMIN_TOKEN;
delete process.env.KEYLESS_PROVIDERS;

let app: typeof import("../src/app.js").app;
let m: typeof import("../src/db/maintenance.js");
let token = "";
const req = async (path: string, method = "GET", body?: unknown) =>
  (await app.request(path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined })).json();

beforeAll(async () => {
  await (await import("../src/db/migrate.js")).migrateDb();
  app = (await import("../src/app.js")).app;
  m = await import("../src/db/maintenance.js");
});

describe("providers that need no key, on a new install", () => {
  it("are not added before the person has answered", async () => {
    expect(await m.addKeylessProviders()).toHaveLength(0);
    expect((await req("/api/auth/status")).askFreeProviders).toBe(true);
  });

  it("are added switched off when the answer is no, and one switch turns a provider on", async () => {
    token = (await req("/api/auth/setup", "POST", { username: "tester", password: "test-only-password", freeProviders: false })).token;
    const list = (await req("/api/providers")) as { id: number; enabled: boolean }[];
    expect(list.length).toBe(m.keylessPresets().length);
    expect(list.every((p) => !p.enabled)).toBe(true);
    expect(await m.unsyncedKeylessAccounts()).toHaveLength(0); // nothing is contacted
    await req(`/api/providers/${list[0]!.id}`, "PATCH", { enabled: true });
    const { db } = await import("../src/db/client.js");
    const { accounts } = await import("../src/db/schema.js");
    expect((await db.select().from(accounts)).filter((a) => a.enabled).map((a) => a.providerId)).toEqual([list[0]!.id]);
    expect((await req("/api/auth/status")).askFreeProviders).toBe(false);
  });
});
