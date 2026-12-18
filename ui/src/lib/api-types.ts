// Mirrors the api's responses (api/src/routes/admin.ts). Kept in sync by hand.
export type PlanKind = "free" | "subscription" | "paid"
export type Strategy = "priority" | "round-robin" | "least-used" | "free-first" | "fastest" | "cheapest" | "adaptive" | "quota"

export type AuthMethod = "bearer" | "api-key" | "x-api-key" | "none"
export type AuthOption = { id: string; method: AuthMethod; label: string; hint?: string; secretLabel?: string; optional?: boolean; oauth?: "openrouter"; keyUrl?: string }
export type Provider = { id: number; type: string; name: string; baseUrl: string; enabled: boolean; createdAt: string; requiresKey?: boolean; auth?: AuthOption[] }
export type PresetCategory = "frontier" | "inference" | "aggregator" | "keyless" | "local"
export type Preset = { id: string; name: string; type: string; baseUrl: string; requiresKey: boolean; category: PresetCategory; freeTier?: boolean; note?: string; popular?: boolean; added?: string; caps?: string[]; description?: string; website?: string; keyUrl?: string; setup?: string; params?: { key: string; label: string; placeholder?: string }[]; auth?: AuthOption[] }

export type Account = {
  id: number
  providerId: number
  providerName: string
  label: string
  planKind: PlanKind
  modelAccess: "any" | "free" | "paid"
  enabled: boolean
  rpm: number | null
  rpd: number | null
  tpd?: number | null
  usedRpm: number
  usedRpd: number
  cooldownUntil: string | null
  /** Models of this account that are being skipped for now, after errors or a limit. */
  resting?: { model: string; until: string; status: number | null }[]
  createdAt: string
  monthlyBudgetUsd: number | null
  monthSpendUsd: number
  /** What the provider itself last reported in its rate-limit headers. */
  rlReqLimit: number | null
  rlReqRemaining: number | null
  rlTokLimit: number | null
  rlTokRemaining: number | null
  rlResetAt: string | null
  rlUpdatedAt: string | null
  /** Limits the provider publishes for the whole account, and how big its models' context windows are (detail view only). */
  freeNote?: { note: string; source: string } | null
  published?: { rpm: number; rpd: number | null; source: string } | null
  context?: { models: number; known: number; min: number | null; max: number | null }
}

export type RouteTarget = { context?: number | null; id: number; routeId: number; providerId: number; upstreamModel: string; accountId: number | null; position: number; record?: { total: number; ok: number; avgMs: number | null } | null; agent?: { status: string; note: string | null } | null }
export type Route = { id: number; alias: string; strategy: Strategy; enabled: boolean; auto?: boolean; maxTokens?: number | null; concise?: boolean; createdAt: string; targets: RouteTarget[] }

export type GatewayKey = {
  id: number
  name: string
  revokedAt: string | null
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string | null
  rpm: number | null
  dailyTokens: number | null
  dailyBudgetUsd: number | null
  allowedModels: string[] | null
  usage: { requests: number; tokens: number; cost: number }
}

export type AppAlert = { level: "error" | "warn" | "info"; kind: string; title: string; detail: string; link: string }

export type LogRow = {
  upstreamModel?: string | null; picked?: string | null; tokenParts?: TokenParts | null; savedTokens?: number | null; notes?: string | null // the model that was really called; null on older requests
  id: number
  ts: string
  gatewayKeyId: number | null
  accountId: number | null
  model: string
  status: number
  latencyMs: number
  tokensIn: number | null
  tokensOut: number | null
  error: string | null
  fallbackCount: number
  cost: number | null
}

export type Stats = {
  total: number
  ok: number
  tokensIn: number
  tokensOut: number
  avgLatencyMs: number
  fallbacks: number
  cost: number
  costMonth: number
  unpriced: number
  hourly: { hour: string; total: number; errors: number }[]
  topModels: { model: string; count: number; cost: number }[]
}

export type Settings = {
  version: string
  port: number
  dataDir: string
  masterKeySource: string
  adminProtected: boolean
  authDisabled: boolean
  logRetentionDays: number
  adapters: string[]
}

export const STRATEGY_INFO: Record<Strategy, string> = {
  priority: "Try targets in order; later ones only on failure",
  "round-robin": "Rotate across accounts to spread load",
  "least-used": "Prefer the account with the fewest requests in 24h",
  "free-first": "Free accounts, then subscription, then paid",
  adaptive: "The route's order, moving down models that have been failing or slow",
  fastest: "Prefer the account that answered quickest in the last 24h",
  cheapest: "Prefer the model with the lowest listed price (free first)",
  quota: "Prefer the account with the most of its limits still free",
}

export type AuthStatus = { authDisabled: boolean; setupRequired: boolean; setupTokenRequired: boolean }
export type Role = "admin" | "viewer"
export type Me = { id: number; username: string; role: Role; totpEnabled: boolean; displayName?: string; createdAt?: string }
export type SessionRow = { id: number; userAgent: string; createdAt: string; expiresAt: string; current: boolean }
export type AdminUser = { id: number; username: string; role: Role; totpEnabled: boolean; createdAt: string }
export type SecuritySettings = { adminAllowIps: string[]; gatewayAllowIps: string[]; corsOrigins: string[]; yourIp: string }
export type AuditRow = { id: number; ts: string; actor: string; method: string; path: string; status: number; ip: string | null }

export type WorkingModel = { providerId: number; providerName: string; name: string; model: string; free: boolean; status: "ok" | "untested"; testMs: number | null; testedAt: string | null; accounts: number; accountIds: number[]; contextWindow: number | null; limits: { rpm?: number; rpd?: number; tpm?: number; tpd?: number; source: string; checked: string; scope: "model" | "account" } | null }

export type TokenParts = { system: number; tools: number; history: number; toolResults: number; latest: number }

export type RankStrategy = "balanced" | "smartest" | "fastest" | "reliable" | "manual"
export type RankedModel = { providerId: number; providerName: string; model: string; name: string; free: boolean; enabled: boolean; status: "ok" | "untested"; intelligence: number; speed: number; reliability: number; score: number; rank: number }
export type Ranking = { strategy: RankStrategy; strategies: RankStrategy[]; models: RankedModel[] }
