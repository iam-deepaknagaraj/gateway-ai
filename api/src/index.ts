import { seedCatalog } from "./gateway/catalog-seed.js";
import { sendNewAlerts } from "./gateway/alerts.js";
import { startCatalogJob } from "./gateway/catalog-sync.js";
import { pruneQuotaLedger } from "./gateway/quota-store.js";
import { startEngineJobs } from "./gateway/engine/background.js";
import "./env.js"; // must be first
import { existsSync, rmSync } from "node:fs";
import { serve } from "@hono/node-server";
import { closeDb } from "./db/client.js";
import { fixKeylessProviders, removeKeylessProviders, addKeylessProviders, pruneLogs, restoreNonChatModels, unsyncedKeylessAccounts } from "./db/maintenance.js";
import { migrateDb } from "./db/migrate.js";
import { writeDailyBackup } from "./lib/backup.js";
import { syncAllAutoAccounts } from "./gateway/model-sync.js";
import { checkAllAccounts } from "./gateway/model-check.js";
import { autoRoutesTick, kickAutoRoutes } from "./gateway/auto-routes.js";
import { syncAccountModels } from "./gateway/model-sync.js";
import { loadCatalog } from "./providers/free-limits.js";
import { checkAgents } from "./gateway/agent-check.js";
import { app } from "./app.js";
import { loadGlobalProxy } from "./lib/egress.js";
import { adminTokenProblem, isLoopback } from "./lib/admin-auth.js";
import { findUiDist, mountUi } from "./ui.js";
import { findUiSource, serveWithLiveUi } from "./dev-ui.js";
import { startHttps } from "./lib/https.js";

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";
const retentionDays = Number(process.env.LOG_RETENTION_DAYS ?? 30);

// The admin API can read/modify provider keys. Never expose it to a network without a token.
if (!isLoopback(host) && !process.env.ADMIN_TOKEN && process.env.ALLOW_INSECURE_ADMIN !== "1") {
  console.error(
    `Refusing to listen on ${host} without ADMIN_TOKEN: anyone on your network could create the first admin account.\n` +
      `Set ADMIN_TOKEN (recommended), or ALLOW_INSECURE_ADMIN=1 if the network is fully trusted.`,
  );
  process.exit(1);
}
const weakToken = adminTokenProblem(process.env, host);
if (weakToken) {
  console.error(weakToken);
  process.exit(1);
}

await migrateDb();
await loadCatalog().catch(() => undefined);
await fixKeylessProviders();
const removed = await removeKeylessProviders();
if (removed) console.log(`removed ${removed} provider(s) with no key`);
const added = await addKeylessProviders();
if (added.length) console.log(`added ${added.length} providers that need no key (switch them on or off under Keys)`);
// fetch the models of every key-less provider that has none yet (the new ones, and any that was down when added), then test them in the background
void (async () => {
  const todo = await unsyncedKeylessAccounts(); // only the ones that are switched on
  for (const id of todo) await syncAccountModels(id).catch(() => undefined);
  if (todo.length) kickAutoRoutes(todo[todo.length - 1]!);
})();
await restoreNonChatModels();
await loadGlobalProxy().catch(() => null);
await seedCatalog().catch((e) => console.error("catalog seed failed", e));
startCatalogJob();

// `--ui` (npm run dev) compiles the interface live on this same port. Only on this computer: it serves source files.
const liveUi = process.argv.includes("--ui") && isLoopback(host) ? findUiSource() : null;
const ui = liveUi ?? findUiDist();
if (ui && !liveUi) mountUi(app, ui);

const server = liveUi ? await serveWithLiveUi(app.fetch, liveUi, port, host) : serve({ fetch: app.fetch, port, hostname: host });

const prune = async () => {
  try {
    await pruneQuotaLedger().catch(() => 0);
    const n = await pruneLogs(retentionDays);
    if (n) console.log(`Pruned ${n} usage log(s) older than ${retentionDays} days`);
  } catch (e) {
    console.error("log pruning failed", e);
  }
};
void prune();
const timer = setInterval(prune, 6 * 3600_000);
timer.unref();

// Keep every auto-sync account's model list current (new models appear, retired ones are flagged).
const syncMinutes = Number(process.env.MODEL_SYNC_MINUTES ?? 30);
if (syncMinutes > 0) {
  const first = setTimeout(() => void syncAllAutoAccounts(true), 15_000);
  first.unref();
  const syncTimer = setInterval(() => void syncAllAutoAccounts(true), syncMinutes * 60_000);
  syncTimer.unref();
}

