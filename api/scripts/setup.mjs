#!/usr/bin/env node
/**
 * Points a coding tool at this gateway by editing its settings file.
 *
 *   node setup.mjs <continue|claude-code|codex|aider|opencode|copilot|zed|goose|qwen-code|crush> --key ar-... [--url http://localhost:3000] [--model auto,coding] [--context 128000] [--reply 8192] [--dry-run] [--skip-check]
 *
 * Only the gateway's own entries are changed; everything else in the file is kept, and the old file is copied beside it first.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { isMap, parseDocument } from "yaml";
import { applyEdits, modify, parse as parseJsonc } from "jsonc-parser";

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const sameAddress = (a, b) => typeof a === "string" && a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

function yamlFile(text, path) {
  const doc = parseDocument(text);
  if (doc.errors.length) fail(`${path} is not valid YAML, so it was left alone: ${doc.errors[0].message}`);
  if (doc.contents && !isMap(doc.contents)) fail(`${path} does not look like a settings file, so it was left alone.`);
  if (!doc.contents) doc.contents = doc.createNode({});
  return doc;
}

function jsonFile(text, path) {
  if (!text.trim()) return {};
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    /* reported below */
  }
  return fail(`${path} is not plain JSON (comments are not supported here), so it was left alone. Use the copy-and-paste steps on the Connect page.`);
}

/** Where desktop apps keep their settings on this computer. */
const appData = () => (process.platform === "win32" ? (process.env.APPDATA ?? join(homedir(), "AppData", "Roaming")) : process.platform === "darwin" ? join(homedir(), "Library", "Application Support") : join(homedir(), ".config"));

/** JSON that may hold comments and trailing commas: only the given value changes, the rest of the text stays as written. */
function jsoncSet(text, path, at, value) {
  const errors = [];
  parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length) fail(`${path} could not be read as JSON, so it was left alone.`);
  return applyEdits(text, modify(text, at, value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }));
}
function parsedOrFail(text, path) {
  const errors = [];
  const value = parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length) fail(`${path} could not be read as JSON, so it was left alone.`);
  return value;
}

