import { clearCache } from "../lib/response-cache.js";
import { getSaver, setSaver } from "../lib/app-settings.js";
import { agentState, checkAgents, testAgent } from "../gateway/agent-check.js";
import { knownLimits } from "../gateway/known-limits.js";
import { catalogInfo, providerNote, updateCatalog } from "../providers/free-limits.js";
import { checkForUpdate } from "../lib/update-check.js";
import { BORROWED, resolve } from "../gateway/router.js";
import { modelRecords } from "../gateway/model-record.js";
import { limitsFor } from "../gateway/model-limits.js";
import { Hono } from "hono";
import { and, desc, eq, gte, ilike, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { db } from "../db/client.js";
import { accounts, gatewayKeys, providers, routeTargets, routes, usageLogs, accountModels, modelLimits } from "../db/schema.js";
import { decrypt, encrypt, newGatewayKey, sha256 } from "../lib/crypto.js";
import { usageFor } from "../gateway/router.js";
import { STRATEGIES } from "../gateway/strategies.js";
import { VERSION } from "../lib/version.js";
import { PRESETS } from "../providers/presets.js";
import { ADAPTER_TYPES, getAdapter } from "../providers/registry.js";
import { AUTH_METHODS, UpstreamError } from "../providers/types.js";
import { authOptionsFor, authOptionsForPreset } from "../providers/auth-options.js";
import { autoRoutesTick, kickAutoRoutes, autoStatus, rerouteAll, rerouteRoute, getAutoConfig, getAutoState, setAutoConfig } from "../gateway/auto-routes.js";
import { CATEGORIES, candidatePool, judgeOrder, suggestRoutes } from "../gateway/route-planner.js";
import { mountSecurity } from "./admin-security.js";
import { mountOps } from "./admin-ops.js";
import { usageReport } from "../gateway/usage-report.js";
import { listSessions, sessionRows } from "../gateway/sessions.js";
import { replayOn, setReplay, storedRequest } from "../gateway/replay.js";
import { monthSpend } from "../gateway/limits.js";
import { workingModels } from "../gateway/model-overview.js";
import { RANK_STRATEGIES, applyRanking, getRankStrategy, rankedModels, setModelEnabled, setRankStrategy } from "../gateway/ranking.js";
import { syncAccountModels } from "../gateway/model-sync.js";
import { applyTestResults, checkAccount, checkAllAccounts, checkState, testAccountModel } from "../gateway/model-check.js";
import { clearRouteDefaults, collectModels, handleChat, passthrough } from "./v1.js";

// NOTE: admin API is unauthenticated and meant for local use only (server binds to 127.0.0.1).
export const admin = new Hono();

/** Ask the provider for its model list with this credential. Never throws: returns what the UI needs to explain the outcome. */
async function probe(prov: { type: string; baseUrl: string; name: string }, apiKey: string, auth?: string | null) {
  const started = Date.now();
  try {
    const details = await getAdapter(prov.type).listModelInfo(prov.baseUrl, apiKey, auth);
    const models = details.map((m) => m.id);
    return {
      ok: models.length > 0,
      models,
      details, // [{ id, free: true | false | null }]: null = the provider doesn't say
      ms: Date.now() - started,
      message: !models.length ? "Connected, but the provider returned no models. Check the base URL" : details.some((m) => m.assumed) ? `${models.length} common models shown: this provider has no model list, so the key is not checked until you test a model` : `Connected: ${models.length} models available`,
    };
  } catch (e) {
    const msg = e instanceof UpstreamError ? e.message : `Unreachable: ${e instanceof Error ? e.message : e}`;
    return { ok: false, models: [] as string[], details: [] as { id: string; free: boolean | null }[], ms: Date.now() - started, message: msg };
  }
}

const idParam = (c: { req: { param: (k: string) => string } }) => Number(c.req.param("id"));
const strip = <T extends { encryptedCredential?: unknown }>({ encryptedCredential: _omit, ...rest }: T) => rest;

/* ───────── providers ───────── */

const CODING_REQUEST = 40_000; // tokens: what a coding session grows to

admin.get("/provider-presets", (c) => c.json(PRESETS.map((p) => ({ ...p, auth: authOptionsForPreset(p) }))));
admin.get("/providers", async (c) => {
  const rows = await db.select().from(providers).orderBy(providers.id);
  return c.json(rows.map((p) => ({ ...p, requiresKey: getAdapter(p.type).requiresKey, auth: authOptionsFor(p) })));
});
admin.post(
  "/providers",
  zValidator(
    "json",
    z.object({
      preset: z.string().optional(), // e.g. "groq": fills name/baseUrl/type
      name: z.string().min(1).optional(),
      baseUrl: z.string().url().optional(),
      type: z.enum(ADAPTER_TYPES as [string, ...string[]]).optional(),
      params: z.record(z.string(), z.string()).optional(), // values for {placeholders} in a preset URL
    }),
  ),
  async (c) => {
    const b = c.req.valid("json");
    const p = b.preset ? PRESETS.find((x) => x.id === b.preset) : undefined;
    if (b.preset && !p) return c.json({ error: `unknown preset "${b.preset}"` }, 400);
    const name = b.name ?? p?.name;
    let baseUrl = b.baseUrl ?? p?.baseUrl;
    if (p?.params && !b.baseUrl) {
      for (const f of p.params) {
        const v = b.params?.[f.key]?.trim();
        if (!v || !/^[A-Za-z0-9_-]{1,64}$/.test(v)) return c.json({ error: `${f.label} is required (letters, digits, - and _ only)` }, 400);
        baseUrl = baseUrl!.replaceAll(`{${f.key}}`, v);
      }
    }
    if (!name || !baseUrl) return c.json({ error: "name and baseUrl are required (or pick a preset)" }, 400);
    const [row] = await db.insert(providers).values({ name, baseUrl, type: b.type ?? p?.type ?? "openai-compat" }).returning();
    return c.json(row, 201);
  },
);
admin.patch(
  "/providers/:id",
  zValidator("json", z.object({ name: z.string().min(1).optional(), baseUrl: z.string().url().optional(), enabled: z.boolean().optional() })),
  async (c) => {
    const [row] = await db.update(providers).set(c.req.valid("json")).where(eq(providers.id, idParam(c))).returning();
    return row ? c.json(row) : c.json({ error: "not found" }, 404);
  },
);
admin.delete("/providers/:id", async (c) => {
  await db.delete(providers).where(eq(providers.id, idParam(c)));
  return c.body(null, 204);
});

/* ───────── accounts ───────── */

/** The auth option the request picked (default: the provider's first), or an error if the provider does not offer that method. */
function chooseAuth(prov: { type: string; baseUrl: string; name: string }, wanted?: string, apiKey = "") {
  const options = authOptionsFor(prov);
  // No method named: the first option, but a key that was sent is never thrown away (anonymous-first providers list "none" first).
  const opt = wanted ? options.find((o) => o.method === wanted) : (apiKey.trim() ? options.find((o) => o.method !== "none") : undefined) ?? options[0];
  if (!opt) return { error: `${prov.name} does not support that sign-in method. Choose one of: ${options.map((o) => o.label).join(", ")}` };
  return { method: opt.method, secretLabel: opt.secretLabel };
}

admin.get("/saver", async (c) => c.json(await getSaver()));
admin.put("/saver", zValidator("json", z.object({ shortenToolOutput: z.boolean().optional(), responseCache: z.boolean().optional(), trimTools: z.boolean().optional(), dropRepeats: z.boolean().optional(), firstReplySeconds: z.number().int().min(3).max(300).nullable().optional() })), async (c) => {
  await setSaver({ ...(await getSaver()), ...c.req.valid("json") });
  if (c.req.valid("json").responseCache === false) clearCache();
  return c.json(await getSaver());
});

admin.get("/accounts", async (c) => {
  const [rows, provs] = await Promise.all([db.select().from(accounts).orderBy(accounts.id), db.select().from(providers)]);
  const usage = await usageFor(rows.map((r) => r.id));
  const spent = await monthSpend();
  const limits = [...(await limitsFor(rows.map((r) => r.id))).values()];
  const now = Date.now();
  const name = new Map(provs.map((p) => [p.id, p.name]));
  return c.json(
    rows.map((a) => ({
      ...strip(a),
      providerName: name.get(a.providerId) ?? "?",
      usedRpm: usage.get(a.id)?.rpm ?? 0,
      usedRpd: usage.get(a.id)?.rpd ?? 0,
      monthSpendUsd: spent.get(a.id) ?? 0,
      resting: limits.filter((l) => l.accountId === a.id && l.cooldownUntil && l.cooldownUntil.getTime() > now).map((l) => ({ model: l.model, until: l.cooldownUntil, status: l.status })),
    })),
  ); // never return credentials
});
admin.post(
  "/accounts",
  zValidator(
    "json",
    z.object({
      providerId: z.number().int(),
      label: z.string().min(1),
      apiKey: z.string().default(""), // optional only for keyless providers (Ollama)
      authMethod: z.enum(AUTH_METHODS as [string, ...string[]]).optional(), // how it is sent; default = the provider's first option
      planKind: z.enum(["paid", "subscription", "free"]).default("free"),
      modelAccess: z.enum(["any", "free", "paid"]).default("any"),
      rpm: z.number().int().positive().optional(),
      rpd: z.number().int().positive().optional(),
      tpd: z.number().int().positive().optional(),
      monthlyBudgetUsd: z.number().positive().optional(),
    }),
  ),
  async (c) => {
    const { apiKey, authMethod, ...rest } = c.req.valid("json");
    const [prov] = await db.select().from(providers).where(eq(providers.id, rest.providerId));
    if (!prov) return c.json({ error: "unknown provider" }, 404);
    const method = chooseAuth(prov, authMethod, apiKey);
    if ("error" in method) return c.json({ error: method.error }, 400);
    if (!apiKey && method.method !== "none" && getAdapter(prov.type).requiresKey) return c.json({ error: `${prov.name} requires an ${method.secretLabel ?? "API key"}` }, 400);
    // published free-tier limits are filled in unless limits were given
    const known = rest.planKind === "free" && rest.rpm == null && rest.rpd == null ? knownLimits(prov.baseUrl) : undefined;
    const [row] = await db.insert(accounts).values({ ...rest, ...(known ? { rpm: known.rpm, rpd: known.rpd } : {}), authMethod: method.method, encryptedCredential: encrypt(method.method === "none" ? "" : apiKey) }).returning();
    await syncAccountModels(row.id).catch(() => {}); // fill the model list now; the background job retries if the provider is down
    kickAutoRoutes(row.id);
    return c.json(strip(row), 201);
  },
);
admin.patch(
  "/accounts/:id",
  zValidator(
    "json",
    z.object({
      enabled: z.boolean().optional(),
      label: z.string().min(1).optional(),
      planKind: z.enum(["paid", "subscription", "free"]).optional(),
      modelAccess: z.enum(["any", "free", "paid"]).optional(),
      autoSync: z.boolean().optional(),
      autoCheck: z.boolean().optional(),
      rpm: z.number().int().positive().nullable().optional(),
      rpd: z.number().int().positive().nullable().optional(),
      tpd: z.number().int().positive().max(2_000_000_000).nullable().optional(),
      monthlyBudgetUsd: z.number().positive().nullable().optional(),
      clearCooldown: z.boolean().optional(),
    }),
  ),
  async (c) => {
    const { clearCooldown, ...rest } = c.req.valid("json");
    const [row] = await db
      .update(accounts)
      .set({ ...rest, ...(clearCooldown ? { cooldownUntil: null } : {}) })
      .where(eq(accounts.id, idParam(c)))
      .returning();
    if (clearCooldown) await db.delete(modelLimits).where(eq(modelLimits.accountId, idParam(c)));
    return row ? c.json(strip(row)) : c.json({ error: "not found" }, 404);
  },
);
admin.delete("/accounts/:id", async (c) => {
  await db.delete(accounts).where(eq(accounts.id, idParam(c)));
  return c.body(null, 204);
});
// Test credentials BEFORE saving them (the "Add account" page requires this to pass). Nothing is stored.
admin.post(
  "/accounts/test",
  zValidator("json", z.object({ providerId: z.number().int(), apiKey: z.string().default(""), authMethod: z.enum(AUTH_METHODS as [string, ...string[]]).optional() })),
  async (c) => {
    const { providerId, apiKey, authMethod } = c.req.valid("json");
    const [prov] = await db.select().from(providers).where(eq(providers.id, providerId));
    if (!prov) return c.json({ error: "unknown provider" }, 404);
    const method = chooseAuth(prov, authMethod, apiKey);
    if ("error" in method) return c.json({ ok: false, models: [], ms: 0, message: method.error });
    if (!apiKey.trim() && method.method !== "none" && getAdapter(prov.type).requiresKey) return c.json({ ok: false, models: [], ms: 0, message: `${prov.name} needs an ${method.secretLabel ?? "API key"}` });
    return c.json(await probe(prov, method.method === "none" ? "" : apiKey.trim(), method.method));
  },
);

// "Sign in with OpenRouter": the browser sends the one-time code (PKCE) back here, the server swaps it for a normal API key,
// checks it, and saves the account. The key never reaches the browser.
admin.post(
  "/oauth/openrouter/connect",
  zValidator("json", z.object({ providerId: z.number().int(), code: z.string().min(1), verifier: z.string().min(16), label: z.string().min(1).optional() })),
  async (c) => {
    const { providerId, code, verifier, label } = c.req.valid("json");
    const [prov] = await db.select().from(providers).where(eq(providers.id, providerId));
    if (!prov || !authOptionsFor(prov).some((o) => o.oauth === "openrouter")) return c.json({ error: "This provider does not support signing in with OpenRouter" }, 400);
    const base = process.env.OPENROUTER_API_BASE || "https://openrouter.ai/api/v1"; // overridable so tests never call the real service
    let key = "";
    try {
      const r = await fetch(`${base}/auth/keys`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }), signal: AbortSignal.timeout(15_000) });
      const j = (await r.json().catch(() => ({}))) as { key?: string; error?: { message?: string } | string };
      if (!r.ok || !j.key) return c.json({ error: `OpenRouter did not accept the sign-in (${r.status}${typeof j.error === "string" ? `: ${j.error}` : j.error?.message ? `: ${j.error.message}` : ""}). Try again.` }, 400);
      key = j.key;
    } catch (e) {
      return c.json({ error: `Could not reach OpenRouter: ${e instanceof Error ? e.message : e}` }, 502);
    }
    const t = await probe(prov, key, "bearer");
    if (!t.ok) return c.json({ error: `Signed in, but the key did not work: ${t.message}` }, 400);
    const [row] = await db.insert(accounts).values({ providerId, label: label ?? `${prov.name} (signed in)`, authMethod: "bearer", encryptedCredential: encrypt(key), planKind: "free" }).returning();
    await syncAccountModels(row.id).catch(() => {});
    kickAutoRoutes(row.id);
    return c.json(strip(row), 201);
  },
);

