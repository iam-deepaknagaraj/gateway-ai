import { beforeAll, describe, expect, it } from "vitest";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "dd".repeat(32);

describe("manual order", () => {
  it("places your models first in your order and the rest by score", async () => {
    const { applyManualOrder } = await import("../src/gateway/ranking.js");
    const m = (providerId: number, model: string) => ({ providerId, model });
    const out = applyManualOrder([m(1, "a"), m(1, "b"), m(2, "c"), m(2, "d")], ["2:d", "1:a", "9:gone"]);
    expect(out.map((x) => x.model)).toEqual(["d", "a", "b", "c"]);
    expect(applyManualOrder([m(1, "a")], []).map((x) => x.model)).toEqual(["a"]);
  });

  describe("endpoint", () => {
    let app: typeof import("../src/app.js").app;
    const j = (body: unknown, method = "PUT") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    beforeAll(async () => {
      await (await import("../src/db/migrate.js")).migrateDb();
      app = (await import("../src/app.js")).app;
    });
    it("is refused unless the strategy is manual, then keeps the order", async () => {
      expect((await app.request("/api/ranking/order", j({ models: [] }))).status).toBe(409);
      await app.request("/api/ranking/strategy", j({ strategy: "manual" }));
      const r = await app.request("/api/ranking/order", j({ models: [{ providerId: 5, model: "x" }] }));
      expect(r.status).toBe(200);
      const { getManualOrder } = await import("../src/gateway/ranking.js");
      expect(await getManualOrder()).toEqual(["5:x"]);
      expect((await app.request("/api/ranking/order", j({ models: [{ providerId: "a" }] }))).status).toBe(400);
    });
  });
});
