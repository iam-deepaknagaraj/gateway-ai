import { beforeAll, describe, expect, it } from "vitest";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "12".repeat(32);

let app: typeof import("../src/app.js").app;
let key = "";
const j = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  await (await import("../src/db/migrate.js")).migrateDb();
  app = (await import("./support/routes-shim.js")).withRoutes((await import("../src/app.js")).app);
  const p = await (await app.request("/api/providers", j({ name: "Host", baseUrl: "http://127.0.0.1:1/v1" }))).json();
  const a = await (await app.request("/api/accounts", j({ providerId: p.id, label: "k", apiKey: "k" }))).json();
  const { db } = await import("../src/db/client.js");
  const { accountModels } = await import("../src/db/schema.js");
  await db.insert(accountModels).values(["alpha", "beta", "gamma"].map((model) => ({ accountId: a.id, model, free: true, available: true, enabled: true, testStatus: "ok" })) as never);
  const rr = await app.request("/api/routes", j({ alias: "mine", strategy: "priority", targets: [{ providerId: p.id, upstreamModel: "alpha" }] }));
  if (rr.status !== 201) throw new Error("route " + rr.status + await rr.text());
  key = (await (await app.request("/api/keys", j({ name: "c" }))).json()).key;
});

const list = async (claude: boolean) => {
  const r = await app.request("/v1/models", { headers: { authorization: `Bearer ${key}`, ...(claude ? { "anthropic-version": "2023-06-01" } : {}) } });
  return ((await r.json()) as { data: { id: string }[] }).data.map((m) => m.id);
};

describe("model list for a Claude app", () => {
  it("shows every switched-on model, not only the routes", async () => {
    const ids = await list(true);
    for (const m of ["alpha", "beta", "gamma"]) expect(ids).toContain(`claude-host-${m}`);
    expect(ids.every((i) => i.startsWith("claude-"))).toBe(true);
  });
  it("other clients still get the short route list", async () => {
    expect((await list(false)).some((i) => i.startsWith("Host/"))).toBe(false);
  });
  it("a key limited to auto:smart and auto:fast lists them, and the Claude name works back", async () => {
    const k = await (await app.request("/api/keys", j({ name: "lim", allowedModels: ["auto", "auto:smart", "auto:fast"] }))).json();
    const r = await app.request("/v1/models", { headers: { authorization: `Bearer ${k.key}`, "anthropic-version": "2023-06-01" } });
    const ids = ((await r.json()) as { data: { id: string }[] }).data.map((m) => m.id);
    expect(ids).toEqual(expect.arrayContaining(["claude-auto", "claude-auto-smart", "claude-auto-fast"]));
  });
  it("every id given to a Claude app is safe: claude- then letters, digits, dots and dashes", async () => {
    for (const id of await list(true)) expect(id).toMatch(/^claude-[a-z0-9.-]+$/);
  });
  it("a Claude-safe id is turned back into the real name", async () => {
    const { claudeId } = await import("../src/routes/v1.js");
    expect(claudeId("auto:smart")).toBe("claude-auto-smart");
    expect(claudeId("Groq/llama-3.3-70b")).toBe("claude-groq-llama-3.3-70b");
  });
});