async function accountWithProvider(id: number) {
  const [acc] = await db.select().from(accounts).where(eq(accounts.id, id));
  if (!acc) return null;
  const [prov] = await db.select().from(providers).where(eq(providers.id, acc.providerId));
  return prov ? { acc, prov } : null;
}

// Re-test a saved account (used by the Test button on the list and the detail page).
admin.post("/accounts/:id/test", async (c) => {
  const x = await accountWithProvider(idParam(c));
  if (!x) return c.json({ error: "not found" }, 404);
  const r = await probe(x.prov, decrypt(x.acc.encryptedCredential), x.acc.authMethod);
  return c.json({ ok: r.ok, ms: r.ms, message: r.message, models: r.models.length }); // count only; the list lives at /models
});

const describe = (e: unknown) => (e instanceof UpstreamError ? e.message : `Unreachable: ${e instanceof Error ? e.message : e}`);
const NEW_FOR_MS = 3 * 86_400_000;

// The account's synced model list (with each model's on/off switch). Syncs first if it has never been synced or ?refresh=1.
admin.get("/accounts/:id/models", async (c) => {
  const x = await accountWithProvider(idParam(c));
  if (!x) return c.json({ error: "not found" }, 404);
  const started = Date.now();
  let syncError: string | null = null;
  const has = (await db.select({ id: accountModels.id }).from(accountModels).where(eq(accountModels.accountId, x.acc.id)).limit(1)).length > 0;
  if (c.req.query("refresh") === "1" || !has) {
    try {
      await syncAccountModels(x.acc.id);
    } catch (e) {
      syncError = describe(e);
    }
  }
  const rows = await db.select().from(accountModels).where(and(eq(accountModels.accountId, x.acc.id), eq(accountModels.available, true))).orderBy(accountModels.model);
  const [fresh] = await db.select({ syncedAt: accounts.modelsSyncedAt, autoSync: accounts.autoSync, autoCheck: accounts.autoCheck }).from(accounts).where(eq(accounts.id, x.acc.id));
  const details = rows.map((r) => ({ id: r.model, free: r.free, enabled: r.enabled, autoDisabled: r.autoDisabled, priceIn: r.priceIn, priceOut: r.priceOut, priceManual: r.priceManual, testStatus: r.testStatus, testedAt: r.testedAt, testMs: r.testMs, testError: r.testError, contextWindow: r.contextWindow, isNew: r.isNew && Date.now() - r.firstSeen.getTime() < NEW_FOR_MS }));
  return c.json({
    ok: details.length > 0,
    message: details.length ? `${details.length} models` : (syncError ?? "The provider returned no models"),
    syncError,
    ms: Date.now() - started,
    provider: x.prov.name,
    models: details.map((d) => d.id),
    details,
    syncedAt: fresh?.syncedAt ?? null,
    autoSync: fresh?.autoSync ?? true,
    autoCheck: fresh?.autoCheck ?? false,
  });
});

