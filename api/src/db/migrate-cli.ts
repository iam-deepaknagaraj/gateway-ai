import "../env.js";
import { closeDb } from "./client.js";
import { migrateDb } from "./migrate.js";

// `npm run db:migrate`: apply pending migrations and exit (the server also does this on startup).
const r = await migrateDb();
console.log(`Migrations up to date (${r.count} file(s)) from ${r.dir}`);
await closeDb();
