import { defineConfig } from "vitest/config";

// Most suites exercise the admin API directly, so the login is off by default; auth.test.ts / hardening.test.ts turn it on.
// PGLITE_DIR is set here so that no test can ever open the real database in ./data.
// ROUTING_ENGINE=classic keeps the older suites on the engine they were written for; routing-engine.test.ts checks the real default.
// PGlite (WASM Postgres) start-up is slow when several suites boot in parallel, hence the generous hook timeout.
export default defineConfig({ test: { env: { AUTH_DISABLED: "1", AUTO_ROUTES_ON_ADD: "0", PGLITE_DIR: "memory://", ROUTING_ENGINE: "classic" }, hookTimeout: 90_000, testTimeout: 30_000 } });