admin.post("/accounts/:id/sync", async (c) => {
  try {
    return c.json({ ok: true, ...(await syncAccountModels(idParam(c))) });
  } catch (e) {
    return c.json({ ok: false, added: 0, removed: 0, total: 0, message: describe(e) });
  }
});

// Switch models on/off for this account. Switched-off models are skipped by the gateway.
admin.patch(
  "/accounts/:id/models",
  zValidator("json", z.object({ models: z.array(z.string()).min(1).max(2000), enabled: z.boolean() })),
  async (c) => {
    const { models, enabled } = c.req.valid("json");
    const done = await db
      .update(accountModels)
      .set({ enabled, autoDisabled: false })
      .where(and(eq(accountModels.accountId, idParam(c)), inArray(accountModels.model, models)))
      .returning({ id: accountModels.id });
    return c.json({ updated: done.length });
  },
);

// Send one small message to one model through this account (per-model Test dialog and bulk testing).
// Goes straight to the provider (no routing/fallback), is not recorded in the usage logs, and the outcome is saved on the model.
admin.post(
  "/accounts/:id/test-model",
  zValidator("json", z.object({ model: z.string().min(1), prompt: z.string().max(4000).optional() })),
  async (c) => {
    const { model, prompt } = c.req.valid("json");
    const out = await testAccountModel(idParam(c), model, prompt);
    return out ? c.json(out) : c.json({ error: "not found" }, 404);
  },
);

