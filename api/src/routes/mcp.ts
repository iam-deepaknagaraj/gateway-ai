/**
 * A small MCP server (streamable HTTP, no session) so an AI assistant can look at the gateway: its models, limits and recent
 * requests. Reading needs a gateway key or an admin sign-in.
 */
import { getCompression } from "../gateway/compression/settings.js";
import { compressionStats } from "../gateway/compression/stats.js";
import { VERSION } from "../lib/version.js";
import type { Context } from "hono";
import { and, desc, eq, gt, gte, isNull, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { accounts, gatewayKeys, modelLimits, providers, sessions, usageLogs, users } from "../db/schema.js";
import { safeEqual } from "../lib/admin-auth.js";
import { sha256 } from "../lib/crypto.js";
import { workingModels } from "../gateway/model-overview.js";
import { RANK_STRATEGIES, applyRanking, getRankStrategy, rankedModels, setRankStrategy } from "../gateway/ranking.js";
import { getRoutingEngine } from "../lib/app-settings.js";
import { getRoutingSettings } from "../lib/routing-settings.js";
import { activeCooldowns } from "../gateway/quota/cooldowns.js";
import { cacheSize } from "../lib/response-cache.js";
import { getSaver } from "../lib/app-settings.js";
import { v1 } from "./v1.js";

/** keyId set: a gateway key, which only sees its own requests. admin: may change things. */
type Caller = { keyId: number | null; admin: boolean; token?: string };

async function who(c: Context): Promise<Caller | null> {
  const token = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  if (process.env.ADMIN_TOKEN && safeEqual(token, process.env.ADMIN_TOKEN)) return { keyId: null, admin: true, token };
  if (token.startsWith("ar-")) {
    const [k] = await db.select().from(gatewayKeys).where(and(eq(gatewayKeys.keyHash, sha256(token)), isNull(gatewayKeys.revokedAt)));
    return k && !(k.expiresAt && k.expiresAt.getTime() <= Date.now()) ? { keyId: k.id, admin: false, token } : null;
  }
  const [s] = await db.select({ role: users.role }).from(sessions).innerJoin(users, eq(users.id, sessions.userId)).where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date())));
  return s ? { keyId: null, admin: s.role !== "viewer", token } : null;
}

type Args = Record<string, unknown>;
type Tool = { description: string; input?: Record<string, { type: string; description: string }>; required?: string[]; changes?: boolean; run: (args: Args, caller: Caller) => Promise<unknown> };

