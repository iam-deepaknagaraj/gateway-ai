import { egressFetch } from "../lib/egress.js";
import { authHeaders, fetchModelIds, fetchModelInfos, trimUrl, UpstreamError, type Adapter } from "./types.js";

/** Any OpenAI-compatible API (OpenAI, Groq, OpenRouter, Cerebras, Mistral, Gemini's compat endpoint, Ollama…). */
// anonymousToken: sent as the bearer when no key is stored (some keyless services, e.g. LLM7, document a dummy token).
/** Some IDEs add `media_type` beside an image's url. It isn't part of the OpenAI format, and strict providers refuse it. */
function cleanImages(body: Record<string, unknown>) {
  if (!Array.isArray(body.messages)) return {};
  return {
    messages: body.messages.map((m: any) =>
      Array.isArray(m?.content)
        ? {
            ...m,
            content: m.content.map((p: any) => {
              if (p?.type !== "image_url" || typeof p.image_url !== "object") return p;
              const { media_type: _drop, ...image_url } = p.image_url;
              return { ...p, image_url };
            }),
          }
        : m,
    ),
  };
}

/**
 * Gemini 3 refuses a tool call in the history without the "thought signature" it issued. Calls made by another model, and
 * editors that drop the extra field, have none; Google documents this stand-in for exactly that case.
 */
export function signToolCalls(baseUrl: string, messages: unknown) {
  // by host name: the same text elsewhere in an address is not Google
  if (URL.parse(baseUrl)?.hostname !== "generativelanguage.googleapis.com" || !Array.isArray(messages)) return {};
  return {
    messages: messages.map((m: any) =>
      Array.isArray(m?.tool_calls)
        ? { ...m, tool_calls: m.tool_calls.map((t: any) => (t?.extra_content?.google?.thought_signature ? t : { ...t, extra_content: { ...t?.extra_content, google: { ...t?.extra_content?.google, thought_signature: "skip_thought_signature_validator" } } })) }
        : m,
    ),
  };
}

export function openaiCompat(type = "openai-compat", requiresKey = true, anonymousToken = ""): Adapter {
  const headers = (apiKey: string, auth?: string | null): Record<string, string> => ({
    "content-type": "application/json",
    ...authHeaders(auth, apiKey, "bearer", anonymousToken),
  });
  return {
    type,
    requiresKey,
    chat: ({ baseUrl, apiKey, auth, model, body, signal }) => {
      const clean = { ...body, ...cleanImages(body) };
      return egressFetch(`${trimUrl(baseUrl)}/chat/completions`, {
        method: "POST",
        headers: headers(apiKey, auth),
        body: JSON.stringify({ ...clean, ...signToolCalls(baseUrl, clean.messages), model }),
        signal,
      });
    },
    post: (path, { baseUrl, apiKey, auth, body, signal }) => {
      const h = headers(apiKey, auth);
      if (typeof body !== "string") delete h["content-type"]; // multipart: fetch sets the boundary itself
      return egressFetch(postUrl(baseUrl, path), { method: "POST", headers: h, body, signal });
    },
    listModels: (baseUrl, apiKey, auth) => fetchModelIds(baseUrl, headers(apiKey, auth)),
    listModelInfo: (baseUrl, apiKey, auth) => fetchModelInfos(baseUrl, headers(apiKey, auth)),
  };
}

// Models Cloudflare's unified endpoint accepts as provider/model. Used when the gateway doesn't expose a model list.
const CLOUDFLARE_COMMON = [
  "openai/gpt-4o-mini",
  "openai/gpt-4o",
  "openai/gpt-4.1",
  "anthropic/claude-sonnet-4-5",
  "anthropic/claude-haiku-4-5",
  "google-ai-studio/gemini-2.5-flash",
  "google-ai-studio/gemini-2.5-pro",
  "groq/llama-3.3-70b-versatile",
  "mistral/mistral-large-latest",
  "workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "workers-ai/@cf/meta/llama-3.1-8b-instruct",
];

