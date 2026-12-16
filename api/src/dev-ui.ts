/**
 * Development on one port: the API, and the interface compiled live by Vite (with hot reload), from one server.
 * `npm run dev` uses this. The built app does the same with the files in ui/dist (see ui.ts).
 */
import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getRequestListener } from "@hono/node-server";

/** Paths the API answers. Everything else belongs to the interface. */
const API_PATHS = ["/api", "/v1", "/v1beta", "/ollama", "/mcp", "/health"];
export const isApiPath = (url: string) => {
  const path = url.split("?")[0] ?? "";
  return API_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
};

/** The interface's source folder next to this one, if its packages are installed. */
export function findUiSource(): string | null {
  const dir = resolve(dirname(fileURLToPath(import.meta.url)), "../../ui");
  return existsSync(join(dir, "node_modules", "vite")) && existsSync(join(dir, "vite.config.ts")) ? dir : null;
}

export async function serveWithLiveUi(fetch: (request: Request) => Response | Promise<Response>, uiDir: string, port: number, host: string): Promise<Server> {
  // Vite comes from the interface's own packages: the two projects stay independent
  const vitePath = pathToFileURL(join(uiDir, "node_modules/vite/dist/node/index.js")).href;
  const { createServer: createVite } = await import(vitePath);
  const api = getRequestListener(fetch);
  const server = createServer();
  const vite = await createVite({
    root: uiDir,
    configFile: join(uiDir, "vite.config.ts"),
    appType: "spa",
    server: { middlewareMode: true, hmr: { server } }, // hot reload shares the port too
    define: { "import.meta.env.VITE_API_URL": '""' }, // the API is on the same address
  });
  server.on("request", (req, res) => (isApiPath(req.url ?? "/") ? void api(req, res) : vite.middlewares(req, res)));
  server.listen(port, host);
  return server;
}
