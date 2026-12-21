import { Hono } from "hono";
import { VERSION } from "../lib/version.js";
import { v1 } from "./v1.js";

/**
 * API documentation made from the route list itself, so it cannot drift from what the gateway really serves: an OpenAPI 3.1 file at
 * /v1/openapi.json and a small page at /v1/docs with no scripts, fonts or other files loaded from anywhere. Neither needs a key.
 */
const INFO: Record<string, { tag: string; summary: string; body?: string[] }> = {
  "GET /v1/": { tag: "General", summary: "What this server is, and where its endpoints are" },
  "GET /v1/models": { tag: "Models", summary: "The models you can ask for: your routes, or the ones a key is limited to. Add ?all=1 for every provider model" },
  "POST /v1/chat/completions": {
    tag: "Chat",
    summary: "Chat. Use a route name, \"auto\", \"auto:smart|fast|cheap|reliable|balanced\", \"auto:<profile>\", a group name, or \"Provider/model\". Supports streaming, tools, response_format, images, n (up to 8) and the Idempotency-Key header",
    body: ["model", "messages", "stream", "temperature", "top_p", "max_tokens", "tools", "tool_choice", "response_format", "n", "stop", "seed", "reasoning_effort"],
  },
  "POST /v1/completions": { tag: "Chat", summary: "The older text-completion API", body: ["model", "prompt", "max_tokens", "temperature", "stream"] },
  "POST /v1/fim/completions": { tag: "Chat", summary: "Fill-in-the-middle completion for editors", body: ["model", "prompt", "suffix", "max_tokens"] },
  "POST /v1/messages": { tag: "Compatible APIs", summary: "Anthropic Messages API, for Claude clients", body: ["model", "messages", "max_tokens", "system", "stream", "tools"] },
  "POST /v1/responses": { tag: "Compatible APIs", summary: "OpenAI Responses API", body: ["model", "input", "instructions", "stream", "tools"] },
  "POST /v1/feedback": { tag: "Chat", summary: "Rate an answer: up, down or none", body: ["request_id", "rating"] },
  "POST /v1/embeddings": { tag: "Other models", summary: "Text embeddings", body: ["model", "input"] },
  "POST /v1/rerank": { tag: "Other models", summary: "Rerank documents against a query", body: ["model", "query", "documents"] },
  "POST /v1/moderations": { tag: "Other models", summary: "Moderation: check text against a provider's safety model", body: ["model", "input"] },
  "POST /v1/search": { tag: "Other models", summary: "Web search through a provider that offers it", body: ["model", "query"] },
  "POST /v1/images/generations": { tag: "Other models", summary: "Create images", body: ["model", "prompt", "size", "n"] },
  "POST /v1/videos/generations": { tag: "Other models", summary: "Create video", body: ["model", "prompt"] },
  "POST /v1/audio/speech": { tag: "Audio", summary: "Text to speech (returns audio)", body: ["model", "input", "voice"] },
  "POST /v1/audio/transcriptions": { tag: "Audio", summary: "Speech to text (multipart file upload)" },
  "POST /v1/audio/translations": { tag: "Audio", summary: "Speech translated to English text (multipart file upload)" },
};

const BASE = { "GET /v1/docs": 1, "GET /v1/openapi.json": 1 } as const;