// Switch off the models whose last test failed (and back on the ones a check had switched off that pass now).
admin.post("/accounts/:id/apply-results", async (c) => c.json(await applyTestResults(idParam(c))));

// Test an account's models now (the given ones, or every switched-on one) and optionally apply the results.
admin.post("/accounts/:id/check", zValidator("json", z.object({ models: z.array(z.string()).optional(), apply: z.boolean().default(true) })), async (c) => {
  const { models, apply } = c.req.valid("json");
  return c.json(await checkAccount(idParam(c), { models, apply }));
});

// Check every enabled account in the background; poll GET /check-status.
admin.post("/check-all", zValidator("json", z.object({ apply: z.boolean().default(true), sync: z.boolean().default(false), scope: z.enum(["all", "free", "paid"]).optional() })), async (c) => {
  if (checkState.running) return c.json({ started: false, ...checkState });
  const { apply, sync, scope } = c.req.valid("json");
  void checkAllAccounts({ apply, sync, scope }).catch((e) => console.warn("check-all failed", e));
  await new Promise((r) => setTimeout(r, 30)); // let it flip to running
  return c.json({ started: true, ...checkState });
});
// Stop a running check: models already tested keep their result, the rest are left as they were.
admin.post("/check-stop", (c) => {
  if (checkState.running) checkState.stopRequested = true;
  return c.json({ stopping: checkState.running });
});
admin.get("/check-status", (c) => c.json(checkState));

admin.get("/accounts/:id", async (c) => {
  const x = await accountWithProvider(idParam(c));
  if (!x) return c.json({ error: "not found" }, 404);
  const [usage, spent, sizes] = await Promise.all([usageFor([x.acc.id]), monthSpend([x.acc.id]), db.select({ ctx: accountModels.contextWindow }).from(accountModels).where(and(eq(accountModels.accountId, x.acc.id), eq(accountModels.enabled, true), eq(accountModels.available, true)))]);
  const known = sizes.map((s) => s.ctx).filter((n): n is number => n != null && n > 0);
  const pub = knownLimits(x.prov.baseUrl);
  return c.json({
    ...strip(x.acc),
    // what the provider publishes for the whole account (null when it only says so per model or on your own account page), and how big its models' context windows are
    freeNote: providerNote(x.prov.baseUrl),
    published: pub ? { rpm: pub.rpm, rpd: pub.rpd ?? null, source: pub.source } : null,
    context: { models: sizes.length, known: known.length, min: known.length ? Math.min(...known) : null, max: known.length ? Math.max(...known) : null },
    providerName: x.prov.name,
    providerType: x.prov.type,
    baseUrl: x.prov.baseUrl,
    providerId: x.prov.id,
    requiresKey: getAdapter(x.prov.type).requiresKey,
    usedRpm: usage.get(x.acc.id)?.rpm ?? 0,
    usedRpd: usage.get(x.acc.id)?.rpd ?? 0,
    monthSpendUsd: spent.get(x.acc.id) ?? 0,
  });
});

