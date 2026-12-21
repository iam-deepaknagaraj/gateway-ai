import { egressFetch } from "../lib/egress.js";
/** How a credential is sent upstream. "bearer" = Authorization: Bearer, "api-key" = Azure-style api-key header, "x-api-key" = Anthropic-style header, "none" = nothing. */
export type AuthMethod = "bearer" | "api-key" | "x-api-key" | "none";
export const AUTH_METHODS: AuthMethod[] = ["bearer", "api-key", "x-api-key", "none"];

/** The auth headers for a credential. `fallback` is the adapter's own default when the account has no explicit method. */
export function authHeaders(method: string | null | undefined, key: string, fallback: AuthMethod = "bearer", anonymousToken = ""): Record<string, string> {
  const m = (AUTH_METHODS as string[]).includes(method ?? "") ? (method as AuthMethod) : fallback;
  if (m === "none") return anonymousToken ? { authorization: `Bearer ${anonymousToken}` } : {}; // LLM7-style services document a dummy token
  if (m === "api-key") return key ? { "api-key": key } : {};
  if (m === "x-api-key") return key ? { "x-api-key": key } : {};
  return key || anonymousToken ? { authorization: `Bearer ${key || anonymousToken}` } : {};
}

export interface ChatCtx {
  baseUrl: string;
  apiKey: string;
  /** AuthMethod chosen on the account; undefined = the adapter's default. */
  auth?: string | null;
  model: string; // upstream model name
  body: Record<string, unknown>; // the client's OpenAI-format request
  signal?: AbortSignal;
}

/**
 * An adapter talks to one upstream API style. `chat` always returns an OpenAI-shaped Response:
 * - success: JSON chat.completion, or an OpenAI SSE stream (ending in `data: [DONE]`)
 * - failure: a non-ok Response whose status (and Retry-After) mirror the upstream, body `{error:{message,type}}`
 */
export interface Adapter {
  type: string;
  requiresKey: boolean;
  chat(ctx: ChatCtx): Promise<Response>;
  /** POST any other OpenAI endpoint (/embeddings, /images/generations, /audio/...). Missing on APIs that have none of them. */
  post?(path: string, ctx: { baseUrl: string; apiKey: string; auth?: string | null; body: string | FormData; signal?: AbortSignal }): Promise<Response>;
  listModels(baseUrl: string, apiKey: string, auth?: string | null): Promise<string[]>;
  listModelInfo(baseUrl: string, apiKey: string, auth?: string | null): Promise<ModelInfo[]>;
}

export const trimUrl = (u: string) => u.replace(/\/+$/, "");

/** Thrown by listModels when the upstream answers with an error, so callers can explain why (bad key vs. down). */
export class UpstreamError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** One model from a provider's list. free: true/false when the provider says so (pricing or a ":free" id), null when it doesn't. */
export interface ModelInfo {
  id: string;
  free: boolean | null;
  /** USD per 1M input / output tokens when the provider publishes prices. */
  priceIn?: number | null;
  priceOut?: number | null;
  /** Max context length in tokens when the provider publishes it. */
  contextWindow?: number | null;
  /** true when the list is a built-in guess because the provider has no model-list endpoint */
  assumed?: boolean;
}

type RawModel = { id?: string; name?: string; context_length?: number; context_window?: number; max_context_length?: number; max_model_len?: number; top_provider?: { context_length?: number }; pricing?: { prompt?: string | number; completion?: string | number }; usage_based_only?: boolean; isFree?: boolean; free?: unknown; cost?: { text?: { input?: { price?: number }; output?: { price?: number } } } };

/** Any other non-zero price in an OpenRouter-style pricing object, however deeply it is nested. */
const chargesOtherwise = (price: unknown): boolean =>
  price != null && typeof price === "object" ? Object.values(price).some(chargesOtherwise) : Number(price) > 0;

