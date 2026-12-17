import { existsSync } from "node:fs";
import { VERSION } from "./version.js";

/**
 * Asks the npm registry for the newest published version. Only ever runs when someone presses "Check for updates":
 * Gateway makes no background calls of its own, so nothing leaves this computer unless you ask for it.
 */
export interface UpdateInfo {
  current: string;
  latest: string | null;
  newer: boolean;
  via: "docker" | "npm";
  commands: string[];
  checkedAt: string;
  error?: string;
}

const REGISTRY = "https://registry.npmjs.org/gateway-ai/latest";
const KEEP_MS = 5 * 60_000;
let last: { at: number; info: UpdateInfo } | null = null;

const parts = (v: string) => v.split(/[.-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
/** True when `a` is a higher version than `b`. */
export function isNewer(a: string, b: string): boolean {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

export const runsInDocker = () => existsSync("/.dockerenv") || process.env.RUNNING_IN_DOCKER === "1";

export function updateCommands(via: "docker" | "npm", latest: string | null): string[] {
  return via === "docker"
    ? ["docker pull thedeepaknagaraj/gateway-ai:latest", "docker rm -f gateway-ai", "docker run -d --name gateway-ai --restart unless-stopped -p 3000:3000 -e ADMIN_TOKEN=your-token -v gateway-data:/data thedeepaknagaraj/gateway-ai:latest"]
    : ["gateway-ai stop", latest ? `npm install -g gateway-ai@${latest}` : "npm update -g gateway-ai", "gateway-ai"];
}

export async function checkForUpdate(force = false): Promise<UpdateInfo> {
  if (!force && last && Date.now() - last.at < KEEP_MS) return last.info;
  const via = runsInDocker() ? "docker" : "npm";
  const base = { current: VERSION, via, checkedAt: new Date().toISOString() } as const;
  try {
    const res = await fetch(REGISTRY, { signal: AbortSignal.timeout(8000), headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`npm answered ${res.status}`);
    const latest = String(((await res.json()) as { version?: string }).version ?? "");
    if (!latest) throw new Error("npm did not say which version is newest");
    const info: UpdateInfo = { ...base, latest, newer: isNewer(latest, VERSION), commands: updateCommands(via, latest) };
    last = { at: Date.now(), info };
    return info;
  } catch (e) {
    return { ...base, latest: null, newer: false, commands: updateCommands(via, null), error: e instanceof Error ? e.message : "Could not reach npm" };
  }
}