/* ───────── routes ───────── */

const targetSchema = z.object({ providerId: z.number().int(), upstreamModel: z.string().min(1), accountId: z.number().int().nullable().default(null) });

// What would happen to a coding request (large, with tools) sent to each route right now.
admin.get("/route-health", async (c) => {
  const rows = await db.select().from(routes).where(eq(routes.enabled, true)).orderBy(routes.id);
  return c.json(
    await Promise.all(
      rows.map(async (r) => {
        const out = await resolve(r.alias, { tokens: CODING_REQUEST, tools: true, peek: true });
        if (!out.ok) return { route: r.alias, state: "blocked" as const, message: out.message };
        const own = out.candidates.filter((x) => x.position < BORROWED);
        if (!own.length) return { route: r.alias, state: "backup" as const, message: `None of ${r.alias}'s own models can take a large coding request right now. Your other models would stand in.` };
        if (own.every((x) => x.agent === "fail")) return { route: r.alias, state: "backup" as const, message: `The only models in ${r.alias} that can take a large request failed the agent test.` };
        return { route: r.alias, state: "ok" as const, message: `${own.length} model${own.length === 1 ? "" : "s"} ready` };
      }),
    ),
  );
});

// Test the models your routes use for coding-agent work, in the background; poll GET /agent-check.
admin.get("/agent-check", (c) => c.json(agentState));
admin.post("/agent-check", async (c) => {
  // one model on its own when named (answered when done), otherwise every route model in the background
  const one = (await c.req.json().catch(() => null)) as { accountId?: number; model?: string; forget?: boolean } | null;
  if (one?.accountId && one.model && one.forget) {
    // back to "not tested", for a verdict that is no longer trusted
    await db.update(accountModels).set({ agentStatus: null, agentNote: null, agentAt: null }).where(and(eq(accountModels.accountId, Number(one.accountId)), eq(accountModels.model, String(one.model))));
    return c.json({ ok: true });
  }
  if (one?.accountId && one.model) return c.json(await testAgent(Number(one.accountId), String(one.model)));
  void checkAgents().catch((e) => console.warn("agent check failed", e));
  await new Promise((r) => setTimeout(r, 30));
  return c.json(agentState);
});

// Fill in published free-tier limits on accounts that have none set.
admin.post("/known-limits", async (c) => {
  const rows = await db.select({ acc: accounts, baseUrl: providers.baseUrl }).from(accounts).innerJoin(providers, eq(providers.id, accounts.providerId));
  const filled: string[] = [];
  for (const { acc, baseUrl } of rows) {
    const known = knownLimits(baseUrl);
    if (!known || acc.planKind !== "free" || acc.rpm != null || acc.rpd != null) continue;
    await db.update(accounts).set({ rpm: known.rpm, rpd: known.rpd ?? null }).where(eq(accounts.id, acc.id));
    filled.push(acc.label);
  }
  return c.json({ filled });
});