/** Each tool: where its settings live, and how to add the gateway to whatever is there now. */
const TOOLS = {
  continue: {
    path: () => join(homedir(), ".continue", "config.yaml"),
    edit(text, path, { base, key, models }) {
      const doc = yamlFile(text, path);
      for (const [field, value] of [["name", "ai-routes"], ["version", "1.0.0"], ["schema", "v1"]]) if (!doc.has(field)) doc.set(field, value);
      const old = doc.toJS().models ?? [];
      if (!Array.isArray(old)) fail(`"models" in ${path} is not a list, so it was left alone.`);
      const entry = (name, model, apiBase, roles) => ({ name, provider: "openai", model, apiBase, apiKey: key, roles });
      const keep = old.filter((m) => !String(m?.name ?? "").startsWith("ai-routes") && !sameAddress(m?.apiBase, base));
      doc.set("models", doc.createNode([...keep, ...models.map((m) => entry(`ai-routes ${m}`, m, base, ["chat", "edit", "apply"])), entry("ai-routes autocomplete", "auto", `${base}/`, ["autocomplete"])]));
      return doc.toString();
    },
    next: "Choose an ai-routes model in the Continue panel.",
  },
  "claude-code": {
    path: () => join(homedir(), ".claude", "settings.json"),
    edit(text, path, { origin, key, models }) {
      const settings = jsonFile(text, path);
      settings.env = {
        ...settings.env,
        ANTHROPIC_BASE_URL: origin,
        ANTHROPIC_AUTH_TOKEN: key,
        ANTHROPIC_MODEL: models[0],
        ANTHROPIC_DEFAULT_HAIKU_MODEL: models[1] ?? models[0],
        ...(models[2] ? { ANTHROPIC_DEFAULT_OPUS_MODEL: models[2] } : {}),
        CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1", // lists the gateway's models under /model
      };
      return `${JSON.stringify(settings, null, 2)}\n`;
    },
    next: "Start claude. Every Claude Code session now goes through the gateway; to undo, put the saved copy back.",
  },
  codex: {
    path: () => join(homedir(), ".codex", "config.toml"),
    edit(text, _path, { base, models }) {
      // top-level settings must stay above the first [table]
      const lines = text.split(/\r?\n/);
      const out = [];
      let table = null;
      for (const line of lines) {
        const head = line.match(/^\s*\[\[?\s*([^\]]+?)\s*\]\]?/);
        if (head) table = head[1];
        if (table === "model_providers.ai-routes") continue;
        if (table === null && /^\s*(model|model_provider)\s*=/.test(line)) continue;
        out.push(line);
      }
      const rest = out.join("\n").trim();
      return `model = ${JSON.stringify(models[0])}\nmodel_provider = "ai-routes"\n${rest ? `\n${rest}\n` : ""}\n[model_providers.ai-routes]\nname = "ai-routes"\nbase_url = ${JSON.stringify(base)}\nenv_key = "AI_ROUTES_API_KEY"\nwire_api = "responses"\n`;
    },
    next: (o) => `Codex reads the key from a variable. Set it once, then open a new terminal and run codex:\n  ${process.platform === "win32" ? `setx AI_ROUTES_API_KEY "${o.key}"` : `echo 'export AI_ROUTES_API_KEY="${o.key}"' >> ~/.profile`}`,
  },
  "qwen-code": {
    path: () => join(homedir(), ".qwen", "settings.json"),
    edit(text, path, { base, key, models }) {
      const s = jsonFile(text, path);
      const others = (s.modelProviders?.openai ?? []).filter((m) => m.envKey !== "AI_ROUTES_API_KEY");
      s.env = { ...s.env, AI_ROUTES_API_KEY: key };
      s.modelProviders = { ...s.modelProviders, openai: [...others, ...models.map((m) => ({ id: m, name: `ai-routes ${m}`, envKey: "AI_ROUTES_API_KEY", baseUrl: base }))] };
      s.security = { ...s.security, auth: { ...s.security?.auth, selectedType: "openai" } };
      s.model = { ...s.model, name: models[0] };
      return `${JSON.stringify(s, null, 2)}\n`;
    },
    next: "Start qwen in your project folder.",
  },
  crush: {
    path: () => join(homedir(), ".config", "crush", "crushrc"),
    edit(text, _path, { base, key, models, context }) {
      const rest = text.replace(/# >>> ai-routes[\s\S]*?# <<< ai-routes\n?/g, "").replace(/\n+$/, "");
      const lines = [`provider add ai-routes --type completions --base-url ${JSON.stringify(base)} --api-key ${JSON.stringify(key)}`, ...models.map((m) => `model add ai-routes/${m} --name ${JSON.stringify(m)} --context-window ${context}`)];
      return `${rest ? `${rest}\n\n` : ""}# >>> ai-routes\n${lines.join("\n")}\n# <<< ai-routes\n`;
    },
    next: "Start crush, press Ctrl+L and choose an ai-routes model.",
  },
  aider: {
    path: () => join(homedir(), ".aider.conf.yml"),
    edit(text, path, { base, key, models }) {
      const doc = yamlFile(text, path);
      doc.set("openai-api-base", base);
      doc.set("openai-api-key", key);
      doc.set("model", `openai/${models[0]}`);
      return doc.toString();
    },
    next: "Run aider in your project folder.",
  },
  opencode: {
    path: () => join(homedir(), ".config", "opencode", "opencode.json"),
    edit(text, path, { base, key, models }) {
      const config = jsonFile(text, path);
      config.$schema ??= "https://opencode.ai/config.json";
      config.provider = {
        ...config.provider,
        "ai-routes": { npm: "@ai-sdk/openai-compatible", name: "ai-routes", options: { baseURL: base, apiKey: key }, models: Object.fromEntries(models.map((m) => [m, { name: m }])) },
      };
      return `${JSON.stringify(config, null, 2)}\n`;
    },
    next: "Start opencode, type /models and choose an ai-routes model.",
  },
  copilot: {
    path: () => join(appData(), "Code", "User", "chatLanguageModels.json"),
    edit(text, path, { base, models, context, reply }) {
      const body = text.trim() ? text : "[]";
      const list = parsedOrFail(body, path);
      if (!Array.isArray(list)) fail(`${path} does not hold a list of providers, so it was left alone.`);
      const at = list.findIndex((p) => p?.name === "ai-routes");
      const provider = {
        name: "ai-routes",
        vendor: "customendpoint",
        // VS Code keeps the key itself in its secret store and only a reference here, so an existing one is kept
        ...(list[at]?.apiKey ? { apiKey: list[at].apiKey } : {}),
        apiType: "chat-completions",
        models: models.map((m) => ({ id: m, name: `ai-routes: ${m}`, url: `${base}/chat/completions`, toolCalling: true, vision: true, maxInputTokens: context, maxOutputTokens: reply, requiresAPIKey: true })),
      };
      return jsoncSet(body, path, [at < 0 ? list.length : at], provider);
    },
    next: (o) => `Restart VS Code, then pick an ai-routes model in Copilot Chat. If it asks for a key, or shows none (Manage Models), paste this one: ${o.key}`,
  },
  zed: {
    path: () => (process.platform === "win32" ? join(appData(), "Zed", "settings.json") : join(homedir(), ".config", "zed", "settings.json")),
    edit(text, path, { base, models, context, reply }) {
      const provider = { api_url: base, available_models: models.map((m) => ({ name: m, display_name: `ai-routes: ${m}`, max_tokens: context, max_output_tokens: reply, capabilities: { tools: true, images: false, parallel_tool_calls: false, prompt_cache_key: false } })) };
      return jsoncSet(text.trim() ? text : "{}", path, ["language_models", "openai_compatible", "ai-routes"], provider);
    },
    next: (o) => `In Zed's Agent panel open the model picker, Configure, ai-routes, and paste this key: ${o.key}`,
  },
  goose: {
    path: () => (process.platform === "win32" ? join(appData(), "Block", "goose", "config", "config.yaml") : join(homedir(), ".config", "goose", "config.yaml")),
    edit(text, path, { origin, models }) {
      const doc = yamlFile(text, path);
      doc.set("GOOSE_PROVIDER", "openai");
      doc.set("OPENAI_HOST", origin);
      doc.set("GOOSE_MODEL", models[0]);
      return doc.toString();
    },
    next: (o) => `Goose reads the key from a variable. Set it once, then open a new terminal and run goose session:\n  ${process.platform === "win32" ? `setx OPENAI_API_KEY "${o.key}"` : `echo 'export OPENAI_API_KEY="${o.key}"' >> ~/.profile`}`,
  },
};

