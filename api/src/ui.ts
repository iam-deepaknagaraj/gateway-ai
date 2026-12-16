import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Hono } from "hono";

/** Locate the built admin UI: UI_DIST env, ../ui/dist next to the api folder, or ./public (Docker). */
export function findUiDist(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [process.env.UI_DIST, resolve(here, "../../ui/dist"), resolve(here, "../public"), resolve(here, "../../public")];
  for (const c of candidates) if (c && existsSync(join(c, "index.html"))) return resolve(c);
  return null;
}

/** Serve the built UI (and SPA fallback) from the same process, so `npm start` is the whole app. */
export function mountUi(app: Hono<any>, dist: string) {
  // the page itself is always asked for again, so a browser never shows the previous build from its cache
  app.use("*", serveStatic({ root: relative(process.cwd(), dist) || ".", onFound: (path, c) => void (path.endsWith(".html") && c.header("cache-control", "no-cache")) }));
  app.get("*", (c) => {
    if (c.req.path.startsWith("/api") || c.req.path.startsWith("/v1")) return c.notFound();
    c.header("cache-control", "no-cache");
    return c.html(readFileSync(join(dist, "index.html"), "utf8")); // read per request: a UI rebuild needs no restart
  });
}
