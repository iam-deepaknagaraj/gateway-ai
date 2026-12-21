import { beforeAll, describe, expect, it } from "vitest";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "cc".repeat(32);

describe("window shares", () => {
  beforeAll(async () => void (await (await import("../src/db/migrate.js")).migrateDb()));

  it("is all null when no limit is declared, and nothing is invented", async () => {
    const { windowShares } = await import("../src/gateway/quota/ledger.js");
    expect(await windowShares(1, "m", [1], {})).toEqual({ rpm: null, rpd: null, tpm: null, tpd: null, used: null });
    expect(await windowShares(1, "m", [], { rpm: 10 })).toMatchObject({ used: null });
  });

  it("reports each declared window and the tightest one", async () => {
    const { windowShares, recordRequest, recordTokens, invalidateWindowUsage } = await import("../src/gateway/quota/ledger.js");
    const { db } = await import("../src/db/client.js");
    const { providers, accounts } = await import("../src/db/schema.js");
    const [p] = await db.insert(providers).values({ name: "P", type: "openai", baseUrl: "http://x/v1" } as never).returning();
    const [a] = await db.insert(accounts).values({ providerId: p!.id, label: "k", encryptedCredential: "x" } as never).returning();
    const t = { providerId: p!.id, model: "m", accountId: a!.id };
    for (let i = 0; i < 2; i++) await recordRequest(t);
    await recordTokens(t, 500);
    invalidateWindowUsage();
    const s = await windowShares(p!.id, "m", [a!.id], { rpm: 10, tpd: 1000 });
    expect(s.rpm).toBeCloseTo(0.2);
    expect(s.tpd).toBeCloseTo(0.5);
    expect(s.rpd).toBeNull();
    expect(s.used).toBeCloseTo(0.5);
  });
});
