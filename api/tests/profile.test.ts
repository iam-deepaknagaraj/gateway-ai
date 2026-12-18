import { beforeAll, describe, expect, it } from "vitest";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "77".repeat(32);
process.env.AUTH_DISABLED = "0";

let app: typeof import("../src/app.js").app;
let admin = "";
let viewer = "";
const send = (method: string, path: string, token: string, body?: unknown, agent = "test") =>
  app.request(path, { method, headers: { "content-type": "application/json", "user-agent": agent, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const signIn = async (username: string, password: string, agent?: string) => (await (await send("POST", "/api/auth/login", "", { username, password }, agent)).json()).token as string;

beforeAll(async () => {
  await (await import("../src/db/migrate.js")).migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  admin = (await (await send("POST", "/api/auth/setup", "", { username: "boss", password: "correct horse" })).json()).token;
  await send("POST", "/api/users", admin, { username: "look", password: "only looking", role: "viewer" });
  viewer = await signIn("look", "only looking");
});

describe("own profile", () => {
  it("changes the display name and username, for viewers too", async () => {
    expect((await send("PATCH", "/api/users/me", viewer, { displayName: "  Looker ", username: "Looker" })).status).toBe(204);
    expect(await (await send("GET", "/api/auth/me", viewer)).json()).toMatchObject({ username: "looker", displayName: "Looker", role: "viewer" });
  });

  it("refuses a username that is taken", async () => {
    expect((await send("PATCH", "/api/users/me", viewer, { username: "boss" })).status).toBe(409);
  });

  it("still keeps viewers from changing other people", async () => {
    expect((await send("PATCH", "/api/users/1", viewer, { role: "viewer" })).status).toBe(403);
  });
});

describe("own sign-ins", () => {
  it("lists them with the current one marked, and ends the others only", async () => {
    const phone = await signIn("boss", "correct horse", "Phone");
    const list = (await (await send("GET", "/api/users/me/sessions", admin)).json()) as { id: number; userAgent: string; current: boolean }[];
    expect(list.map((s) => s.userAgent).sort()).toEqual(["Phone", "test"]);
    expect(list.filter((s) => s.current)).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain("tokenHash");

    // another person's sign-in id does nothing
    await send("DELETE", `/api/users/me/sessions/${list[0].id}`, viewer);
    expect((await send("GET", "/api/auth/me", phone)).status).toBe(200);

    expect((await send("DELETE", "/api/users/me/sessions", admin)).status).toBe(204);
    expect((await send("GET", "/api/auth/me", phone)).status).toBe(401);
    expect((await send("GET", "/api/auth/me", admin)).status).toBe(200);
  });
});
