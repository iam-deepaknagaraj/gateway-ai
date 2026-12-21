/**
 * `gateway-ai setup <agent>`: writes the settings that point a coding agent at the gateway. It never touches a file it cannot read
 * back as it expects, makes a copy before changing anything, and with --dry-run only shows what it would do. The list of agents
 * is tools.json next to this file.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const tools = () => JSON.parse(readFileSync(new URL("./tools.json", import.meta.url), "utf8"));
const MARK = (open) => (open ? "# >>> gateway-ai (managed; remove this block to undo)" : "# <<< gateway-ai");
export const mask = (key) => (key.length <= 10 ? "••••" : `${key.slice(0, 5)}…${key.slice(-3)}`);
const expand = (p, home) => (p.startsWith("~/") ? join(home, p.slice(2)) : p);
const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : null);

/** Replaces the block between our two markers, or adds it (at the start or the end of the file). */
export function putBlock(text, body, where = "end") {
  const block = `${MARK(true)}\n${body}\n${MARK(false)}\n`;
  const re = new RegExp(`${MARK(true).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${MARK(false).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n?`);
  if (text && re.test(text)) return text.replace(re, block);
  if (!text) return block;
  return where === "start" ? `${block}\n${text}` : `${text.replace(/\n*$/, "\n")}\n${block}`;
}

/** What to write, as a list of {file, text}, plus notes for the person. Throws a clear message when it should not go on. */
export function plan(id, { home = homedir(), origin, key, model = "auto", overwriteKey = true }) {
  const tool = tools().find((t) => t.id === id);
  if (!tool) throw new Error(`Unknown agent "${id}". Run  gateway-ai setup --list`);
  const base = `${origin.replace(/\/+$/, "")}/v1`;
  const notes = [tool.note];
  const values = [`Base URL  ${base}`, `API key   ${mask(key)}`, `Model     ${model}`];
  if (tool.how === "manual") return { tool, files: [], notes, values };
  const file = expand(tool.file, home);
  const current = read(file);

  if (tool.how === "json") {
    let json = {};
    if (current && current.trim()) {
      try {
        json = JSON.parse(current);
      } catch {
        throw new Error(`${file} is not plain JSON (it may have comments), so it was left alone. Add the values by hand:\n${values.join("\n")}`);
      }
    }
    if (typeof json !== "object" || json === null || Array.isArray(json)) throw new Error(`${file} does not hold a JSON object, so it was left alone.`);
    if (id === "claude-code") {
      json.env = { ...(json.env ?? {}), ANTHROPIC_BASE_URL: origin.replace(/\/+$/, ""), ANTHROPIC_AUTH_TOKEN: key, ANTHROPIC_MODEL: model };
    } else if (id === "qwen-code") {
      const others = (json.modelProviders?.openai ?? []).filter((m) => m.envKey !== "GATEWAY_API_KEY");
      json.env = { ...(json.env ?? {}), GATEWAY_API_KEY: key };
      json.modelProviders = { ...(json.modelProviders ?? {}), openai: [...others, { id: model, name: `Gateway ${model}`, envKey: "GATEWAY_API_KEY", baseUrl: base }] };
      json.security = { ...(json.security ?? {}), auth: { ...(json.security?.auth ?? {}), selectedType: "openai" } };
      json.model = { ...(json.model ?? {}), name: model };
    } else {
      json.provider = { ...(json.provider ?? {}), gateway: { npm: "@ai-sdk/openai-compatible", name: "Gateway", options: { baseURL: base, apiKey: key }, models: { [model]: { name: model } } } };
      json.model = `gateway/${model}`;
    }
    return { tool, files: [{ file, text: `${JSON.stringify(json, null, 2)}\n`, existed: current != null }], notes, values };
  }
  if (tool.how === "toml") {
    const top = `model_provider = "gateway"\nmodel = ${JSON.stringify(model)}`;
    const table = `[model_providers.gateway]\nname = "Gateway"\nbase_url = ${JSON.stringify(base)}\nenv_key = "GATEWAY_API_KEY"\nwire_api = "responses"`;
    if (current && /^\s*model_provider\s*=/m.test(current.replace(/# >>> gateway-ai[\s\S]*?# <<< gateway-ai/, ""))) throw new Error(`${file} already sets model_provider. Remove that line or edit the file by hand.`);
    // top-level keys must come before any table, so they go first; the table goes last
    const rest = (current ?? "").replace(/# >>> gateway-ai[\s\S]*?# <<< gateway-ai\n*/g, "").replace(/^\n+/, "").replace(/\n+$/, "");
    const text = `${MARK(true)}\n${top}\n${MARK(false)}\n\n${rest ? `${rest}\n\n` : ""}${MARK(true)}\n${table}\n${MARK(false)}\n`;
    return { tool, files: [{ file, text, existed: current != null }], notes: [...notes, `Set the key in your shell:  export GATEWAY_API_KEY=${mask(key)}   (use your real key)`], values };
  }
  if (tool.how === "rc") {
    const body = `provider add gateway --type completions --base-url ${JSON.stringify(base)} --api-key ${JSON.stringify(key)}\nmodel add gateway/${model} --name ${JSON.stringify(model)} --context-window 128000`;
    return { tool, files: [{ file, text: putBlock(current ?? "", body), existed: current != null }], notes, values };
  }
  // yaml
  const outside = (current ?? "").replace(/# >>> gateway-ai[\s\S]*?# <<< gateway-ai\n?/g, "");
  const clash = ["openai-api-base", "openai-api-key", "model"].find((k) => new RegExp(`^${k}\\s*:`, "m").test(outside));
  if (clash) throw new Error(`${file} already sets "${clash}". Remove it or edit the file by hand.\n${values.join("\n")}`);
  const body = `openai-api-base: ${base}\nopenai-api-key: ${key}\nmodel: openai/${model}`;
  return { tool, files: [{ file, text: putBlock(current ?? "", body), existed: current != null }], notes, values };
}

/** Writes the plan. Each existing file is copied to <file>.gateway-backup-<time> first. Returns what was done, for printing. */
export function apply(p, { dryRun = false, now = Date.now() } = {}) {
  const done = [];
  for (const f of p.files) {
    const backup = f.existed ? `${f.file}.gateway-backup-${new Date(now).toISOString().replace(/[:.]/g, "-")}` : null;
    if (!dryRun) {
      mkdirSync(dirname(f.file), { recursive: true });
      if (backup) copyFileSync(f.file, backup);
      writeFileSync(f.file, f.text, { mode: 0o600 });
    }
    done.push({ file: f.file, backup, written: !dryRun });
  }
  return done;
}