admin.get("/routes", async (c) => {
  const [rs, ts] = await Promise.all([db.select().from(routes).orderBy(routes.id), db.select().from(routeTargets).orderBy(routeTargets.position)]);
  const [records, accs, checks] = await Promise.all([
    modelRecords(),
    db.select({ id: accounts.id, providerId: accounts.providerId }).from(accounts),
    db.select({ accountId: accountModels.accountId, model: accountModels.model, status: accountModels.agentStatus, note: accountModels.agentNote, ctx: accountModels.contextWindow }).from(accountModels),
  ]);
  // the largest context any account that could serve a target reports for it (null when no provider says)
  const contextOf = (t: { providerId: number; upstreamModel: string; accountId: number | null }) => {
    const sizes = checks.filter((x) => x.model === t.upstreamModel && x.ctx != null && accs.some((a) => a.id === x.accountId && a.providerId === t.providerId && (t.accountId == null || a.id === t.accountId))).map((x) => x.ctx as number);
    return sizes.length ? Math.max(...sizes) : null;
  };
  // the best verdict among the accounts that could serve a target
  const agentOf = (t: (typeof ts)[number]) => {
    const found = checks.filter((x) => x.model === t.upstreamModel && x.status && accs.some((a) => a.id === x.accountId && a.providerId === t.providerId && (t.accountId == null || a.id === t.accountId)));
    const best = found.find((x) => x.status === "ok") ?? found[0];
    return best ? { status: best.status, note: best.note } : null;
  };
  // a target's record is that model's across every account that could serve it
  const recordOf = (t: (typeof ts)[number]) => {
    const found = accs.filter((a) => a.providerId === t.providerId && (t.accountId == null || a.id === t.accountId)).flatMap((a) => records.get(`${a.id}:${t.upstreamModel}`) ?? []);
    const ok = found.reduce((n, x) => n + x.ok, 0);
    return found.length ? { total: found.reduce((n, x) => n + x.total, 0), ok, avgMs: ok ? found.reduce((n, x) => n + (x.avgMs ?? 0) * x.ok, 0) / ok : null } : null;
  };
  return c.json(rs.map((r) => ({ ...r, targets: ts.filter((t) => t.routeId === r.id).map((t) => ({ ...t, record: recordOf(t), agent: agentOf(t), context: contextOf(t) })) })));
});
admin.post(
  "/routes",
  zValidator(
    "json",
    z.object({
      alias: z.string().min(1).refine((a) => !a.includes("/"), "alias must not contain '/'"),
      strategy: z.enum(STRATEGIES).default("priority"),
      maxTokens: z.number().int().min(1).max(1_000_000).nullable().optional(),
      concise: z.boolean().optional(),
      targets: z.array(targetSchema).min(1),
    }),
  ),
  async (c) => {
    const { targets, ...r } = c.req.valid("json");
    const [route] = await db.insert(routes).values(r).returning().catch(() => []);
    if (!route) return c.json({ error: "alias already exists" }, 409);
    await db.insert(routeTargets).values(targets.map((t, i) => ({ ...t, routeId: route.id, position: i })));
    clearRouteDefaults();
    return c.json(route, 201);
  },
);
admin.patch(
  "/routes/:id",
  zValidator("json", z.object({ enabled: z.boolean().optional(), strategy: z.enum(STRATEGIES).optional(), maxTokens: z.number().int().min(1).max(1_000_000).nullable().optional(), concise: z.boolean().optional(), targets: z.array(targetSchema).min(1).optional() })),
  async (c) => {
    const id = idParam(c);
    const { targets, ...rest } = c.req.valid("json");
    // Changing what a route does makes it yours: automatic routes stop touching it. Just switching it on/off does not.
    const taken = targets || rest.strategy ? { ...rest, auto: false } : rest;
    if (Object.keys(taken).length) await db.update(routes).set(taken).where(eq(routes.id, id));
    if (targets) {
      await db.delete(routeTargets).where(eq(routeTargets.routeId, id));
      await db.insert(routeTargets).values(targets.map((t, i) => ({ ...t, routeId: id, position: i })));
    }
    clearRouteDefaults();
    const [row] = await db.select().from(routes).where(eq(routes.id, id));
    return row ? c.json(row) : c.json({ error: "not found" }, 404);
  },
);
// ── automatic routes (keeps itself up to date) ──
const autoView = async () => {
  const [config, state, pool, all] = await Promise.all([getAutoConfig(), getAutoState(), candidatePool(), candidatePool({ testedOnly: false })]);
  return { config, state, busy: autoStatus.busy, step: autoStatus.step, eligible: pool.length, untested: all.length - pool.length, useCases: CATEGORIES.map((c) => ({ id: c.id, alias: c.alias, label: c.label })) };
};
admin.get("/auto-routes", async (c) => c.json(await autoView()));
admin.put(
  "/auto-routes",
  zValidator(
    "json",
    z.object({
      enabled: z.boolean(),
      mode: z.enum(["ai", "heuristic"]),
      categories: z.array(z.string()).min(1, "pick at least one use case"),
      per: z.number().int().min(1).max(10),
      strategy: z.enum(STRATEGIES),
      testNew: z.enum(["off", "free", "all"]),
    }),
  ),
  async (c) => {
    const cfg = c.req.valid("json");
    await setAutoConfig(cfg);
    if (cfg.enabled) void autoRoutesTick(true).catch((e) => console.warn("automatic routes failed:", e instanceof Error ? e.message : e));
    await new Promise((r) => setTimeout(r, 30)); // let it flip to busy
    return c.json(await autoView());
  },
);
// Asks npm for the newest version. Runs only when the button is pressed; nothing checks in the background.
admin.post("/update/check", async (c) => c.json(await checkForUpdate(true)));

// Re-rank one route, or all of them, on demand.
admin.post("/routes/reroute-all", async (c) => c.json({ routes: await rerouteAll() }));
admin.post("/routes/:id/reroute", async (c) => {
  const res = await rerouteRoute(Number(c.req.param("id")));
  return res ? c.json(res) : c.json({ error: "no such route" }, 404);
});
admin.post("/auto-routes/run", async (c) => {
  void autoRoutesTick(true).catch((e) => console.warn("automatic routes failed:", e instanceof Error ? e.message : e));
  await new Promise((r) => setTimeout(r, 30));
  return c.json(await autoView());
});

// ── auto-build routes ──
admin.get("/routes-auto/categories", async (c) => {
  const [pool, all] = await Promise.all([candidatePool(), candidatePool({ testedOnly: false })]);
  const judge = judgeOrder(pool)[0];
  return c.json({
    categories: CATEGORIES,
    poolSize: pool.length,
    untested: all.length - pool.length, // switched on but never tested (or failed): left out of auto-built routes
    judges: judgeOrder(pool).slice(0, 40).map((x) => ({ providerId: x.providerId, providerName: x.providerName, model: x.model, tested: x.tested })),
    defaultJudge: judge ? { providerId: judge.providerId, providerName: judge.providerName, model: judge.model, tested: judge.tested } : null,
  });
});

// Propose routes from the models that are switched on. Saves nothing.
admin.post(
  "/routes-auto/suggest",
  zValidator(
    "json",
    z.object({
      mode: z.enum(["ai", "heuristic"]).default("ai"),
      categories: z.array(z.string()).default([]),
      custom: z.array(z.object({ alias: z.string().min(1).regex(/^[^/\s]+$/), description: z.string().min(3).max(300) })).max(10).default([]),
      per: z.number().int().min(1).max(10).default(5),
      judge: z.object({ providerId: z.number().int(), model: z.string() }).optional(),
      tiers: z.array(z.enum(["all", "high", "medium", "low"])).default(["all"]),
    }),
  ),
  async (c) => {
    const b = c.req.valid("json");
    if (!b.categories.length && !b.custom.length) return c.json({ error: "pick at least one use case" }, 400);
    return c.json(await suggestRoutes(b));
  },
);