function freeFlag(m: RawModel, id: string): boolean | null {
  if (typeof m.isFree === "boolean") return m.isFree; // Kilo: authoritative (a ":free" alias can still need sign-in)
  if (typeof m.free === "boolean") return m.free; // LLM Gateway says so itself
  const zen = m.cost?.text; // OpenCode Zen publishes prices per model
  if (zen?.input?.price != null && zen?.output?.price != null) return zen.input.price === 0 && zen.output.price === 0;
  if (id.endsWith(":free")) return true;
  const pr = m.pricing;
  // Speech, image and video models cost nothing "per token" but are billed per second, character or picture.
  if (pr && pr.prompt != null && pr.completion != null) return Number(pr.prompt) === 0 && Number(pr.completion) === 0 && !chargesOtherwise(pr);
  // LLM7-style flag: models that are not usage-based are covered by the free allowance; usage-based ones need a funded key.
  if (typeof m.usage_based_only === "boolean") return !m.usage_based_only;
  return null;
}

/** Prices per 1M tokens from whatever shape the provider publishes (OpenRouter-style per-token strings, or OpenCode Zen per-1M numbers). */
function prices(m: RawModel): { priceIn: number | null; priceOut: number | null } {
  const zen = m.cost?.text;
  if (zen?.input?.price != null && zen?.output?.price != null) return { priceIn: zen.input.price, priceOut: zen.output.price };
  const pr = m.pricing;
  if (pr && pr.prompt != null && pr.completion != null) {
    const a = Number(pr.prompt) * 1e6;
    const b = Number(pr.completion) * 1e6;
    if (Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b >= 0) return { priceIn: Math.round(a * 1e4) / 1e4, priceOut: Math.round(b * 1e4) / 1e4 };
  }
  return { priceIn: null, priceOut: null };
}

/** Context size from the many names providers use for it. */
function contextOf(m: RawModel): number | null {
  const n = m.context_length ?? m.context_window ?? m.max_context_length ?? m.max_model_len ?? m.top_provider?.context_length;
  return typeof n === "number" && Number.isFinite(n) && n >= 256 ? Math.round(n) : null;
}

/** The provider's own words from an error body, which often say what to do ("add credit", "enable the API"). */
function providerSays(body: string): string {
  const found = /"(?:message|detail|error)"\s*:\s*"([^"]{3,140})/.exec(body)?.[1];
  return found ? `: ${found}` : "";
}

/** GET {baseUrl}/models. Throws UpstreamError on a non-2xx answer. */
export async function fetchModelInfos(baseUrl: string, headers: Record<string, string>): Promise<ModelInfo[]> {
  if (baseUrl.includes("models.github.ai")) throw new UpstreamError(410, "GitHub Models was shut down on July 30, 2026, so no token will work. Delete this provider.");
  const r = await egressFetch(`${trimUrl(baseUrl)}/models`, { headers, signal: AbortSignal.timeout(8000) });
  if (!r.ok) {
    const text = (await r.text().catch(() => "")).slice(0, 160).replace(/\s+/g, " ");
    throw new UpstreamError(r.status, r.status === 401 || r.status === 403 ? `Key rejected (HTTP ${r.status})${providerSays(text)}` : `HTTP ${r.status}${text ? `: ${text}` : ""}`);
  }
  const j = (await r.json().catch(() => null)) as { data?: RawModel[]; models?: RawModel[] } | RawModel[] | null;
  const list = Array.isArray(j) ? j : (j?.data ?? j?.models);
  // A cut-off or unexpected reply is a failure, not a provider with no models.
  if (!Array.isArray(list)) throw new UpstreamError(502, "The provider's model list could not be read");
  const seen = new Map<string, ModelInfo>();
  for (const m of list) {
    const id = m.id ?? m.name;
    if (id && !seen.has(id)) seen.set(id, { id, free: freeFlag(m, id), ...prices(m), contextWindow: contextOf(m) });
  }
  return [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export const fetchModelIds = async (baseUrl: string, headers: Record<string, string>) => (await fetchModelInfos(baseUrl, headers)).map((m) => m.id);

export type ModelAccess = "any" | "free" | "paid";

/** A model counts as free if the provider says so, otherwise if the account itself is on a free plan. */
export const isFreeModel = (info: Pick<ModelInfo, "free"> | undefined, planKind: string) => info?.free ?? planKind === "free";

export const accessAllows = (access: string, free: boolean) => access === "any" || (access === "free" ? free : !free);