async function checkGateway(base, key) {
  let res;
  try {
    res = await fetch(`${base}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
  } catch {
    fail(`Could not reach ${base}. Is ai-routes running? Nothing was changed.`);
  }
  if (res.status === 401 || res.status === 403) fail("The gateway refused that key. Nothing was changed.");
  if (!res.ok) fail(`The gateway answered ${res.status}. Nothing was changed.`);
}

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: { key: { type: "string" }, url: { type: "string" }, model: { type: "string" }, "dry-run": { type: "boolean" }, "skip-check": { type: "boolean" }, context: { type: "string" }, reply: { type: "string" } },
  });
} catch (e) {
  fail(e.message);
}
const { values, positionals } = args;
const tool = Object.hasOwn(TOOLS, positionals[0] ?? "") ? TOOLS[positionals[0]] : null;
if (!tool) fail(`Say which tool to set up: ${Object.keys(TOOLS).join(", ")}`);
const key = values.key ?? process.env.AI_ROUTES_API_KEY;
if (!key || !/^ar-[A-Za-z0-9_-]+$/.test(key) || key === "ar-YOUR_GATEWAY_KEY") fail("Give a gateway key with --key ar-... (create one on the Connect page).");
const origin = (values.url ?? "http://localhost:3000").replace(/\/+$/, "").replace(/\/v1$/, "");
// PowerShell turns an unquoted a,b into "a b", so spaces separate too
const models = (values.model ?? "auto").split(/[\s,]+/).filter(Boolean);
const options = { origin, base: `${origin}/v1`, key, models: models.length ? models : ["auto"], context: Number(values.context) || 128000, reply: Number(values.reply) || 8192 };

const path = tool.path();
const before = existsSync(path) ? readFileSync(path, "utf8") : "";
const after = tool.edit(before, path, options);
const next = typeof tool.next === "function" ? tool.next(options) : tool.next;

if (values["dry-run"]) {
  console.log(`Would write ${path}:\n\n${after.replaceAll(key, "ar-***")}`);
  process.exit(0);
}
if (!values["skip-check"]) await checkGateway(options.base, key);

mkdirSync(dirname(path), { recursive: true });
let saved = null;
if (before) {
  saved = `${path}.${new Date().toISOString().replace(/[:.]/g, "-")}.bak`;
  copyFileSync(path, saved);
}
writeFileSync(`${path}.tmp`, after, { mode: 0o600 });
renameSync(`${path}.tmp`, path);
console.log(`Updated ${path}`);
if (saved) console.log(`The previous file is saved as ${saved}`);
console.log(next);