// Create the reviewed routes. Existing aliases are only changed when replace is true.
admin.post(
  "/routes-auto/apply",
  zValidator(
    "json",
    z.object({
      replace: z.boolean().default(false),
      routes: z.array(z.object({ alias: z.string().min(1).regex(/^[^/\s]+$/), strategy: z.enum(STRATEGIES).default("priority"), targets: z.array(targetSchema.pick({ providerId: true, upstreamModel: true })).min(1) })).min(1).max(200),
    }),
  ),
  async (c) => {
    const { routes: list, replace } = c.req.valid("json");
    const out = { created: [] as string[], replaced: [] as string[], skipped: [] as string[] };
    for (const r of list) {
      const [existing] = await db.select().from(routes).where(eq(routes.alias, r.alias));
      const targets = r.targets.map((t, i) => ({ providerId: t.providerId, upstreamModel: t.upstreamModel, accountId: null, position: i }));
      if (existing) {
        if (!replace) {
          out.skipped.push(r.alias);
          continue;
        }
        await db.update(routes).set({ strategy: r.strategy, enabled: true, auto: false }).where(eq(routes.id, existing.id));
        await db.delete(routeTargets).where(eq(routeTargets.routeId, existing.id));
        await db.insert(routeTargets).values(targets.map((t) => ({ ...t, routeId: existing.id })));
        out.replaced.push(r.alias);
      } else {
        const [row] = await db.insert(routes).values({ alias: r.alias, strategy: r.strategy }).returning();
        await db.insert(routeTargets).values(targets.map((t) => ({ ...t, routeId: row.id })));
        out.created.push(r.alias);
      }
    }
    return c.json(out);
  },
);

admin.delete("/routes/:id", async (c) => {
  await db.delete(routes).where(eq(routes.id, idParam(c)));
  return c.body(null, 204);
});

/* ───────── gateway keys ───────── */

mountOps(admin);
mountSecurity(admin); // gateway keys, prices, alerts, backups

/* ───────── logs, stats, models, playground, settings ───────── */

admin.get("/logs", async (c) => {
  const outcome = c.req.query("outcome");
  const model = c.req.query("model");
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 100, 1), 500);
  const conds = [
    outcome === "ok" ? sql`${usageLogs.status} between 200 and 299` : outcome === "error" ? sql`${usageLogs.status} >= 400` : undefined,
    model ? ilike(usageLogs.model, `%${model}%`) : undefined,
  ].filter((x) => x !== undefined);
  return c.json(await db.select().from(usageLogs).where(and(...conds)).orderBy(desc(usageLogs.id)).limit(limit));
});

// Conversations, and the requests inside one.
admin.get("/sessions", async (c) => c.json(await listSessions()));
admin.get("/sessions/rows", async (c) => c.json(await sessionRows(String(c.req.query("conversation") ?? ""), Number(c.req.query("first")) || 0, Number(c.req.query("last")) || 0)));

// Sending a failed request again. The request itself is never sent to the browser.
admin.get("/replay-settings", async (c) => c.json({ keepFailed: await replayOn() }));
admin.put("/replay-settings", zValidator("json", z.object({ keepFailed: z.boolean() })), async (c) => {
  await setReplay(c.req.valid("json").keepFailed);
  return c.json({ keepFailed: await replayOn() });
});
admin.get("/replay/:id", async (c) => c.json({ stored: !!(await storedRequest(idParam(c))) }));
admin.post("/replay/:id", async (c) => {
  const body = await storedRequest(idParam(c));
  if (!body) return c.json({ error: "No copy of this request is kept" }, 404);
  const res = await handleChat(c, null, { ...body, stream: false });
  const out = (await res.json().catch(() => null)) as any;
  const message = out?.choices?.[0]?.message;
  return c.json({
    ok: res.ok,
    status: res.status,
    model: decodeURIComponent(res.headers.get("x-ai-routes-model") ?? ""),
    answer: res.ok ? String(message?.content || (message?.tool_calls?.length ? `Asked to run: ${message.tool_calls.map((t: any) => t.function?.name).join(", ")}` : "")) : String(out?.error?.message ?? `HTTP ${res.status}`),
  });
});

admin.get("/usage-report", async (c) => {
  const days = Math.min(Math.max(Math.trunc(Number(c.req.query("days") ?? 7)) || 0, 0), 3650);
  const tz = Math.min(Math.max(Math.trunc(Number(c.req.query("tz") ?? 0)) || 0, -840), 840);
  return c.json(await usageReport(days, tz));
});

