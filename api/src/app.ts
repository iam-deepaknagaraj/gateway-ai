import { features } from "./routes/admin-features.js";
import { quality } from "./routes/admin-quality.js";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { adminAuth, type AuthEnv } from "./lib/admin-auth.js";
import { getSecurity } from "./lib/app-settings.js";
import { auditTrail } from "./lib/audit.js";
import { VERSION } from "./lib/version.js";
import { clientIp, ipMatches, isLocalIp } from "./lib/net.js";
import { admin } from "./routes/admin.js";
import { mcp } from "./routes/mcp.js";
import { gemini, ollama } from "./routes/compat-apis.js";
import { authRoutes, userRoutes } from "./routes/auth.js";
import { v1 } from "./routes/v1.js";
import { docs } from "./routes/docs.js";
import { serverLog } from "./lib/server-log.js";

const MAX_BODY = 25 * 1024 * 1024; // room for base64 images

export const app = new Hono<AuthEnv>();

app.use(
  "*",
  cors({
    origin: async (origin) => (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) || (await getSecurity()).corsOrigins.includes(origin) ? origin : null),
    credentials: true, // the admin UI on another port receives the /v1 sign-in cookie
    exposeHeaders: ["x-ai-routes-account", "x-ai-routes-fallbacks", "x-ai-routes-provider", "x-ai-routes-model", "x-ai-routes-account-label", "x-ai-routes-merged", "x-ai-routes-cache"],
  }),
);
app.use(
  "/v1/*",
  bodyLimit({
    maxSize: MAX_BODY,
    onError: (c) => c.json({ error: { message: "Request body too large (max 25 MB)", type: "invalid_request_error" } }, 413),
  }),
);
app.use(
  "/api/playground/*",
  bodyLimit({
    maxSize: MAX_BODY,
    onError: (c) => c.json({ error: { message: "Request body too large (max 25 MB)", type: "invalid_request_error" } }, 413),
  }),
);
// Optional allow-lists from the Settings page. This computer's own address is always allowed.
const ipGuard = (list: "adminAllowIps" | "gatewayAllowIps"): import("hono").MiddlewareHandler => async (c, next) => {
  const allow = (await getSecurity())[list];
  const ip = clientIp(c);
  if (allow.length && !isLocalIp(ip) && !ipMatches(ip, allow)) return c.json({ error: { message: "This address is not allowed", type: "permission_error" } }, 403);
  return next();
};
app.use("/v1/*", ipGuard("gatewayAllowIps"));
app.use("/api/*", ipGuard("adminAllowIps"), auditTrail, adminAuth);

app.get("/health", (c) => c.json({ ok: true, name: "ai-routes", version: VERSION }));
app.post("/mcp", ipGuard("gatewayAllowIps"), mcp);
app.on(["GET", "DELETE"], "/mcp", (c) => c.body(null, 405)); // no server-sent stream or session to end
app.route("/v1", docs); // /v1/docs and /v1/openapi.json need no key, so they sit before the key check of the rest
app.route("/v1", v1);
for (const path of ["/v1beta/*", "/ollama/*"]) app.use(path, bodyLimit({ maxSize: MAX_BODY }), ipGuard("gatewayAllowIps"));
app.route("/v1beta", gemini);
app.route("/ollama", ollama);
app.route("/api/auth", authRoutes);
app.route("/api/users", userRoutes);
app.route("/api", admin);
app.route("/api", quality);
app.route("/api", features);

app.onError((err, c) => {
  console.error(`[error] ${c.req.method} ${c.req.path.replace(/ar-[A-Za-z0-9_-]+/, "ar-***")}:`, err); // a key may be in the path
  void serverLog({ level: "error", source: "http", event: "unhandled", message: `${c.req.method} ${c.req.path} failed: ${err instanceof Error ? err.message : String(err)}` });
  return c.json({ error: { message: "Internal server error", type: "server_error" } }, 500);
});
app.notFound((c) => c.json({ error: { message: `Not found: ${c.req.method} ${c.req.path}`, type: "invalid_request_error" } }, 404));
