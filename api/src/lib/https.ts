/**
 * A second, encrypted door for other devices: phones only install a web app over HTTPS. The plain address stays as it
 * is for the tools on this computer. Set TLS_CERT and TLS_KEY to certificate files the other device trusts.
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { serve } from "@hono/node-server";
import type { app as App } from "../app.js";

export function httpsSettings(env: NodeJS.ProcessEnv = process.env) {
  const { TLS_CERT: cert, TLS_KEY: key } = env;
  if (!cert && !key) return null;
  if (!cert || !key) return { error: "HTTPS needs both TLS_CERT and TLS_KEY." } as const;
  const host = env.HTTPS_HOST ?? "0.0.0.0";
  // it is there to be reached from the network, so the same rule applies as for HOST
  if (!env.ADMIN_TOKEN && env.ALLOW_INSECURE_ADMIN !== "1") return { error: "HTTPS is open to your network, so it needs ADMIN_TOKEN." } as const;
  return { cert, key, host, port: Number(env.HTTPS_PORT ?? 3443) } as const;
}

export function startHttps(app: typeof App) {
  const s = httpsSettings();
  if (!s) return null;
  if ("error" in s) {
    console.warn(`  HTTPS off: ${s.error}`);
    return null;
  }
  try {
    const server = serve({ fetch: app.fetch, port: s.port, hostname: s.host, createServer, serverOptions: { cert: readFileSync(s.cert), key: readFileSync(s.key) } });
    server.on("error", (e) => console.warn(`  HTTPS off: ${e.message}`));
    console.log(`  phones   : https://<this computer's address>:${s.port}`);
    return server;
  } catch (e) {
    console.warn(`  HTTPS off: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}
