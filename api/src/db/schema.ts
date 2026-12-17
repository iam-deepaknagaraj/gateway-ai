import { pgTable, serial, text, boolean, integer, doublePrecision, timestamp, index, unique, jsonb } from "drizzle-orm/pg-core";

export const providers = pgTable("providers", {
  id: serial("id").primaryKey(),
  type: text("type").notNull().default("openai-compat"),
  name: text("name").notNull(),
  baseUrl: text("base_url").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const gatewayKeys = pgTable("gateway_keys", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  revokedAt: timestamp("revoked_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  // Optional limits (null = no limit)
  rpm: integer("rpm"), // requests per minute
  dailyTokens: integer("daily_tokens"), // tokens in the last 24 hours
  dailyBudgetUsd: doublePrecision("daily_budget_usd"), // estimated spend in the last 24 hours
  allowedModels: text("allowed_models").array(), // route aliases or provider/model names; "Groq/*" allowed; null = everything
  expiresAt: timestamp("expires_at"),
  lastUsedAt: timestamp("last_used_at"),
});

export const usageLogs = pgTable("usage_logs", {
  id: serial("id").primaryKey(),
  ts: timestamp("ts").notNull().defaultNow(),
  gatewayKeyId: integer("gateway_key_id"),
  accountId: integer("account_id"),
  model: text("model").notNull(),
  status: integer("status").notNull(),
  upstreamModel: text("upstream_model"), // the model that was actually called; `model` is what the client asked for
  latencyMs: integer("latency_ms").notNull(),
  ttftMs: integer("ttft_ms"), // streamed answers only: time until the first words arrived
  tokensIn: integer("tokens_in"),
  tokensOut: integer("tokens_out"),
  error: text("error"),
  fallbackCount: integer("fallback_count").notNull().default(0),
  cost: doublePrecision("cost"), // estimated USD, null when the model's price is unknown
  picked: text("picked"), // for the "auto" model: which route was chosen, and why
  tokenParts: jsonb("token_parts").$type<{ system: number; tools: number; history: number; toolResults: number; latest: number }>(), // estimated
  notes: text("notes"), // what the gateway did to help: tool call repaired, hand-over note added
  savedTokens: integer("saved_tokens"), // estimated tokens not spent: the sum of `savings`
  savedUsd: doublePrecision("saved_usd"), // what the tokens in `savings` would have cost as input; null when the model has no known price
  savings: jsonb("savings").$type<{ toolOutput?: number; tools?: number; repeats?: number; cache?: number }>(), // the same, by what saved them
  conversation: text("conversation"), // a hash that groups the requests of one conversation; holds no words
}, (t) => [index("usage_logs_account_ts").on(t.accountId, t.ts), index("usage_logs_key_ts").on(t.gatewayKeyId, t.ts)]);

export const routes = pgTable("routes", {
  id: serial("id").primaryKey(),
  alias: text("alias").notNull().unique(),
  strategy: text("strategy").notNull().default("priority"),
  enabled: boolean("enabled").notNull().default(true),
  auto: boolean("auto").notNull().default(false), // created by "Automatic routes", which may rebuild it
  maxTokens: integer("max_tokens"), // default cap on the length of an answer, for requests that set none (null = no cap)
  concise: boolean("concise").notNull().default(false), // add a short "answer briefly" note to requests
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const routeTargets = pgTable("route_targets", {
  id: serial("id").primaryKey(),
  routeId: integer("route_id").notNull().references(() => routes.id, { onDelete: "cascade" }),
  providerId: integer("provider_id").notNull().references(() => providers.id, { onDelete: "cascade" }),
  upstreamModel: text("upstream_model").notNull(),
  accountId: integer("account_id").references(() => accounts.id, { onDelete: "cascade" }), // null = any account of provider
  position: integer("position").notNull().default(0),
});

export const accounts =pgTable("accounts", {
  id: serial("id").primaryKey(),
  providerId: integer("provider_id").notNull().references(() => providers.id, { onDelete: "cascade" }),
  label: text("label").notNull(),
  encryptedCredential: text("encrypted_credential").notNull(),
  authMethod: text("auth_method"), // how the credential is sent: bearer | api-key | x-api-key | none (null = the provider's default)
  autoCheck: boolean("auto_check").notNull().default(false), // periodically test the models and switch off the ones that fail
  autoSync: boolean("auto_sync").notNull().default(true), // keep the model list in step with the provider in the background
  modelsSyncedAt: timestamp("models_synced_at"),
  modelAccess: text("model_access").notNull().default("any"), // any | free | paid: which of the provider's models this account may serve
  planKind: text("plan_kind").notNull().default("free"),
  enabled: boolean("enabled").notNull().default(true),
  rpm: integer("rpm"), // requests/minute cap (null = unlimited)
  rpd: integer("rpd"), // requests/day cap (null = unlimited)
  tpd: integer("tpd"), // tokens/day cap, sent and received together (null = unlimited)
  cooldownUntil: timestamp("cooldown_until"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  monthlyBudgetUsd: doublePrecision("monthly_budget_usd"), // stop using this account once this month's estimated spend reaches it
  // What the provider itself last reported in its rate-limit headers
  rlReqLimit: integer("rl_req_limit"),
  rlReqRemaining: integer("rl_req_remaining"),
  rlTokLimit: integer("rl_tok_limit"),
  rlTokRemaining: integer("rl_tok_remaining"),
  rlResetAt: timestamp("rl_reset_at"),
  rlUpdatedAt: timestamp("rl_updated_at"),
});

/** What the gateway has learnt about one model on one account: when it may be tried again, and its token allowance. */
export const modelLimits = pgTable(
  "model_limits",
  {
    id: serial("id").primaryKey(),
    accountId: integer("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
    model: text("model").notNull(),
    cooldownUntil: timestamp("cooldown_until"),
    status: integer("status"), // the error that rested it
    strikes: integer("strikes").notNull().default(0), // failures in a row
    tokLimit: integer("tok_limit"), // from the provider's rate-limit headers
    tokRemaining: integer("tok_remaining"),
    tokResetAt: timestamp("tok_reset_at"),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [unique("model_limits_account_model").on(t.accountId, t.model)],
);

// Admin UI accounts. Passwords are scrypt-hashed; sessions store only a SHA-256 of the bearer token.
export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  displayName: text("display_name").notNull().default(""), // the name shown in the UI; the username is what signs in
  passwordHash: text("password_hash").notNull(),
  role: text("role").notNull().default("admin"), // "admin" = full access, "viewer" = read-only
  totpSecret: text("totp_secret"), // encrypted; set while two-factor is being set up or on
  totpEnabled: boolean("totp_enabled").notNull().default(false),
  totpLastStep: integer("totp_last_step"), // last accepted 30-second step, so a code can't be reused
  recoveryHashes: text("recovery_hashes").array().notNull().default([]), // SHA-256 of unused one-time recovery codes
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Who changed what in the admin API. Never stores request bodies (they can hold keys and passwords).
export const auditLog = pgTable("audit_log", {
  id: serial("id").primaryKey(),
  ts: timestamp("ts").notNull().defaultNow(),
  actor: text("actor").notNull(),
  method: text("method").notNull(),
  path: text("path").notNull(),
  status: integer("status").notNull(),
  ip: text("ip"),
});

// Small key/value store for settings edited in the UI (IP allow-lists, CORS origins).
// Requests that failed, kept only while "replay" is switched on. Encrypted; newest few, for a day.
export const failedRequests = pgTable("failed_requests", {
  logId: integer("log_id").primaryKey(),
  body: text("body").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const sessions = pgTable("sessions", {
  id: serial("id").primaryKey(),
  tokenHash: text("token_hash").notNull().unique(),
  userAgent: text("user_agent").notNull().default(""), // which browser signed in, for the list on the Profile page
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// The provider's model list as last synced for one account, with the user's per-model on/off switch.
// New models appear enabled; models the provider drops are kept (available=false) so a switch survives a hiccup.
export const accountModels = pgTable(
  "account_models",
  {
    id: serial("id").primaryKey(),
    accountId: integer("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
    model: text("model").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    available: boolean("available").notNull().default(true),
    free: boolean("free"), // true/false when the provider publishes pricing, null otherwise
    priceIn: doublePrecision("price_in"), // USD per 1M input tokens (from the provider, or set by hand)
    priceOut: doublePrecision("price_out"),
    priceManual: boolean("price_manual").notNull().default(false), // true = set by hand, sync leaves it alone
    contextWindow: integer("context_window"), // max tokens (prompt + reply) when the provider publishes it
    testStatus: text("test_status"), // last test: "ok" | "fail" | null (never tested)
  testedAt: timestamp("tested_at"),
  testMs: integer("test_ms"),
  testError: text("test_error"),
  autoDisabled: boolean("auto_disabled").notNull().default(false), // switched off by a check, so a later pass can switch it back on
    agentStatus: text("agent_status"), // coding-agent test: "ok" | "fail" | null (not tested)
    agentNote: text("agent_note"),
    agentAt: timestamp("agent_at"),
  isNew: boolean("is_new").notNull().default(false), // added by a later sync, not the first one
    firstSeen: timestamp("first_seen").notNull().defaultNow(),
  },
  (t) => [unique("account_models_account_model").on(t.accountId, t.model)],
);