const TOOLS: Record<string, Tool> = {
  free_models: {
    description: "Models you can use for free right now, with their context size and the limits their provider publishes (when it does).",
    input: { provider: { type: "string", description: "Only this provider, e.g. Groq" }, limit: { type: "integer", description: "How many, up to 200 (default 50)" } },
    run: async (a) => {
      const only = typeof a.provider === "string" ? a.provider.toLowerCase() : "";
      return (await workingModels())
        .filter((m) => m.free && (!only || m.providerName.toLowerCase() === only))
        .slice(0, Math.min(Math.max(Number(a.limit) || 50, 1), 200))
        .map((m) => ({ model: m.name, tested: m.status === "ok", context: m.contextWindow, limits: m.limits ? { rpm: m.limits.rpm, rpd: m.limits.rpd, tpm: m.limits.tpm, tpd: m.limits.tpd, source: m.limits.source } : null }));
    },
  },
  list_resting: {
    description: "Models that are resting after an error or a used-up limit, and until when (UTC).",
    run: async () => {
      const rows = await db
        .select({ provider: providers.name, model: modelLimits.model, status: modelLimits.status, until: modelLimits.cooldownUntil })
        .from(modelLimits)
        .innerJoin(accounts, eq(accounts.id, modelLimits.accountId))
        .innerJoin(providers, eq(providers.id, accounts.providerId))
        .where(gt(modelLimits.cooldownUntil, new Date()));
      return rows;
    },
  },
  recent_requests: {
    description: "The latest requests through the gateway with their status, time and error.",
    input: { limit: { type: "integer", description: "How many, up to 50 (default 10)" }, errors_only: { type: "boolean", description: "Only failed ones" } },
    run: async (a, caller) =>
      db
        .select({ time: usageLogs.ts, asked: usageLogs.model, answeredBy: usageLogs.upstreamModel, status: usageLogs.status, ms: usageLogs.latencyMs, error: usageLogs.error })
        .from(usageLogs)
        .where(and(caller.keyId == null ? undefined : eq(usageLogs.gatewayKeyId, caller.keyId), a.errors_only === true ? gte(usageLogs.status, 300) : undefined))
        .orderBy(desc(usageLogs.id))
        .limit(Math.min(Math.max(Number(a.limit) || 10, 1), 50)),
  },
  usage_summary: {
    description: "Requests, failures and tokens per model over the last hours.",
    input: { hours: { type: "integer", description: "Default 24" } },
    run: async (a, caller) => {
      const since = new Date(Date.now() - Math.min(Math.max(Number(a.hours) || 24, 1), 24 * 90) * 3_600_000);
      return db
        .select({
          model: usageLogs.upstreamModel,
          requests: sql<number>`count(*)::int`,
          failed: sql<number>`count(*) filter (where ${usageLogs.status} >= 300)::int`,
          tokensIn: sql<number>`coalesce(sum(${usageLogs.tokensIn}), 0)::int`,
          tokensOut: sql<number>`coalesce(sum(${usageLogs.tokensOut}), 0)::int`,
        })
        .from(usageLogs)
        .where(and(gte(usageLogs.ts, since), caller.keyId == null ? undefined : eq(usageLogs.gatewayKeyId, caller.keyId)))
        .groupBy(usageLogs.upstreamModel);
    },
  },
  chat: {
    description: "Ask the gateway a question and get the answer, using any route name, \"auto\", or Provider/model. Uses your own key's limits.",
    input: { prompt: { type: "string", description: "What to ask" }, model: { type: "string", description: "Route, auto, auto:smart, or Provider/model (default auto)" }, max_tokens: { type: "integer", description: "Longest answer, default 500" } },
    required: ["prompt"],
    run: async (a, caller) => {
      if (!caller.token) throw new Error("No key to ask with");
      const res = await v1.request("/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${caller.token}` },
        body: JSON.stringify({ model: typeof a.model === "string" && a.model ? a.model : "auto", messages: [{ role: "user", content: String(a.prompt) }], max_tokens: Math.min(Math.max(Number(a.max_tokens) || 500, 1), 4000), stream: false }),
      });
      const j = (await res.json()) as { choices?: { message?: { content?: string } }[]; error?: { message?: string } };
      if (!res.ok) throw new Error(j.error?.message ?? `The gateway answered ${res.status}`);
      return { answer: j.choices?.[0]?.message?.content ?? "", answeredBy: decodeURIComponent(res.headers.get("x-ai-routes-model") ?? ""), provider: decodeURIComponent(res.headers.get("x-ai-routes-provider") ?? "") };
    },
  },
  list_models: {
    description: "The models that can be used right now, best first, with their rank, size, context size and whether they handle tools and images.",
    input: { limit: { type: "integer", description: "How many, up to 200 (default 30)" }, tools: { type: "boolean", description: "Only models that handle tool calls" } },
    run: async (a) =>
      (await rankedModels())
        .filter((m) => m.enabled && (a.tools !== true || m.tools))
        .slice(0, Math.min(Math.max(Number(a.limit) || 30, 1), 200))
        .map((m) => ({ model: m.name, rank: m.rank, size: m.catalog?.sizeLabel ?? null, tested: m.status === "ok", free: m.free, context: m.contextWindow, tools: m.tools, vision: m.vision, notes: m.notes?.length ? m.notes : undefined })),
  },
  provider_health: {
    description: "Each provider with its keys, and what is resting right now and why.",
    run: async () => {
      const [provs, accs, rests] = await Promise.all([db.select().from(providers), db.select().from(accounts), activeCooldowns()]);
      return provs.map((p) => {
        const mine = accs.filter((a) => a.providerId === p.id);
        const resting = rests.filter((r) => r.providerId === p.id);
        return { provider: p.name, enabled: p.enabled, keys: mine.length, keysEnabled: mine.filter((a) => a.enabled).length, resting: resting.map((r) => ({ model: r.model, why: r.source, until: new Date(r.expiresAt).toISOString() })) };
      });
    },
  },
  routing_info: {
    description: "How requests are routed now: the engine, the ranking strategy and the routing settings.",
    run: async () => ({ engine: await getRoutingEngine(), rankStrategy: await getRankStrategy(), strategies: RANK_STRATEGIES, settings: await getRoutingSettings() }),
  },
  compression_stats: {
    description: "What prompt compression has saved since the server started: requests, estimated tokens, and per engine.",
    run: async () => ({ mode: (await getCompression()).mode, ...compressionStats() }),
  },
  cache_info: {
    description: "Whether repeated requests are answered from memory, and how many answers are kept.",
    run: async () => ({ responseCache: (await getSaver()).responseCache, answersKept: cacheSize() }),
  },
  set_strategy: {
    description: "Change the ranking strategy that the auto model follows (balanced, smartest, fastest, reliable, manual). Needs an admin sign-in.",
    input: { strategy: { type: "string", description: "One of: balanced, smartest, fastest, reliable, manual" } },
    required: ["strategy"],
    changes: true,
    run: async (a) => {
      const s = String(a.strategy);
      if (!(RANK_STRATEGIES as readonly string[]).includes(s)) throw new Error(`Choose one of: ${RANK_STRATEGIES.join(", ")}`);
      await setRankStrategy(s as (typeof RANK_STRATEGIES)[number]);
      await applyRanking();
      return { strategy: await getRankStrategy() };
    },
  },
};