admin.get("/stats", async (c) => {
  const since = gte(usageLogs.ts, sql`now() - interval '24 hours'`);
  const [totals] = await db
    .select({
      total: sql<number>`count(*)::int`,
      ok: sql<number>`count(*) filter (where ${usageLogs.status} between 200 and 299)::int`,
      tokensIn: sql<number>`coalesce(sum(${usageLogs.tokensIn}), 0)::int`,
      tokensOut: sql<number>`coalesce(sum(${usageLogs.tokensOut}), 0)::int`,
      avgLatencyMs: sql<number>`coalesce(avg(${usageLogs.latencyMs}), 0)::int`,
      fallbacks: sql<number>`count(*) filter (where ${usageLogs.fallbackCount} > 0 and ${usageLogs.status} between 200 and 299)::int`,
      cost: sql<number>`coalesce(sum(${usageLogs.cost}), 0)::float8`,
      unpriced: sql<number>`count(*) filter (where ${usageLogs.status} between 200 and 299 and ${usageLogs.cost} is null and coalesce(${usageLogs.tokensIn},0) + coalesce(${usageLogs.tokensOut},0) > 0)::int`,
    })
    .from(usageLogs)
    .where(since);
  const hourly = await db
    .select({
      hour: sql<string>`to_char(date_trunc('hour', ${usageLogs.ts}), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`,
      total: sql<number>`count(*)::int`,
      errors: sql<number>`count(*) filter (where ${usageLogs.status} >= 400)::int`,
    })
    .from(usageLogs)
    .where(since)
    .groupBy(sql`date_trunc('hour', ${usageLogs.ts})`)
    .orderBy(sql`date_trunc('hour', ${usageLogs.ts})`);
  const topModels = await db
    .select({ model: usageLogs.model, count: sql<number>`count(*)::int`, cost: sql<number>`coalesce(sum(${usageLogs.cost}), 0)::float8` })
    .from(usageLogs)
    .where(since)
    .groupBy(usageLogs.model)
    .orderBy(desc(sql`count(*)`))
    .limit(5);
  const [month] = await db.select({ cost: sql<number>`coalesce(sum(${usageLogs.cost}), 0)::float8` }).from(usageLogs).where(gte(usageLogs.ts, sql`date_trunc('month', now())`));
  return c.json({ ...totals, costMonth: month?.cost ?? 0, hourly, topModels });
});

admin.get("/models", async (c) => c.json((await collectModels()).map((m) => m.id)));
// Every enabled, non-failing model across all providers, with its test status.
admin.get("/models/working", async (c) => c.json(await workingModels()));
// one ranked list of models, ordered by the chosen strategy; the "auto" model follows it
admin.get("/ranking", async (c) => c.json({ strategy: await getRankStrategy(), strategies: RANK_STRATEGIES, models: await rankedModels() }));
admin.put("/ranking/strategy", zValidator("json", z.object({ strategy: z.enum(RANK_STRATEGIES) })), async (c) => {
  await setRankStrategy(c.req.valid("json").strategy);
  await applyRanking();
  return c.json({ strategy: await getRankStrategy(), models: await rankedModels() });
});
admin.put("/ranking/model", zValidator("json", z.object({ providerId: z.number().int(), model: z.string().min(1), enabled: z.boolean() })), async (c) => {
  const b = c.req.valid("json");
  await setModelEnabled(b.providerId, b.model, b.enabled);
  await applyRanking();
  return c.json({ ok: true });
});
// what providers publish about their free tiers, and an update that only runs when asked
admin.get("/free-limits", (c) => c.json(catalogInfo()));
admin.post("/free-limits/update", async (c) => c.json(await updateCatalog()));

// Image generation for the Playground: same routing as /v1/images/generations, without a gateway key.
admin.post("/playground/image", async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const model = typeof body?.model === "string" ? body.model : "";
  if (!body || !model) return c.json({ error: { message: "model is required", type: "invalid_request_error" } }, 400);
  return passthrough(c as never, { path: "/images/generations", model, label: "image generation", build: (m) => JSON.stringify({ ...body, model: m }) });
});

admin.post("/playground/chat", async (c) => {
  let body: Record<string, unknown>;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: { message: "Body must be JSON", type: "invalid_request_error" } }, 400);
  }
  if (c.req.query("progress") !== "1") return handleChat(c, null, body);

  // Progress mode: an event stream that first says what the gateway is doing (which models it tries, which fail), then carries the answer.
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const w = writable.getWriter();
  const enc = new TextEncoder();
  const line = (o: unknown) => w.write(enc.encode(`data: ${JSON.stringify(o)}\n\n`)).catch(() => {});
  void (async () => {
    try {
      const res = await handleChat(c, null, body, (e) => void line({ ai_routes: e }));
      if (!res.ok) {
        const text = await res.text();
        let message = text.slice(0, 300);
        try {
          const j = JSON.parse(text);
          message = String(j?.error?.message ?? j?.error ?? message);
        } catch {
          /* raw text */
        }
        await line({ ai_routes: { type: "error", status: res.status, message } });
      } else if (body.stream === true && res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          await w.write(value).catch(() => {});
        }
      } else {
        await line(await res.json());
      }
    } catch (e) {
      await line({ ai_routes: { type: "error", status: 500, message: e instanceof Error ? e.message : String(e) } });
    } finally {
      await w.write(enc.encode("data: [DONE]\n\n")).catch(() => {});
      await w.close().catch(() => {});
    }
  })();
  return new Response(readable, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
});

admin.get("/settings", (c) =>
  c.json({
    version: VERSION,
    port: Number(process.env.PORT ?? 3000),
    dataDir: process.env.PGLITE_DIR ?? "./data/pglite",
    masterKeySource: process.env.MASTER_KEY ? "MASTER_KEY env var" : "data/master.key file",
    adminProtected: !!process.env.ADMIN_TOKEN,
    authDisabled: process.env.AUTH_DISABLED === "1",
    logRetentionDays: Number(process.env.LOG_RETENTION_DAYS ?? 30),
    adapters: ADAPTER_TYPES,
  }),
);
