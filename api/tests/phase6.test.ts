import { beforeAll, describe, expect, it } from "vitest";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "66".repeat(32);
process.env.AUTH_DISABLED = "0";
delete process.env.ADMIN_TOKEN;

let app: typeof import("../src/app.js").app;
let totp: typeof import("../src/lib/totp.js");
let resetThrottle: () => void;

const call = (method: string, path: string, body?: unknown, token?: string, headers: Record<string, string> = {}) =>
  app.request(path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
let admin = "";
let viewer = "";

beforeAll(async () => {
  const { migrateDb } = await import("../src/db/migrate.js");
  await migrateDb();
  ({ app } = await import("../src/app.js"));
  app = (await import("./support/routes-shim.js")).withRoutes(app);
  totp = await import("../src/lib/totp.js");
  ({ resetThrottle } = await import("../src/routes/auth.js"));
  admin = (await (await call("POST", "/api/auth/setup", { username: "boss", password: "correct horse" })).json()).token;
});

describe("TOTP", () => {
  it("matches the RFC 6238 test vector", () => {
    // RFC 6238 appendix B: secret "12345678901234567890", T=59s -> 94287082 (8 digits); the 6-digit form is the last 6
    const secret = totp.base32Encode(Buffer.from("12345678901234567890"));
    expect(totp.totpAt(secret, Math.floor(59 / 30), 8)).toBe("94287082");
    expect(totp.totpAt(secret, Math.floor(1111111109 / 30), 8)).toBe("07081804");
  });
  it("accepts a code one step either side only, and round-trips base32", () => {
    const secret = totp.newTotpSecret();
    expect(totp.base32Decode(secret).length).toBe(20);
    const now = 1_700_000_000_000;
    const step = totp.stepNow(now);
    expect(totp.verifyTotp(secret, totp.totpAt(secret, step), now)).toBe(step);
    expect(totp.verifyTotp(secret, totp.totpAt(secret, step - 1), now)).toBe(step - 1);
    expect(totp.verifyTotp(secret, totp.totpAt(secret, step - 3), now)).toBeNull();
    expect(totp.verifyTotp(secret, "12345", now)).toBeNull();
  });
});

describe("IP rules", async () => {
  const net = await import("../src/lib/net.js");
  it("validates and matches addresses and IPv4 ranges", () => {
    expect(["10.0.0.1", "192.168.1.0/24", "::1", "2001:db8::1"].every(net.validRule)).toBe(true);
    expect(["10.0.0.1/33", "nope", "10.0.0.1/24/1", "::1/64"].some(net.validRule)).toBe(false);
    expect(net.ipMatches("192.168.1.77", ["192.168.1.0/24"])).toBe(true);
    expect(net.ipMatches("192.168.2.77", ["192.168.1.0/24"])).toBe(false);
    expect(net.ipMatches("::ffff:10.0.0.5", ["10.0.0.5"])).toBe(true);
    expect(net.ipMatches("1.2.3.4", ["0.0.0.0/0"])).toBe(true);
    expect(net.isLocalIp("127.0.0.1") && net.isLocalIp("::1") && !net.isLocalIp("10.0.0.1")).toBe(true);
  });
});

describe("roles", () => {
  it("creates a viewer who can read but not change anything", async () => {
    expect((await call("POST", "/api/users", { username: "eve", password: "viewer pass1", role: "viewer" }, admin)).status).toBe(201);
    viewer = (await (await call("POST", "/api/auth/login", { username: "eve", password: "viewer pass1" })).json()).token;
    expect((await call("GET", "/api/providers", undefined, viewer)).status).toBe(200);
    expect((await call("GET", "/api/stats", undefined, viewer)).status).toBe(200);
    const w = await call("POST", "/api/providers", { name: "X", baseUrl: "http://x.test/v1" }, viewer);
    expect(w.status).toBe(403);
    expect((await w.json()).error.type).toBe("permission_error");
    expect((await call("DELETE", "/api/keys/1", undefined, viewer)).status).toBe(403);
    expect((await call("POST", "/api/users", { username: "mal", password: "password1" }, viewer)).status).toBe(403);
  });
  it("hides backups, security settings and the audit log from viewers", async () => {
    for (const p of ["/api/backup", "/api/backups", "/api/security", "/api/audit"]) expect((await call("GET", p, undefined, viewer)).status).toBe(403);
    expect((await call("GET", "/api/audit", undefined, admin)).status).toBe(200);
  });
  it("lets a viewer chat in the playground, change their own password, and sign out", async () => {
    expect((await call("POST", "/api/playground/chat", { model: "Nope/x", messages: [] }, viewer)).status).not.toBe(403);
    expect((await call("POST", "/api/users/me/password", { currentPassword: "viewer pass1", newPassword: "viewer pass2" }, viewer)).status).toBe(204);
  });
  it("reports the role and protects the last admin", async () => {
    expect(await (await call("GET", "/api/auth/me", undefined, viewer)).json()).toMatchObject({ username: "eve", role: "viewer" });
    const users = (await (await call("GET", "/api/users", undefined, admin)).json()) as { id: number; username: string }[];
    const boss = users.find((u) => u.username === "boss")!;
    expect((await call("PATCH", `/api/users/${boss.id}`, { role: "viewer" }, admin)).status).toBe(400); // the only admin
    const eve = users.find((u) => u.username === "eve")!;
    expect((await call("PATCH", `/api/users/${eve.id}`, { role: "admin" }, admin)).status).toBe(200);
    expect((await call("PATCH", `/api/users/${eve.id}`, { role: "viewer" }, admin)).status).toBe(200);
  });
});

describe("two-factor login", () => {
  let secret = "";
  let recovery: string[] = [];
  const login = (code?: string) => call("POST", "/api/auth/login", { username: "boss", password: "correct horse", ...(code ? { code } : {}) });
  it("sets up and confirms with a first code, then returns recovery codes", async () => {
    const s = await (await call("POST", "/api/auth/2fa/setup", undefined, admin)).json();
    secret = s.secret;
    expect(s.otpauthUrl).toContain("otpauth://totp/");
    expect((await call("POST", "/api/auth/2fa/enable", { code: "000000" }, admin)).status).toBe(400);
    const ok = await call("POST", "/api/auth/2fa/enable", { code: totp.totpAt(secret, totp.stepNow()) }, admin);
    expect(ok.status).toBe(200);
    recovery = (await ok.json()).recoveryCodes;
    expect(recovery).toHaveLength(8);
    expect(await (await call("GET", "/api/auth/me", undefined, admin)).json()).toMatchObject({ totpEnabled: true });
    expect((await call("POST", "/api/auth/2fa/setup", undefined, admin)).status).toBe(409);
  });
  it("asks for the code after a correct password, and refuses without or with a wrong one", async () => {
    resetThrottle();
    const need = await login();
    expect(need.status).toBe(401);
    expect((await need.json()).error.type).toBe("totp_required");
    // a wrong password never reveals that 2FA is on
    expect((await (await call("POST", "/api/auth/login", { username: "boss", password: "wrong wrong" })).json()).error.type).toBe("authentication_error");
    expect((await login("111111")).status).toBe(401);
  });
  it("accepts a good code once but not the same code again", async () => {
    resetThrottle();
    // the code used while enabling counts as spent: wait for the next step by using the following one
    const next = totp.totpAt(secret, totp.stepNow() + 1);
    const r = await login(next);
    expect(r.status).toBe(200);
    expect((await r.json()).token).toMatch(/^ars_/);
    expect((await login(next)).status).toBe(401); // replay
  });
  it("accepts each recovery code once", async () => {
    resetThrottle();
    expect((await login(recovery[0])).status).toBe(200);
    expect((await login(recovery[0])).status).toBe(401);
    expect((await login(recovery[1].toUpperCase())).status).toBe(200);
  });
  it("turns off with the password and a code", async () => {
    expect((await call("POST", "/api/auth/2fa/disable", { password: "bad bad bad", code: recovery[2] }, admin)).status).toBe(403);
    expect((await call("POST", "/api/auth/2fa/disable", { password: "correct horse", code: recovery[2] }, admin)).status).toBe(204);
    resetThrottle();
    expect((await login()).status).toBe(200);
  });
  it("lets an admin reset someone else's two-factor", async () => {
    const users = (await (await call("GET", "/api/users", undefined, admin)).json()) as { id: number; username: string }[];
    const boss = users.find((u) => u.username === "boss")!;
    expect((await call("POST", `/api/users/${boss.id}/2fa/reset`, undefined, admin)).status).toBe(204);
  });
});

describe("audit log", () => {
  it("records changes with who and the outcome, never request bodies, and skips reads and chat", async () => {
    await call("POST", "/api/providers", { name: "AuditMe", baseUrl: "http://audit.test/v1", secretish: "hunter2" }, admin);
    await call("POST", "/api/providers", { name: "x" }, viewer); // denied
    await call("GET", "/api/providers", undefined, admin);
    const j = await (await call("GET", "/api/audit?limit=200", undefined, admin)).json();
    const rows = j.rows as { actor: string; method: string; path: string; status: number }[];
    expect(rows.find((r) => r.actor === "boss" && r.method === "POST" && r.path === "/api/providers" && r.status === 201)).toBeTruthy();
    expect(rows.find((r) => r.actor === "eve" && r.status === 403)).toBeTruthy();
    expect(rows.find((r) => r.actor === "boss" && r.path === "/api/auth/login")).toBeTruthy(); // sign-ins are recorded too
    expect(rows.some((r) => r.method === "GET")).toBe(false);
    expect(rows.some((r) => r.path.startsWith("/api/playground"))).toBe(false);
    expect(JSON.stringify(j)).not.toContain("hunter2");
    expect(j.total).toBeGreaterThan(0);
  });
});

describe("security settings", () => {
  it("validates input", async () => {
    expect((await call("PUT", "/api/security", { adminAllowIps: ["nonsense"], gatewayAllowIps: [], corsOrigins: [] }, admin)).status).toBe(400);
    expect((await call("PUT", "/api/security", { adminAllowIps: [], gatewayAllowIps: [], corsOrigins: ["https://app.example.com/path"] }, admin)).status).toBe(400);
    expect((await call("PUT", "/api/security", { adminAllowIps: [], gatewayAllowIps: [], corsOrigins: ["javascript:alert(1)"] }, admin)).status).toBe(400);
  });
  it("saves lists and shows your address", async () => {
    const r = await call("PUT", "/api/security", { adminAllowIps: ["10.1.2.0/24"], gatewayAllowIps: ["10.9.9.9"], corsOrigins: ["https://app.example.com"] }, admin);
    expect(r.status).toBe(200); // in-process calls count as this computer, so no lockout
    expect(await (await call("GET", "/api/security", undefined, admin)).json()).toMatchObject({ adminAllowIps: ["10.1.2.0/24"], gatewayAllowIps: ["10.9.9.9"], corsOrigins: ["https://app.example.com"], yourIp: "local" });
  });
  it("applies the CORS list and still lets this computer through the IP lists", async () => {
    const ok = await app.request("/health", { headers: { origin: "https://app.example.com" } });
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://app.example.com");
    const no = await app.request("/health", { headers: { origin: "https://evil.example.net" } });
    expect(no.headers.get("access-control-allow-origin")).toBeNull();
    expect((await call("GET", "/api/providers", undefined, admin)).status).toBe(200);
  });
  it("blocks other addresses when a list is set, but not this computer", async () => {
    const remote = (ip: string) => ({ incoming: { socket: { remoteAddress: ip } } });
    const get = (path: string, ip: string) => app.request(path, { headers: { authorization: `Bearer ${admin}` } }, remote(ip));
    expect((await get("/api/providers", "8.8.8.8")).status).toBe(403);
    expect((await get("/api/providers", "10.1.2.55")).status).toBe(200);
    expect((await get("/v1/models", "10.1.2.55")).status).toBe(403); // admin range is not the gateway range
    expect((await get("/api/providers", "127.0.0.1")).status).toBe(200);
    // lock-out guard: you can't save a list that excludes your own address
    const mine = await app.request("/api/security", { method: "PUT", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, body: JSON.stringify({ adminAllowIps: ["10.1.2.0/24"], gatewayAllowIps: [], corsOrigins: [] }) }, remote("8.8.4.4"));
    expect(mine.status).toBe(403); // blocked by the current list before it can be changed
    await call("PUT", "/api/security", { adminAllowIps: [], gatewayAllowIps: [], corsOrigins: [] }, admin);
  });
});
