import { mountCompression } from "./admin-compression.js";
import { mountDetail } from "./admin-detail.js";
import { listServerLogs } from "../lib/server-log.js";
import { clearCache } from "../lib/response-cache.js";
import { ROUTING_ENGINES, getRoutingEngine, getSaver, setRoutingEngine, setSaver } from "../lib/app-settings.js";
import { knownLimits } from "../gateway/known-limits.js";
import { providerNote } from "../providers/free-limits.js";
import { checkForUpdate } from "../lib/update-check.js";
import { limitsFor } from "../gateway/model-limits.js";
import { Hono } from "hono";
import { and, desc, eq, gte, ilike, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { db } from "../db/client.js";
import { accounts, gatewayKeys, providers, usageLogs, accountModels, modelLimits, modelMonthlyUsage, profiles } from "../db/schema.js";
import { decrypt, encrypt, newGatewayKey, sha256 } from "../lib/crypto.js";
import { usageFor } from "../gateway/router.js";
import { VERSION } from "../lib/version.js";
import { OFFERED, PRESETS } from "../providers/presets.js";
import { fetchKeylessModels } from "../gateway/keyless.js";
import { ADAPTER_TYPES, getAdapter } from "../providers/registry.js";
import { AUTH_METHODS, UpstreamError } from "../providers/types.js";
import { authOptionsFor, authOptionsForPreset } from "../providers/auth-options.js";
import { autoStatus, kickAutoRoutes, testNow } from "../gateway/auto-routes.js";
import { mountSecurity } from "./admin-security.js";
import { mountOps } from "./admin-ops.js";
import { mountChains } from "./admin-chains.js";
import { mountGroups } from "./admin-groups.js";
import { dayStyleFor, windowShares, type WindowShares } from "../gateway/quota/ledger.js";
import { degradationStatus } from "../gateway/engine/degraded.js";
import { mountCatalog } from "./admin-catalog.js";
import { usageReport } from "../gateway/usage-report.js";
import { listSessions, sessionRows } from "../gateway/sessions.js";
import { replayOn, setReplay, storedRequest } from "../gateway/replay.js";
import { monthSpend } from "../gateway/limits.js";
import { workingModels } from "../gateway/model-overview.js";
import { NICHE, NON_CHAT } from "../gateway/route-planner.js";
import { modelLimits as publishedLimits } from "../providers/free-limits.js";
import { RANK_STRATEGIES, applyRanking, saveManualOrder, tierOf, getRankStrategy, rankedModels, setModelEnabled, setRankStrategy } from "../gateway/ranking.js";
import { syncAccountModels } from "../gateway/model-sync.js";
import { applyTestResults, testAccountModel } from "../gateway/model-check.js";
import { collectModels, handleChat, passthrough } from "./v1.js";
import { PROXY_ERROR, getGlobalProxy, normalizeProxy, proxyHost, readProxy, setGlobalProxy, storeProxy, withAccountProxy } from "../lib/egress.js";
import { BUDGET_INPUT_ERROR, normalizeBudgetInput, parseBudget } from "../lib/budget.js";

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
/** "sk-o…aa5e": enough to tell keys apart, never enough to use one. */
const hint = (enc: string) => {
  try {
    const k = decrypt(enc).trim();
    return k.length > 12 ? `${k.slice(0, 4)}…${k.slice(-4)}` : k ? "••••" : "";
  } catch {
    return "";
  }
};
/** An account without its credential or proxy URL (both can hold secrets). `hasProxy` and `proxyHost` say whether a proxy is set and where, never with its password. */
const strip = <T extends { encryptedCredential?: unknown; proxyEncrypted?: string | null }>({ encryptedCredential: _omit, proxyEncrypted, ...rest }: T) => ({ ...rest, hasProxy: !!proxyEncrypted, proxyHost: proxyHost(readProxy(proxyEncrypted)) });
const budgetField = z.string().max(80).transform((v, ctx) => {
  const n = normalizeBudgetInput(v);
  if (n === null) ctx.addIssue({ code: "custom", message: BUDGET_INPUT_ERROR });
  return n ?? "";
});
const proxyField = z.string().max(500).transform((v, ctx) => {
  const n = normalizeProxy(v);
  if (n === null) ctx.addIssue({ code: "custom", message: PROXY_ERROR });
  return n ?? "";
});

/* ───────── providers ───────── */

admin.get("/provider-presets", (c) => c.json(PRESETS.filter((p) => OFFERED.has(p.id)).map((p) => ({ ...p, auth: authOptionsForPreset(p) }))));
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
    if (row && c.req.valid("json").enabled) {
      // a key-less provider added switched off has its account off too: one switch turns both on
      const mine = await db.select().from(accounts).where(eq(accounts.providerId, row.id));
      if (mine.length && mine.every((a) => a.authMethod === "none" && !a.enabled)) {
        await db.update(accounts).set({ enabled: true }).where(eq(accounts.providerId, row.id));
        void fetchKeylessModels();
      }
    }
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
admin.put("/saver", zValidator("json", z.object({ shortenToolOutput: z.boolean().optional(), responseCache: z.boolean().optional(), trimTools: z.boolean().optional(), dropRepeats: z.boolean().optional(), firstReplySeconds: z.number().int().min(3).max(300).nullable().optional(), selectTools: z.boolean().optional(), capShortTasks: z.boolean().optional(), summarizeOverTokens: z.number().int().min(2000).max(1_000_000).nullable().optional(), cacheMinutes: z.number().int().min(1).max(10_080).optional(), cacheToDisk: z.boolean().optional() })), async (c) => {
  await setSaver({ ...(await getSaver()), ...c.req.valid("json") });
  if (c.req.valid("json").responseCache === false || c.req.valid("json").cacheToDisk === false) clearCache();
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
      keyHint: hint(a.encryptedCredential),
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
      monthlyTokenBudget: budgetField.optional(),
      proxy: proxyField.optional(),
    }),
  ),
  async (c) => {
    const { apiKey, authMethod, proxy, ...rest } = c.req.valid("json");
    const [prov] = await db.select().from(providers).where(eq(providers.id, rest.providerId));
    if (!prov) return c.json({ error: "unknown provider" }, 404);
    const method = chooseAuth(prov, authMethod, apiKey);
    if ("error" in method) return c.json({ error: method.error }, 400);
    if (!apiKey && method.method !== "none" && getAdapter(prov.type).requiresKey) return c.json({ error: `${prov.name} requires an ${method.secretLabel ?? "API key"}` }, 400);
    // published free-tier limits are filled in unless limits were given
    const known = rest.planKind === "free" && rest.rpm == null && rest.rpd == null ? knownLimits(prov.baseUrl) : undefined;
    const [row] = await db.insert(accounts).values({ ...rest, proxyEncrypted: storeProxy(proxy ?? ""), ...(known ? { rpm: known.rpm, rpd: known.rpd } : {}), authMethod: method.method, encryptedCredential: encrypt(method.method === "none" ? "" : apiKey) }).returning();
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
      monthlyTokenBudget: budgetField.optional(),
      proxy: proxyField.optional(), // "" removes it
      clearCooldown: z.boolean().optional(),
    }),
  ),
  async (c) => {
    const { clearCooldown, proxy, ...rest } = c.req.valid("json");
    const [row] = await db
      .update(accounts)
      .set({ ...rest, ...(proxy !== undefined ? { proxyEncrypted: storeProxy(proxy) } : {}), ...(clearCooldown ? { cooldownUntil: null } : {}) })
      .where(eq(accounts.id, idParam(c)))
      .returning();
    if (clearCooldown) await db.delete(modelLimits).where(eq(modelLimits.accountId, idParam(c)));
    return row ? c.json(strip(row)) : c.json({ error: "not found" }, 404);
  },
);
admin.delete("/accounts/:id", async (c) => {
  const id = idParam(c);
  const [acc] = await db.select({ providerId: accounts.providerId }).from(accounts).where(eq(accounts.id, id));
  await db.delete(accounts).where(eq(accounts.id, id));
  // a provider with no key left has nothing to show: remove it too (adding a key brings it back)
  if (acc) {
    const [left] = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.providerId, acc.providerId)).limit(1);
    if (!left) await db.delete(providers).where(eq(providers.id, acc.providerId));
  }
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
  const r = await withAccountProxy(x.acc, () => probe(x.prov, decrypt(x.acc.encryptedCredential), x.acc.authMethod));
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
  const details = rows.map((r) => ({ id: r.model, free: r.free, enabled: r.enabled, autoDisabled: r.autoDisabled, priceIn: r.priceIn, priceOut: r.priceOut, priceManual: r.priceManual, testStatus: r.testStatus, testedAt: r.testedAt, testMs: r.testMs, testError: r.testError, contextWindow: r.contextWindow, tier: tierOf(r.model), chat: !NON_CHAT.test(r.model) && !NICHE.test(r.model), isNew: r.isNew && Date.now() - r.firstSeen.getTime() < NEW_FOR_MS }));
  return c.json({
    ok: details.length > 0,
    message: details.length ? `${details.length} models` : (syncError ?? "The provider returned no models"),
    syncError,
    ms: Date.now() - started,
    provider: x.prov.name,
    planKind: x.acc.planKind,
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

/* ───────── checks ───────── */
// Asks npm for the newest version. Runs only when the button is pressed; nothing checks in the background.
admin.post("/update/check", async (c) => c.json(await checkForUpdate(true)));

/* ───────── gateway keys ───────── */

mountOps(admin);
mountChains(admin); // fallback chain, named profiles, routing settings
mountGroups(admin); // unified groups: one model name served by several providers
mountCatalog(admin);
mountDetail(admin);
mountCompression(admin); // model catalog status, automatic updates, check now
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

admin.get("/server-logs", async (c) => c.json(await listServerLogs({ level: c.req.query("level"), limit: Number(c.req.query("limit")) || 100 })));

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

// What the UI offers: auto and provider models. Older named lists still answer on /v1, but are not shown.
admin.get("/models", async (c) => {
  const ids = (await collectModels()).map((m) => m.id).filter((id) => id === "auto" || id.includes("/"));
  if ((await getRoutingEngine()) !== "bandit") return c.json(ids);
  // the adaptive engine also answers to auto:<strategy> and auto:<chain name>
  const chains = (await db.select({ name: profiles.name }).from(profiles).orderBy(profiles.name)).map((p) => `auto:${p.name}`);
  return c.json([...ids.filter((id) => id === "auto"), "auto:smart", "auto:fast", "auto:cheap", "auto:reliable", "auto:balanced", ...chains, ...ids.filter((id) => id !== "auto")]);
});
// Every enabled, non-failing model across all providers, with its test status.
admin.get("/models/working", async (c) => c.json(await workingModels()));
// one ranked list of models, ordered by the chosen strategy; the "auto" model follows it
admin.get("/ranking", async (c) => c.json({ strategy: await getRankStrategy(), strategies: RANK_STRATEGIES, models: await rankedModels(), testing: autoStatus.busy, step: autoStatus.step }));
// How much of each declared limit (per minute and per day, requests and tokens) every model has used, on its freest key. Nothing is invented: a window with no published limit is null.
admin.get("/ranking/pressure", async (c) => {
  const [ranked, accs] = await Promise.all([rankedModels(), db.select({ id: accounts.id, providerId: accounts.providerId }).from(accounts).where(eq(accounts.enabled, true))]);
  const keysOf = new Map<number, number[]>();
  for (const a of accs) keysOf.set(a.providerId, [...(keysOf.get(a.providerId) ?? []), a.id]);
  const now = Date.now();
  const out: Record<string, WindowShares & { limits: { rpm: number | null; rpd: number | null; tpm: number | null; tpd: number | null } }> = {};
  for (const m of ranked) {
    const limits = { rpm: m.catalog?.rpm ?? m.rpm ?? null, rpd: m.catalog?.rpd ?? null, tpm: m.catalog?.tpm ?? null, tpd: m.catalog?.tpd ?? null };
    out[m.name] = { limits, ...(await windowShares(m.providerId, m.model, keysOf.get(m.providerId) ?? [], limits, { now, style: dayStyleFor(m.catalog?.platform) })) };
  }
  return c.json({ models: out });
});
// One proxy for every request to a provider (a key can have its own, which wins). Only the host is ever returned.
admin.get("/proxy", (c) => c.json({ configured: !!getGlobalProxy(), host: proxyHost(getGlobalProxy()) }));
admin.put("/proxy", zValidator("json", z.object({ url: proxyField })), async (c) => {
  await setGlobalProxy(c.req.valid("json").url);
  return c.json({ configured: !!getGlobalProxy(), host: proxyHost(getGlobalProxy()) });
});
// Token budget for the last 24 hours: only where a limit is known (published by the provider, or set on a key).
type MonthlyRow = { providerId: number; provider: string; name: string; intelligence: number; enabled: boolean; budget: number; used: number };
admin.get("/ranking/budget", async (c) => {
  const [ranked, provs, accs, used] = await Promise.all([
    rankedModels(),
    db.select().from(providers),
    db.select().from(accounts).where(eq(accounts.enabled, true)),
    db
      .select({ accountId: usageLogs.accountId, model: usageLogs.upstreamModel, tokens: sql<number>`coalesce(sum(coalesce(${usageLogs.tokensIn}, 0) + coalesce(${usageLogs.tokensOut}, 0)), 0)::int` })
      .from(usageLogs)
      .where(gte(usageLogs.ts, sql`now() - interval '24 hours'`))
      .groupBy(usageLogs.accountId, usageLogs.upstreamModel),
  ]);
  const provOf = new Map(provs.map((p) => [p.id, p]));
  const accProv = new Map(accs.map((a) => [a.id, a.providerId]));
  const usedBy = new Map<string, number>(); // providerId:model
  const usedByProv = new Map<number, number>();
  for (const u of used) {
    const pid = u.accountId == null ? undefined : accProv.get(u.accountId);
    if (pid == null) continue;
    usedBy.set(`${pid}:${u.model}`, (usedBy.get(`${pid}:${u.model}`) ?? 0) + u.tokens);
    usedByProv.set(pid, (usedByProv.get(pid) ?? 0) + u.tokens);
  }
  const items: { name: string; provider: string; limit: number; used: number }[] = [];
  const wholeDone = new Set<number>();
  let unknown = 0;
  for (const m of ranked.filter((x) => x.enabled)) {
    const prov = provOf.get(m.providerId);
    if (!prov) continue;
    const keys = accs.filter((a) => a.providerId === m.providerId);
    const own = Math.max(0, ...keys.map((a) => a.tpd ?? 0));
    const pub = publishedLimits(prov.baseUrl, m.model);
    if (own > 0 || pub?.tpd != null) {
      const whole = own > 0 || pub?.scope === "account";
      if (whole) {
        if (wholeDone.has(m.providerId)) continue;
        wholeDone.add(m.providerId);
        items.push({ name: `${prov.name} (all models)`, provider: prov.name, limit: own || pub!.tpd!, used: usedByProv.get(m.providerId) ?? 0 });
      } else items.push({ name: m.model, provider: prov.name, limit: pub!.tpd!, used: usedBy.get(`${m.providerId}:${m.model}`) ?? 0 });
    } else unknown++;
  }
  const limit = items.reduce((n, i) => n + i.limit, 0);
  const total = items.reduce((n, i) => n + Math.min(i.used, i.limit), 0);

  // Monthly token budget, as freellmapi shows it: each model's published monthly token allowance, times the usable
  // accounts of its provider, against the tokens used on it since the 1st. Models with no published allowance are
  // counted in `unpublished` and not listed.
  const monthRows = await db
    .select({ providerId: modelMonthlyUsage.providerId, model: modelMonthlyUsage.model, tokens: modelMonthlyUsage.tokens })
    .from(modelMonthlyUsage)
    .where(eq(modelMonthlyUsage.month, sql`to_char(now(), 'YYYY-MM')`));
  const usableAccounts = new Map<number, number>();
  for (const a of accs) usableAccounts.set(a.providerId, (usableAccounts.get(a.providerId) ?? 0) + 1);
  const mUsed = (pid: number, model: string | null) => monthRows.filter((r) => r.providerId === pid && (model == null || r.model === model)).reduce((n, r) => n + r.tokens, 0);
  const monthlyRows: MonthlyRow[] = [];
  const noQuota: MonthlyRow[] = []; // every other model: listed with what it has used, but no budget to count against
  const wholeMonthly = new Set<number>();
  for (const m of ranked) {
    const prov = provOf.get(m.providerId);
    if (!prov) continue;
    const pub = publishedLimits(prov.baseUrl, m.model);
    // A monthly figure where the provider states one; otherwise the daily token limit known for this provider (what the
    // Keys page holds: a cap set on a key, or the published one) times 30, as freellmapi does.
    const ownDaily = accs.filter((a) => a.providerId === m.providerId).reduce((n, a) => n + (a.tpd ?? 0), 0);
    const typed = accs.filter((a) => a.providerId === m.providerId).reduce((n, a) => n + parseBudget(a.monthlyTokenBudget), 0); // a monthly budget typed on the key
    const keys = Math.max(1, usableAccounts.get(m.providerId) ?? 1);
    const whole = typed > 0 || ownDaily > 0 || pub?.scope === "account";
    const monthlyLimit = typed > 0 ? typed : ownDaily > 0 ? ownDaily * 30 : pub?.tpmo != null ? pub.tpmo * keys : pub?.tpd != null ? pub.tpd * 30 * keys : null;
    if (monthlyLimit == null) {
      noQuota.push({ providerId: m.providerId, provider: prov.name, name: m.model, intelligence: m.intelligence, enabled: m.enabled, budget: 0, used: mUsed(m.providerId, m.model) });
      continue;
    }
    if (whole) {
      if (wholeMonthly.has(m.providerId)) continue;
      wholeMonthly.add(m.providerId);
      monthlyRows.push({ providerId: m.providerId, provider: prov.name, name: `${prov.name} (all models)`, intelligence: m.intelligence, enabled: m.enabled, budget: monthlyLimit, used: mUsed(m.providerId, null) });
    } else {
      monthlyRows.push({ providerId: m.providerId, provider: prov.name, name: m.model, intelligence: m.intelligence, enabled: m.enabled, budget: monthlyLimit, used: mUsed(m.providerId, m.model) });
    }
  }
  monthlyRows.sort((a, b) => b.intelligence - a.intelligence);
  noQuota.sort((a, b) => b.intelligence - a.intelligence);
  return c.json({ windowHours: 24, items, unknown, limit, used: total, monthly: { rows: monthlyRows, unpublished: noQuota.length, noQuota } });
});
// Test the models that have not been tested yet right now (instead of waiting for the next minute), then re-rank.
admin.post("/ranking/test", (c) => c.json({ started: testNow(), testing: true }));
// Which routing engine picks the model: the original `classic` one, or the `bandit` one added by the redesign.
admin.get("/routing-engine", async (c) => c.json({ engine: await getRoutingEngine(), engines: ROUTING_ENGINES, health: degradationStatus() }));
admin.put("/routing-engine", zValidator("json", z.object({ engine: z.enum(ROUTING_ENGINES) })), async (c) => {
  await setRoutingEngine(c.req.valid("json").engine);
  return c.json({ engine: await getRoutingEngine(), engines: ROUTING_ENGINES });
});
admin.put("/ranking/strategy", zValidator("json", z.object({ strategy: z.enum(RANK_STRATEGIES) })), async (c) => {
  await setRankStrategy(c.req.valid("json").strategy);
  await applyRanking();
  return c.json({ strategy: await getRankStrategy(), models: await rankedModels() });
});
// Drag order for the Manual strategy: the models you placed, first to last. Refused under any other strategy, which order by score.
admin.put("/ranking/order", zValidator("json", z.object({ models: z.array(z.object({ providerId: z.number().int(), model: z.string().min(1) })).max(2000) })), async (c) => {
  if ((await getRankStrategy()) !== "manual") return c.json({ error: "Switch the strategy to Manual to arrange the order yourself" }, 409);
  const inRoute = await saveManualOrder(c.req.valid("json").models);
  return c.json({ inRoute, models: await rankedModels() });
});
admin.put("/ranking/models", zValidator("json", z.object({ models: z.array(z.object({ providerId: z.number().int(), model: z.string().min(1) })).max(2000), enabled: z.boolean() })), async (c) => {
  const b = c.req.valid("json");
  for (const m of b.models) await setModelEnabled(m.providerId, m.model, b.enabled);
  await applyRanking();
  return c.json({ ok: true, changed: b.models.length });
});
admin.put("/ranking/model", zValidator("json", z.object({ providerId: z.number().int(), model: z.string().min(1), enabled: z.boolean() })), async (c) => {
  const b = c.req.valid("json");
  await setModelEnabled(b.providerId, b.model, b.enabled);
  await applyRanking();
  return c.json({ ok: true });
});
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
