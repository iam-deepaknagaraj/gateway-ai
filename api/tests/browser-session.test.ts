import { beforeAll, describe, expect, it } from "vitest";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "66".repeat(32);
process.env.AUTH_DISABLED = "0";

let app: typeof import("../src/app.js").app;
let token = "";
let cookie = "";
const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers });
const typed = { "sec-fetch-site": "none", "sec-fetch-mode": "navigate" };

beforeAll(async () => {
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  const r = await app.request("/api/auth/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "admin", password: "correct horse" }) });
  token = (await r.json()).token;
  const me = await get("/api/auth/me", { authorization: `Bearer ${token}` });
  const set = me.headers.get("set-cookie")!;
  expect(set).toMatch(/HttpOnly/i);
  expect(set).toMatch(/Path=\/v1/);
  cookie = set.split(";")[0];
});

describe("/v1 with the admin sign-in", () => {
  it("opens in the signed-in browser and with the session token", async () => {
    expect((await get("/v1", { cookie, ...typed })).status).toBe(200);
    expect((await get("/v1/models", { cookie, ...typed })).status).toBe(200);
    expect((await get("/v1/models", { authorization: `Bearer ${token}` })).status).toBe(200);
  });

  it("refuses strangers, other sites, and the cookie used anywhere else", async () => {
    expect((await get("/v1/models", typed)).status).toBe(401);
    expect((await get("/v1/models", { cookie })).status).toBe(401); // not from a browser
    expect((await get("/v1/models", { cookie, "sec-fetch-site": "same-site", "sec-fetch-mode": "cors" })).status).toBe(401);
    const post = await app.request("/v1/chat/completions", { method: "POST", headers: { cookie, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" }, body: "{}" });
    expect(post.status).toBe(401);
    expect((await get("/api/keys", { cookie, ...typed })).status).toBe(401);
    expect((await get("/api/keys", { authorization: `Bearer ${cookie.split("=")[1]}` })).status).toBe(401);
  });

  it("stops working after sign-out", async () => {
    await app.request("/api/auth/logout", { method: "POST", headers: { authorization: `Bearer ${token}` } });
    expect((await get("/v1/models", { cookie, ...typed })).status).toBe(401);
    expect((await get("/v1/models", { authorization: `Bearer ${token}` })).status).toBe(401);
  });
});