// A few route models at a time are tested for coding-agent work (untested ones, then weekly). AGENT_CHECK_MINUTES=0 turns it off.
const agentMinutes = Number(process.env.AGENT_CHECK_MINUTES ?? 60);
if (agentMinutes > 0) {
  const run = () => void checkAgents({ onlyDue: true, limit: 5 }).catch(() => {});
  setTimeout(run, 120_000).unref();
  setInterval(run, agentMinutes * 60_000).unref();
}

// Periodically test the models of accounts with auto-check on and switch off the ones that fail.
const checkMinutes = Number(process.env.MODEL_CHECK_MINUTES ?? 60);
if (checkMinutes > 0) {
  const checkTimer = setInterval(() => void checkAllAccounts({ apply: true, onlyAuto: true }).catch(() => {}), checkMinutes * 60_000);
  checkTimer.unref();
}

// Adaptive engine upkeep: degraded-mode health reading and the early-recovery probe for resting keys.
startEngineJobs();
setInterval(() => void sendNewAlerts().catch((e) => console.warn("alert webhook failed:", e instanceof Error ? e.message : e)), 5 * 60_000).unref();

// "Automatic routes": notice new or failing models and rebuild the routes it owns. Does nothing unless switched on.
const autoMinutes = Number(process.env.AUTO_ROUTES_MINUTES ?? 1);
if (autoMinutes > 0) {
  const autoTimer = setInterval(() => void autoRoutesTick().catch((e) => console.warn("automatic routes failed:", e instanceof Error ? e.message : e)), autoMinutes * 60_000);
  autoTimer.unref();
}

// A copy of the settings (providers, accounts, routes, keys) one a day, for the last 7 days. BACKUP_KEEP=0 turns it off.
const backupKeep = Number(process.env.BACKUP_KEEP ?? 7);
if (backupKeep > 0) {
  const daily = () => void writeDailyBackup(backupKeep).catch((e) => console.warn("backup failed:", e instanceof Error ? e.message : e));
  const firstBackup = setTimeout(daily, 60_000);
  firstBackup.unref();
  // looked at hourly, so a new day gets its copy however long the server has been running
  const backupTimer = setInterval(daily, 3600_000);
  backupTimer.unref();
}

const shownHost = host === "0.0.0.0" || host === "::" ? "localhost" : host;
// the `gateway-ai` command prints its own start screen (bin/banner.mjs)
if (!process.env.GATEWAY_CLI) {
  console.log(`ai-routes listening on http://${shownHost}:${port}`);
  console.log(`  gateway : http://${shownHost}:${port}/v1`);
  console.log(`  admin UI: ${ui ? `http://${shownHost}:${port}/${liveUi ? " (live, reloads as you edit)" : ""}` : "not built (run `npm run build` in ui/, or use the Vite dev server)"}`);
  console.log(`  admin login: ${process.env.AUTH_DISABLED === "1" ? "DISABLED (AUTH_DISABLED=1)" : "enabled"}${process.env.ADMIN_TOKEN ? ", ADMIN_TOKEN set" : ""}`);
  // inside a container these are the container's own addresses; the computer reaches it on the port given to -p
  if (existsSync("/.dockerenv")) console.log(`  in Docker: open the port you published, e.g. -p 3001:${port} is http://localhost:3001/`);
}

const secure = startHttps(app);

// Close cleanly so PGlite flushes its on-disk files.
let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`\n${signal} received, shutting down…`);
  const force = setTimeout(() => process.exit(1), 8000);
  force.unref();
  server.close();
  secure?.close();
  await closeDb();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
// closing the terminal window, or Ctrl+Break, must flush the database too
process.on("SIGHUP", () => void shutdown("SIGHUP"));
process.on("SIGBREAK", () => void shutdown("SIGBREAK"));

// Windows can't send a background process a polite stop, and killing it mid-write can damage the database.
// Creating this file asks the server to close the database and exit.
const stopFile = process.env.STOP_FILE ?? "./data/stop";
rmSync(stopFile, { force: true });
setInterval(() => {
  if (!existsSync(stopFile)) return;
  rmSync(stopFile, { force: true });
  void shutdown("stop file");
}, 1000).unref();
