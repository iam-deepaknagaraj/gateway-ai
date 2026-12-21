import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { appSettings } from "../db/schema.js";

export type SecuritySettings = {
  adminAllowIps: string[]; // empty = anyone who can reach the server (loopback is always allowed)
  gatewayAllowIps: string[];
  corsOrigins: string[]; // extra browser origins allowed besides localhost
};
const DEFAULTS: SecuritySettings = { adminAllowIps: [], gatewayAllowIps: [], corsOrigins: [] };
const KEY = "security";

let cache: { at: number; value: SecuritySettings } | null = null;

/** Read on every request, so it is cached for a few seconds and the cache is dropped when settings change. */
export async function getSecurity(): Promise<SecuritySettings> {
  if (cache && Date.now() - cache.at < 5000) return cache.value;
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, KEY));
  let value = DEFAULTS;
  if (row) {
    try {
      value = { ...DEFAULTS, ...JSON.parse(row.value) };
    } catch {
      /* corrupt value: fall back to defaults */
    }
  }
  cache = { at: Date.now(), value };
  return value;
}

export async function setSecurity(v: SecuritySettings) {
  const value = JSON.stringify(v);
  await db.insert(appSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  cache = { at: Date.now(), value: v };
}

export type SaverSettings = { shortenToolOutput: boolean; responseCache: boolean; trimTools: boolean; dropRepeats: boolean; firstReplySeconds: number | null; selectTools: boolean; capShortTasks: boolean; summarizeOverTokens: number | null; cacheMinutes: number; cacheToDisk: boolean };
const SAVER_KEY = "saver";
const SAVER_DEFAULTS: SaverSettings = { shortenToolOutput: true, responseCache: true, trimTools: true, dropRepeats: true, firstReplySeconds: null, selectTools: false, capShortTasks: false, summarizeOverTokens: null, cacheMinutes: 10, cacheToDisk: false };
let saver: SaverSettings | null = null;

export async function getSaver(): Promise<SaverSettings> {
  if (saver) return saver;
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, SAVER_KEY));
  try {
    saver = { ...SAVER_DEFAULTS, ...(row ? JSON.parse(row.value) : {}) };
  } catch {
    saver = SAVER_DEFAULTS;
  }
  return saver!;
}

export async function setSaver(v: SaverSettings) {
  const value = JSON.stringify(v);
  await db.insert(appSettings).values({ key: SAVER_KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  saver = v;
}

/**
 * Which routing engine picks the model. `classic` is Gateway's own ranking and fallback. `bandit` is the freellmapi-style
 * engine (live reliability, quota headroom, cooldown ladder) that the redesign builds up phase by phase. Both stay available.
 */
export const ROUTING_ENGINES = ["classic", "bandit"] as const;
export type RoutingEngine = (typeof ROUTING_ENGINES)[number];
const ENGINE_KEY = "routing-engine";

/** What a server with no saved choice uses: Adaptive, unless ROUTING_ENGINE=classic says otherwise. */
const defaultEngine = (): RoutingEngine => (process.env.ROUTING_ENGINE === "classic" ? "classic" : "bandit");

export async function getRoutingEngine(): Promise<RoutingEngine> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, ENGINE_KEY));
  return ROUTING_ENGINES.includes(row?.value as RoutingEngine) ? (row!.value as RoutingEngine) : defaultEngine();
}

export async function setRoutingEngine(engine: RoutingEngine) {
  await db.insert(appSettings).values({ key: ENGINE_KEY, value: engine }).onConflictDoUpdate({ target: appSettings.key, set: { value: engine } });
}