const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export async function mcp(c: Context) {
  const caller = await who(c);
  if (!caller) return c.json({ error: { message: "Send a gateway key as Authorization: Bearer ar-…", type: "authentication_error" } }, 401);
  const msg = (await c.req.json().catch(() => null)) as { id?: string | number; method?: string; params?: Args } | null;
  if (!msg || typeof msg.method !== "string") return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Not a JSON-RPC request" } }, 400);
  if (msg.id === undefined) return c.body(null, 202); // a notification needs no answer
  const reply = (result: unknown) => c.json({ jsonrpc: "2.0", id: msg.id, result });
  const fail = (code: number, message: string) => c.json({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
  // a gateway key is never offered the tools that change things
  const usable = Object.entries(TOOLS).filter(([, t]) => caller.admin || !t.changes);

  if (msg.method === "initialize") {
    const asked = String(msg.params?.protocolVersion);
    return reply({ protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "ai-routes", version: VERSION } });
  }
  if (msg.method === "ping") return reply({});
  if (msg.method === "tools/list") return reply({ tools: usable.map(([name, t]) => ({ name, description: t.description, inputSchema: { type: "object", properties: t.input ?? {}, ...(t.required ? { required: t.required } : {}) } })) });
  if (msg.method === "tools/call") {
    const tool = usable.find(([name]) => name === msg.params?.name)?.[1];
    if (!tool) return fail(-32602, `Unknown tool, or one that needs admin rights: ${msg.params?.name}`);
    const args = (msg.params?.arguments ?? {}) as Args;
    const missing = tool.required?.find((k) => args[k] === undefined);
    try {
      if (missing) throw new Error(`"${missing}" is required`);
      const out = await tool.run(args, caller);
      if (tool.changes) console.log(`[mcp] ${String(msg.params?.name)} ${JSON.stringify(args)}`);
      return reply({ content: [{ type: "text", text: JSON.stringify(out, null, 1) }] });
    } catch (e) {
      return reply({ content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true });
    }
  }
  return fail(-32601, `Unknown method ${msg.method}`);
}
