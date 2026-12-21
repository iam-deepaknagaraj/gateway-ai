import { beforeAll, describe, expect, it } from "vitest";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "55".repeat(32);

let app: typeof import("../src/app.js").app;
const put = (body: unknown) => ({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
});

describe("routing engine setting", () => {
  it("starts on the adaptive engine, and ROUTING_ENGINE=classic keeps the original", async () => {
    delete process.env.ROUTING_ENGINE;
    const b = (await (await app.request("/api/routing-engine")).json()) as { engine: string; engines: string[] };
    expect(b.engine).toBe("bandit");
    process.env.ROUTING_ENGINE = "classic";
    expect(((await (await app.request("/api/routing-engine")).json()) as { engine: string }).engine).toBe("classic");
    expect(b.engines).toEqual(["classic", "bandit"]);
  });

  it("switches to bandit and back", async () => {
    expect(((await (await app.request("/api/routing-engine", put({ engine: "bandit" }))).json()) as { engine: string }).engine).toBe("bandit");
    expect(((await (await app.request("/api/routing-engine")).json()) as { engine: string }).engine).toBe("bandit");
    expect(((await (await app.request("/api/routing-engine", put({ engine: "classic" }))).json()) as { engine: string }).engine).toBe("classic");
  });

  it("rejects an engine that does not exist, and keeps the old one", async () => {
    expect((await app.request("/api/routing-engine", put({ engine: "turbo" }))).status).toBe(400);
    expect(((await (await app.request("/api/routing-engine")).json()) as { engine: string }).engine).toBe("classic");
  });
});