/**
 * Cloudflare AI Gateway's OpenAI-compatible endpoint. The key is sent as the bearer (a provider key if you pass it
 * through, or a Cloudflare API token with Unified Billing / stored keys) and also as cf-aig-authorization, which
 * authenticated gateways require.
 */
export function cloudflareAig(): Adapter {
  const base = openaiCompat("cloudflare-aig", true);
  const withAuth = (apiKey: string) => ({ "content-type": "application/json", authorization: `Bearer ${apiKey}`, "cf-aig-authorization": `Bearer ${apiKey}` });
  return {
    ...base,
    chat: ({ baseUrl, apiKey, model, body, signal }) =>
      egressFetch(`${trimUrl(baseUrl)}/chat/completions`, { method: "POST", headers: withAuth(apiKey), body: JSON.stringify({ ...body, model }), signal }),
    listModels: async (baseUrl, apiKey) => (await cloudflareAig().listModelInfo(baseUrl, apiKey)).map((m) => m.id),
    listModelInfo: async (baseUrl, apiKey) => {
      try {
        return await fetchModelInfos(baseUrl, withAuth(apiKey));
      } catch (e) {
        // A rejected key is a real failure; anything else (no /models route) falls back to the common models.
        if (e instanceof UpstreamError && (e.status === 401 || e.status === 403)) throw e;
        if (e instanceof UpstreamError && e.status < 500 && e.status !== 404 && e.status !== 405) throw e;
        return CLOUDFLARE_COMMON.map((id) => ({ id, free: null, assumed: true }));
      }
    },
  };
}

const WORKERS_AI_COMMON = [
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "@cf/meta/llama-3.1-8b-instruct",
  "@cf/meta/llama-4-scout-17b-16e-instruct",
  "@cf/openai/gpt-oss-120b",
  "@cf/openai/gpt-oss-20b",
  "@cf/qwen/qwen3-30b-a3b-fp8",
  "@cf/qwen/qwq-32b",
  "@cf/google/gemma-3-12b-it",
  "@cf/mistralai/mistral-small-3.1-24b-instruct",
  "@cf/deepseek-ai/deepseek-r1-distill-qwen-32b",
];

/** Workers AI refuses `"content": null`, which is how OpenAI-style history writes a turn that only called a tool. */
export function noNullContent(body: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(body.messages)) return body;
  return { ...body, messages: body.messages.map((m: any) => (m && m.content == null && m.tool_calls ? { ...m, content: "" } : m)) };
}

/** Cohere's OpenAI-compatible address has no reranking: that lives on its own API. */
export const postUrl = (baseUrl: string, path: string) => (path === "/rerank" && /\/\/api\.cohere\.(ai|com)\//i.test(baseUrl) ? "https://api.cohere.com/v2/rerank" : `${trimUrl(baseUrl)}${path}`);

/** Cloudflare Workers AI's OpenAI-compatible endpoint has no GET /models (405), so list common models when it says so. */
export function cloudflareWorkers(): Adapter {
  const base = openaiCompat("cloudflare-workers", true);
  return {
    ...base,
    chat: (req) => base.chat({ ...req, body: noNullContent(req.body) }),
    listModels: async (baseUrl, apiKey, auth) => (await cloudflareWorkers().listModelInfo(baseUrl, apiKey, auth)).map((m) => m.id),
    listModelInfo: async (baseUrl, apiKey, auth) => {
      try {
        return await base.listModelInfo(baseUrl, apiKey, auth);
      } catch (e) {
        if (e instanceof UpstreamError && (e.status === 401 || e.status === 403)) throw e;
        if (e instanceof UpstreamError && e.status < 500 && e.status !== 404 && e.status !== 405) throw e;
        return WORKERS_AI_COMMON.map((id) => ({ id, free: null, assumed: true }));
      }
    },
  };
}