export function buildOpenApi() {
  const paths: Record<string, Record<string, unknown>> = {};
  const seen = new Set<string>();
  for (const r of v1.routes) {
    if (r.method === "ALL") continue;
    const path = `/v1${r.path === "/" ? "" : r.path}` || "/v1";
    const key = `${r.method} ${path === "/v1" ? "/v1/" : path}`;
    if (seen.has(key) || key in BASE) continue;
    seen.add(key);
    const info = INFO[key];
    const op: Record<string, unknown> = {
      tags: [info?.tag ?? "Other"],
      summary: info?.summary ?? `${r.method} ${path}`,
      security: [{ bearer: [] }],
      responses: { "200": { description: "Success" }, "401": { description: "Missing or invalid gateway key" }, "429": { description: "Every model is resting or over its limits" } },
    };
    if (r.method === "POST") {
      op.requestBody = {
        required: true,
        content: info?.body
          ? { "application/json": { schema: { type: "object", properties: Object.fromEntries(info.body.map((f) => [f, {}])), required: info.body.slice(0, 1) } } }
          : { "application/json": { schema: { type: "object" } }, "multipart/form-data": { schema: { type: "object" } } },
      };
    }
    (paths[path === "/v1" ? "/v1/" : path] ??= {})[r.method.toLowerCase()] = op;
  }
  return {
    openapi: "3.1.0",
    info: { title: "Gateway API", version: VERSION, description: "One OpenAI-compatible address in front of your providers. Send your gateway key as `Authorization: Bearer ar-...`." },
    servers: [{ url: "/" }],
    components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
    paths,
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function renderDocs(spec = buildOpenApi()): string {
  const byTag = new Map<string, { method: string; path: string; op: any }[]>();
  for (const [path, ops] of Object.entries(spec.paths)) for (const [method, op] of Object.entries(ops) as [string, any][]) byTag.set(op.tags[0], [...(byTag.get(op.tags[0]) ?? []), { method, path, op }]);
  const sections = [...byTag].map(([tag, list]) => `<section><h2>${esc(tag)}</h2>${list.map(({ method, path, op }) => {
    const fields = op.requestBody?.content?.["application/json"]?.schema?.properties ? Object.keys(op.requestBody.content["application/json"].schema.properties) : [];
    return `<details><summary><b class="m ${method}">${method.toUpperCase()}</b> <code>${esc(path)}</code> <span>${esc(op.summary)}</span></summary>${fields.length ? `<p>Body fields: ${fields.map((f) => `<code>${esc(f)}</code>`).join(" ")}</p>` : ""}<pre>curl ${esc("$BASE")}${esc(path)} \\
  -H "Authorization: Bearer ar-..." ${method === "post" ? `\\
  -H "Content-Type: application/json" \\
  -d '{"model":"auto"${fields.includes("messages") ? ',"messages":[{"role":"user","content":"Hello"}]' : ""}}'` : ""}</pre></details>`;
  }).join("")}</section>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Gateway API</title><style>
body{font:15px/1.5 system-ui,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;color:#1c1c1e;background:#fff}h1{margin-bottom:0}h2{margin-top:2rem;border-bottom:1px solid #ddd;padding-bottom:.25rem}
details{border:1px solid #ddd;border-radius:8px;margin:.5rem 0;padding:.5rem .75rem}summary{cursor:pointer}summary span{color:#555;margin-left:.5rem}
.m{display:inline-block;min-width:3.5rem;text-align:center;border-radius:4px;padding:0 .4rem;color:#fff;background:#555}.m.post{background:#2563eb}.m.get{background:#16a34a}
pre{background:#f4f4f5;padding:.75rem;border-radius:6px;overflow:auto}code{font-family:ui-monospace,Menlo,monospace}@media(prefers-color-scheme:dark){body{background:#111;color:#eee}details,h2{border-color:#333}pre{background:#1d1d1f}summary span{color:#aaa}}
</style></head><body><h1>Gateway API</h1><p>Version ${esc(VERSION)}. Send your gateway key as <code>Authorization: Bearer ar-...</code>. The same list as an OpenAPI file: <a href="/v1/openapi.json">/v1/openapi.json</a>. Replace <code>$BASE</code> with this server's address.</p>${sections}</body></html>`;
}

export const docs = new Hono();
docs.get("/docs", (c) => c.html(renderDocs(), 200, { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'", "x-content-type-options": "nosniff" }));
docs.get("/openapi.json", (c) => c.json(buildOpenApi()));
