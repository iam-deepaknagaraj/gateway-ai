import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { client, db } from "./client.js";

/** Find ./drizzle whether we run from src/db (tsx), dist (bundled) or a Docker image. */
export function findMigrationsDir(): string {
  if (process.env.MIGRATIONS_DIR) return process.env.MIGRATIONS_DIR;
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++, dir = dirname(dir)) {
    const candidate = join(dir, "drizzle");
    if (existsSync(join(candidate, "meta", "_journal.json"))) return candidate;
  }
  throw new Error("Could not find the drizzle migrations folder (set MIGRATIONS_DIR)");
}

/**
 * Databases created before migrations existed already contain the 0000 schema but have no history table.
 * Record 0000 as applied so the migrator doesn't try to re-create the tables; later migrations still run.
 */
async function baselineLegacyDb(c: PGlite, dir: string) {
  const { rows } = await c.query<{ legacy: boolean }>(
    `select (to_regclass('public.providers') is not null and to_regclass('drizzle.__drizzle_migrations') is null) as legacy`,
  );
  if (!rows[0]?.legacy) return false;
  const journal = JSON.parse(readFileSync(join(dir, "meta", "_journal.json"), "utf8")) as { entries: { tag: string; when: number }[] };
  const first = journal.entries[0];
  const sql = readFileSync(join(dir, `${first.tag}.sql`), "utf8");
  await c.exec(`
    CREATE SCHEMA IF NOT EXISTS drizzle;
    CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint);`);
  await c.query(`insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, $2)`, [
    createHash("sha256").update(sql).digest("hex"),
    first.when,
  ]);
  return true;
}

export async function runMigrations(c: PGlite, d: PgliteDatabase<Record<string, unknown>>) {
  const dir = findMigrationsDir();
  const baselined = await baselineLegacyDb(c, dir);
  if (baselined) console.log("Adopted existing database into Drizzle migrations");
  await migrate(d, { migrationsFolder: dir });
  return { dir, count: readdirSync(dir).filter((f) => f.endsWith(".sql")).length, baselined };
}

export const migrateDb = () => runMigrations(client, db as unknown as PgliteDatabase<Record<string, unknown>>);
