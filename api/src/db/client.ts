import { mkdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "./schema.js";

const dataDir = process.env.PGLITE_DIR ?? "./data/pglite";
if (!dataDir.startsWith("memory://")) mkdirSync(dataDir, { recursive: true });

export const client = new PGlite(dataDir);
export const db = drizzle(client, { schema });

/** Flush and close PGlite. Call on shutdown so the on-disk database is left consistent. */
export async function closeDb() {
  if (!client.closed) await client.close();
}
