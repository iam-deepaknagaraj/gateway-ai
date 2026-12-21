import { beforeAll, describe, expect, it } from "vitest";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "55".repeat(32);

let app: typeof import("../src/app.js").app;

beforeAll(async () => {
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  const { db } = await import("../src/db/client.js");
  const { usageLogs } = await import("../src/db/schema.js");
  const old = new Date(Date.now() - 40 * 86_400_000);
  await db.insert(usageLogs).values([
    { model: "coding", upstreamModel: "a", status: 200, latencyMs: 5, tokensIn: 100, tokensOut: 20 },
    { model: "coding", upstreamModel: "a", status: 500, latencyMs: 5 },
    { model: "coding", upstreamModel: "b", status: 200, latencyMs: 5, tokensIn: 3_000_000_000 / 2, tokensOut: 1 },
    { model: "old", status: 200, latencyMs: 5, tokensIn: 7, tokensOut: 3, ts: old },
  ]);
});

const report = async (q: string) => (await app.request(`/api/usage-report?${q}`)).json();

describe("usage report", () => {
  it("adds up the chosen period and splits it by the model that answered", async () => {
    const r = await report("days=7&tz=330");
    expect(r.totals).toMatchObject({ requests: 3, ok: 2, tokensIn: 1_500_000_100, tokensOut: 21 });
    expect(r.series.reduce((s: number, d: { tokensIn: number }) => s + d.tokensIn, 0)).toBe(1_500_000_100);
    expect(r.models.map((m: { upstream: string }) => m.upstream)).toEqual(["b", "a"]);
  });

  it("covers everything when days=0, and uses hours for a single day", async () => {
    expect((await report("days=0")).totals.requests).toBe(4);
    expect((await report("days=1")).unit).toBe("hour");
  });
});
