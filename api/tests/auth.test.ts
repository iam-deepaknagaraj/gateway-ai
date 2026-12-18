import { beforeAll, describe, expect, it } from "vitest";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "66".repeat(32);
process.env.AUTH_DISABLED = "0";

let app: typeof import("../src/app.js").app;
let token = "";
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const bearer = () => ({ authorization: `Bearer ${token}` });

beforeAll(async () => {
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
});

describe("first-run setup", () => {
  it("reports setup required, then creates the first account and signs in", async () => {
    expect(await (await app.request("/api/auth/status")).json()).toMatchObject({ setupRequired: true });
    expect((await post("/api/auth/setup", { username: "ab", password: "longenough" })).status).toBe(400); // username too short
    expect((await post("/api/auth/setup", { username: "admin", password: "short" })).status).toBe(400);
    const r = await post("/api/auth/setup", { username: "Admin", password: "correct horse" });
    expect(r.status).toBe(201);
    const j = await r.json();
    expect(j.user.username).toBe("admin"); // normalised to lowercase
    expect(j.token).toMatch(/^ars_/);
    token = j.token;
    expect(await (await app.request("/api/auth/status")).json()).toMatchObject({ setupRequired: false });
  });

  it("refuses a second setup", async () => {
    expect((await post("/api/auth/setup", { username: "other", password: "another pass" })).status).toBe(409);
  });

  it("session token opens the admin API and identifies the user", async () => {
    expect((await app.request("/api/providers")).status).toBe(401);
    expect((await app.request("/api/providers", { headers: bearer() })).status).toBe(200);
    expect(await (await app.request("/api/auth/me", { headers: bearer() })).json()).toMatchObject({ username: "admin" });
  });
});

describe("login", () => {
  it("rejects wrong credentials with the same message for unknown user and wrong password", async () => {
    const a = await post("/api/auth/login", { username: "admin", password: "nope nope" });
    const b = await post("/api/auth/login", { username: "ghost", password: "nope nope" });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect((await a.json()).error.message).toBe((await b.json()).error.message);
  });

  it("accepts the right password and logout revokes the session", async () => {
    const r = await post("/api/auth/login", { username: "ADMIN", password: "correct horse" });
    expect(r.status).toBe(200);
    const t = (await r.json()).token as string;
    const h = { authorization: `Bearer ${t}` };
    expect((await app.request("/api/providers", { headers: h })).status).toBe(200);
    expect((await app.request("/api/auth/logout", { method: "POST", headers: h })).status).toBe(204);
    expect((await app.request("/api/providers", { headers: h })).status).toBe(401);
  });

  it("locks out after repeated failures", async () => {
    const { resetThrottle } = await import("../src/routes/auth.js");
    resetThrottle();
    for (let i = 0; i < 5; i++) await post("/api/auth/login", { username: "admin", password: "bad bad bad" });
    const locked = await post("/api/auth/login", { username: "admin", password: "correct horse" });
    expect(locked.status).toBe(429);
    resetThrottle();
    expect((await post("/api/auth/login", { username: "admin", password: "correct horse" })).status).toBe(200);
  });
});

describe("accounts", () => {
  it("creates another user, rejects duplicates, and that user can sign in", async () => {
    const r = await post("/api/users", { username: "sam", password: "sams password" }, bearer());
    expect(r.status).toBe(201);
    expect((await post("/api/users", { username: "sam", password: "sams password" }, bearer())).status).toBe(409);
    expect((await post("/api/auth/login", { username: "sam", password: "sams password" })).status).toBe(200);
    const list = await (await app.request("/api/users", { headers: bearer() })).json();
    expect(list.map((u: { username: string }) => u.username)).toEqual(["admin", "sam"]);
    expect(JSON.stringify(list)).not.toContain("scrypt");
  });

  it("requires sign-in to manage users", async () => {
    expect((await post("/api/users", { username: "evil", password: "evil password" })).status).toBe(401);
  });

  it("changes password (wrong current is refused) and signs out other sessions", async () => {
    const other = (await (await post("/api/auth/login", { username: "admin", password: "correct horse" })).json()).token as string;
    expect((await post("/api/users/me/password", { currentPassword: "wrong", newPassword: "brand new pass" }, bearer())).status).toBe(403);
    expect((await post("/api/users/me/password", { currentPassword: "correct horse", newPassword: "brand new pass" }, bearer())).status).toBe(204);
    expect((await app.request("/api/providers", { headers: { authorization: `Bearer ${other}` } })).status).toBe(401);
    expect((await app.request("/api/providers", { headers: bearer() })).status).toBe(200);
    expect((await post("/api/auth/login", { username: "admin", password: "brand new pass" })).status).toBe(200);
  });

  it("can't delete yourself or the last account, but can delete another", async () => {
    const list = await (await app.request("/api/users", { headers: bearer() })).json();
    const me = list.find((u: { username: string }) => u.username === "admin").id;
    const sam = list.find((u: { username: string }) => u.username === "sam").id;
    expect((await app.request(`/api/users/${me}`, { method: "DELETE", headers: bearer() })).status).toBe(400);
    expect((await app.request(`/api/users/${sam}`, { method: "DELETE", headers: bearer() })).status).toBe(204);
  });
});

describe("setup token", () => {
  it("with ADMIN_TOKEN set, setup needs it (only matters while no users exist)", async () => {
    const { db } = await import("../src/db/client.js");
    const { users } = await import("../src/db/schema.js");
    await db.delete(users);
    process.env.ADMIN_TOKEN = "setup-secret";
    try {
      expect((await post("/api/auth/setup", { username: "owner", password: "owner password" })).status).toBe(403);
      expect((await post("/api/auth/setup", { username: "owner", password: "owner password", setupToken: "setup-secret" })).status).toBe(201);
    } finally {
      delete process.env.ADMIN_TOKEN;
    }
  });
});
