import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getTableColumns, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { db } from "../db/client.js";
import { accountModels, accounts, gatewayKeys, providers, routeTargets, routes } from "../db/schema.js";

/** Settings tables, in the order they must be inserted (parents first). Usage logs and admin logins are not part of a backup. */
const TABLES = { providers, accounts, accountModels, routes, routeTargets, gatewayKeys } as const;
const ORDER = ["providers", "accounts", "accountModels", "routes", "routeTargets", "gatewayKeys"] as const;
const SQL_NAME: Record<(typeof ORDER)[number], string> = { providers: "providers", accounts: "accounts", accountModels: "account_models", routes: "routes", routeTargets: "route_targets", gatewayKeys: "gateway_keys" };

export interface Backup {
  app: "ai-routes";
  version: 1;
  createdAt: string;
  note: string;
  data: Record<(typeof ORDER)[number], Record<string, unknown>[]>;
}

export async function buildBackup(): Promise<Backup> {
  const data = {} as Backup["data"];
  for (const name of ORDER) data[name] = (await db.select().from(TABLES[name] as PgTable)) as Record<string, unknown>[];
  return {
    app: "ai-routes",
    version: 1,
    createdAt: new Date().toISOString(),
    note: "API keys are stored encrypted. To use this file on another machine, copy data/master.key (or the MASTER_KEY value) too, otherwise the keys cannot be read.",
    data,
  };
}

/** JSON turns Dates into strings; turn them back using the column types. */
function revive(table: PgTable, row: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [key, col] of Object.entries(getTableColumns(table))) {
    const v = row[key];
    out[key] = v == null ? null : col.dataType === "date" && typeof v === "string" ? new Date(v) : v;
  }
  return out;
}

export function validateBackup(x: unknown): asserts x is Backup {
  const b = x as Partial<Backup> | null;
  if (!b || b.app !== "ai-routes" || b.version !== 1 || typeof b.data !== "object" || !b.data) throw new Error("This is not an ai-routes backup file");
  for (const name of ORDER) if (!Array.isArray(b.data[name])) throw new Error(`The backup is missing "${name}"`);
}

/** Replace all providers, accounts, models, routes and gateway keys with the ones in the backup (one transaction). */
export async function restoreBackup(b: Backup) {
  await db.transaction(async (tx) => {
    for (const name of [...ORDER].reverse()) await tx.delete(TABLES[name] as PgTable);
    for (const name of ORDER) {
      const rows = b.data[name].map((r) => revive(TABLES[name] as PgTable, r));
      for (let i = 0; i < rows.length; i += 500) await tx.insert(TABLES[name] as PgTable).values(rows.slice(i, i + 500));
    }
    for (const name of ORDER) {
      const t = SQL_NAME[name];
      await tx.execute(sql.raw(`select setval(pg_get_serial_sequence('${t}','id'), coalesce((select max(id) from ${t}),1), (select count(*) > 0 from ${t}))`));
    }
  });
  return Object.fromEntries(ORDER.map((n) => [n, b.data[n].length]));
}

/* ───────── scheduled copies on disk ───────── */

export const backupDir = () => process.env.BACKUP_DIR ?? "./data/backups";

export async function writeBackupFile(keep = Number(process.env.BACKUP_KEEP ?? 7)) {
  const dir = backupDir();
  mkdirSync(dir, { recursive: true });
  const name = `ai-routes-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  writeFileSync(join(dir, name), JSON.stringify(await buildBackup()));
  prune(Math.max(keep, 1));
  return name;
}

const dayOf = (iso: string) => new Date(iso).toLocaleDateString("sv-SE"); // local yyyy-mm-dd

/**
 * One copy for each of the last `keep` days that have one. The latest day keeps all of its copies, so one saved by hand
 * before a risky change isn't lost to the next one; earlier days keep only their newest.
 */
function prune(keep: number) {
  const days: string[] = [];
  for (const f of listBackups()) {
    const day = dayOf(f.createdAt); // newest first
    const seen = days.includes(day);
    if (!seen) days.push(day);
    if (days.indexOf(day) >= keep || (seen && day !== days[0])) unlinkSync(join(backupDir(), f.name));
  }
}

/** The scheduled copy: nothing to do if today already has one, so restarting the server doesn't add more. */
export async function writeDailyBackup(keep?: number) {
  const latest = listBackups()[0];
  if (latest && dayOf(latest.createdAt) === dayOf(new Date().toISOString())) return null;
  return writeBackupFile(keep);
}

export function listBackups(): { name: string; size: number; createdAt: string }[] {
  try {
    return readdirSync(backupDir())
      .filter((f) => /^ai-routes-.*\.json$/.test(f))
      .map((name) => {
        const st = statSync(join(backupDir(), name));
        return { name, size: st.size, createdAt: st.mtime.toISOString() };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  }
}

export const readBackupFile = (name: string) => (/^ai-routes-[\w.-]+\.json$/.test(name) ? readFileSync(join(backupDir(), name), "utf8") : null);
