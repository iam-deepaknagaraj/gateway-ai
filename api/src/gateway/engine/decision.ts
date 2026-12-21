import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import { appSettings } from "../../db/schema.js";

/**
 * Decision routing (opt-in). A small model you choose reads the latest user message and names the preset that serves it best:
 * smartest, fastest, balanced or reliable. That preset's weights then order the models for this one request. Whenever the
 * decision is unsure, slow, unavailable or malformed, the request is routed as `balanced`, so a decision can never block one.
 */
export const PRESETS = ["smartest", "fastest", "balanced", "reliable"] as const;
export type Preset = (typeof PRESETS)[number];
export type DecisionSettings = { enabled: boolean; model: string | null; minConfidence: number; timeoutMs: number };
export type Decision = { preset: Preset; fallback: null | "low-confidence" | "slow" | "no-model" | "failed" | "cached-failure" };

const KEY = "decision";
const TTL = 30 * 60_000;
const MAX_CACHE = 500;
const DEFAULTS: DecisionSettings = { enabled: false, model: null, minConfidence: 0.5, timeoutMs: 1500 };

export function sanitizeDecision(raw: unknown, base: DecisionSettings = DEFAULTS): DecisionSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const model = typeof r.model === "string" && r.model.includes("/") && r.model.length <= 200 ? r.model.trim() : "model" in r ? null : base.model;
  return {
    enabled: typeof r.enabled === "boolean" ? r.enabled : base.enabled,
    model,
    minConfidence: typeof r.minConfidence === "number" && r.minConfidence >= 0 && r.minConfidence <= 1 ? r.minConfidence : base.minConfidence,
    timeoutMs: typeof r.timeoutMs === "number" && Number.isInteger(r.timeoutMs) && r.timeoutMs >= 200 && r.timeoutMs <= 10_000 ? r.timeoutMs : base.timeoutMs,
  };
}
export async function getDecision(): Promise<DecisionSettings> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, KEY));
  try {
    return sanitizeDecision(row ? JSON.parse(row.value) : {});
  } catch {
    return DEFAULTS;
  }
}
export async function setDecision(patch: unknown): Promise<DecisionSettings> {
  const next = sanitizeDecision(patch, await getDecision());
  const value = JSON.stringify(next);
  await db.insert(appSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  return next;
}

export const QUESTION = `Pick the best way to serve the user's message. Answer with JSON only: {"choice":"smartest|fastest|balanced|reliable","confidence":0.0-1.0}. smartest = hard reasoning, long or careful work. fastest = a short, simple question. reliable = an agent using tools or a job that must not fail. balanced = anything else.`;

/** Reads `{"choice": ..., "confidence": ...}` out of a model's reply, tolerating text around it. */
export function parseChoice(text: string): { preset: Preset; confidence: number } | null {
  const m = text.match(/\{[^{}]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as { choice?: unknown; confidence?: unknown };
    const preset = PRESETS.find((p) => p === String(j.choice).toLowerCase());
    const confidence = typeof j.confidence === "number" ? j.confidence : Number(j.confidence);
    return preset && Number.isFinite(confidence) ? { preset, confidence: Math.min(Math.max(confidence, 0), 1) } : null;
  } catch {
    return null;
  }
}

const cache = new Map<string, { at: number; decision: Decision }>();
export const clearDecisionCache = () => cache.clear();

/** The text the decision is about: the newest user message, cut short. */
export function lastUserText(body: Record<string, unknown>): string {
  const msgs = Array.isArray(body.messages) ? (body.messages as { role?: string; content?: unknown }[]) : [];
  const m = [...msgs].reverse().find((x) => x.role === "user");
  const c = m?.content;
  const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((p: { text?: string }) => (typeof p?.text === "string" ? p.text : "")).join("\n") : "";
  return text.trim().slice(0, 1500);
}

/** `ask` sends the question and the message to the decision model and returns its text (or null). */
export async function decide(text: string, s: DecisionSettings, ask: (question: string, text: string) => Promise<string | null>, now = Date.now()): Promise<Decision> {
  if (!s.enabled || !s.model) return { preset: "balanced", fallback: "no-model" };
  if (!text) return { preset: "balanced", fallback: null };
  const key = createHash("sha256").update(`${s.model}\n${text}`).digest("hex");
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL) return hit.decision;
  let decision: Decision;
  const slow = Symbol("slow");
  try {
    const out = await Promise.race([ask(QUESTION, text), new Promise<typeof slow>((r) => setTimeout(() => r(slow), s.timeoutMs))]);
    if (out === slow) decision = { preset: "balanced", fallback: "slow" };
    else {
      const parsed = out ? parseChoice(out) : null;
      decision = !parsed ? { preset: "balanced", fallback: "failed" } : parsed.confidence < s.minConfidence ? { preset: "balanced", fallback: "low-confidence" } : { preset: parsed.preset, fallback: null };
    }
  } catch {
    decision = { preset: "balanced", fallback: "failed" };
  }
  // a slow or failed answer is not remembered: the next turn may find the model well again
  if (decision.fallback !== "slow" && decision.fallback !== "failed") {
    cache.set(key, { at: now, decision });
    if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value!);
  }
  return decision;
}

export const decisionHeader = (d: Decision) => (d.fallback ? `balanced; fallback=${d.fallback}` : d.preset);
