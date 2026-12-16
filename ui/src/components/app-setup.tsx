import { Spinner } from "@/components/loader"
import { t, tx } from "@/i18n"
import { Stagger } from "@/components/motion"
import { useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { toast } from "sonner"
import { CircleCheck, CircleX, Copy, Download, ExternalLink, FlaskConical, Plus, TriangleAlert, X } from "lucide-react"
import { BASE_ORIGIN, api, onError } from "@/lib/api"
import { useInvalidate } from "@/lib/queries"
import { copy } from "@/components/common"
import { SearchPicker } from "@/components/search-picker"
import { useModelOptions } from "@/lib/model-options"
import { ToolLogo } from "@/components/tool-logo"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { cn } from "@/lib/utils"

/** `models` is everything picked, in order; `model` is the first of them, for tools that take only one. */
type Vars = { origin: string; base: string; key: string; model: string; models: string[]; ctx: number; out: number }
type Block = { label: string; code: string; file?: string; where?: string }
type Step = { title: string; text?: string; blocks?: (v: Vars) => Block[] }
type Tool = {
  id: string
  name: string
  group: "Editors" | "Extensions" | "Command line" | "Code & apps" | "Any tool"
  blurb: string
  url?: string
  needs?: string
  steps: Step[]
  verify: string
  takes?: "all" // the settings below include every picked model; otherwise only the first
  trouble?: [string, string][]
  caveat?: string
}

const j = (o: unknown) => JSON.stringify(o, null, 2)
const vals = (rows: [string, (v: Vars) => string][]) => (v: Vars): Block[] => [{ label: "Values to paste", code: rows.map(([k, f]) => `${k.padEnd(10)}${f(v)}`).join("\n") }]
const BASE: [string, (v: Vars) => string] = ["Base URL", (v) => v.base]
const KEY: [string, (v: Vars) => string] = ["API key", (v) => v.key]
const MODEL: [string, (v: Vars) => string] = ["Model", (v) => v.model]
const MODELS: [string, (v: Vars) => string] = ["Model", (v) => v.models.join(`\n${" ".repeat(10)}`)] // one per line
/** Claude Code has separate slots, so a second and third pick can fill them. */
const claudeEnv = (v: Vars): [string, string][] => [
  ["ANTHROPIC_BASE_URL", v.origin],
  ["ANTHROPIC_AUTH_TOKEN", v.key],
  ["ANTHROPIC_MODEL", v.model],
  ["ANTHROPIC_DEFAULT_HAIKU_MODEL", v.models[1] ?? v.model],
  ...(v.models[2] ? [["ANTHROPIC_DEFAULT_OPUS_MODEL", v.models[2]] as [string, string]] : []),
]
const AGENT_NOTE: [string, string] = ["The agent loops or says the model can't use tools", "Agents call tools constantly. Choose a route made of models that support tool calling (see the tool-calling tag on the Models page) instead of a single small model."]
const AUTH_NOTE: [string, string] = ["401 or 'invalid API key'", "The key must be a gateway key starting with ar-, not a provider key. Create one with the + button above or on the Gateway keys page."]
const CONN_NOTE: [string, string] = ["Connection refused or timed out", "The tool must be able to reach the server address above. If the tool runs on another machine or in the cloud, use a public address for this server instead of localhost."]

const TOOLS: Tool[] = [
  {
    id: "cursor",
    name: "Cursor",
    takes: "all",
    group: "Editors",
    blurb: "Use your own models in Cursor's chat.",
    url: "https://cursor.com",
    needs: "Cursor installed. A server address Cursor's servers can reach from the internet.",
    caveat: "Cursor sends these requests from its own servers, so a localhost address will not work. Use a deployed server or a tunnel, and put that address in Server address above.",
    steps: [
      { title: "Open the model settings", text: "In Cursor open Settings (Ctrl/Cmd + Shift + J), then the Models tab." },
      { title: "Paste your key and address", text: "Under API Keys, paste the key into OpenAI API Key. Turn on Override OpenAI Base URL and paste the base URL.", blocks: vals([BASE, KEY]) },
      { title: "Add the models", text: "For each name below click Add model, type it, and switch it on. Cursor may ask to Verify: accept.", blocks: vals([MODELS]) },
      { title: "Use it", text: "Open chat (Ctrl/Cmd + L), pick the model in the dropdown, and send a message." },
    ],
    verify: "Ask the chat anything. Then open Logs in Gateway: the request should appear within a second.",
    trouble: [CONN_NOTE, AUTH_NOTE, ["Verify fails but the key is right", "Cursor checks the key against OpenAI's own models first. Skip Verify and just try the chat, or turn the OpenAI models off in the list."]],
  },
  {
    id: "zed",
    name: "Zed",
    takes: "all",
    group: "Editors",
    blurb: "Add the gateway as an OpenAI-compatible provider in Zed's agent panel.",
    url: "https://zed.dev",
    needs: "A recent Zed with the Agent panel.",
    steps: [
      { title: "Open settings.json", text: "Zed menu, Settings, Open Settings File (Ctrl/Cmd + comma)." },
      {
        title: "Merge this in",
        text: "Add the language_models section. If you already have one, add ai-routes inside it.",
        blocks: (v) => [
          {
            label: "settings.json",
            where: "macOS/Linux: ~/.config/zed/settings.json. Windows: %APPDATA%\\Zed\\settings.json",
            file: "settings.json",
            code: j({ language_models: { openai_compatible: { "ai-routes": { api_url: v.base, available_models: v.models.map((m) => ({ name: m, display_name: `ai-routes: ${m}`, max_tokens: v.ctx, max_output_tokens: v.out, capabilities: { tools: true, images: false, parallel_tool_calls: false, prompt_cache_key: false } })) } } } }),
          },
        ],
      },
      { title: "Give Zed the key", text: "Open the Agent panel, click the model picker, Configure, ai-routes, and paste the key. Or set this variable and restart Zed.", blocks: (v) => [{ label: "Optional: environment variable", code: `AI_ROUTES_API_KEY=${v.key}` }] },
      { title: "Pick the model", text: "In the Agent panel model picker choose ai-routes and start a thread." },
    ],
    verify: "Send a message in the Agent panel. It should answer, and the request shows in Gateway Logs.",
    trouble: [["The model does not appear", "settings.json must stay valid JSON (Zed underlines mistakes). Merge into an existing language_models block instead of adding a second one."], AUTH_NOTE],
  },
  {
    id: "jetbrains",
    name: "JetBrains IDEs",
    group: "Editors",
    blurb: "IntelliJ IDEA, PyCharm, WebStorm, GoLand and the rest.",
    url: "https://www.jetbrains.com/ai",
    needs: "A recent JetBrains IDE with AI Assistant. Custom providers may need a licence.",
    caveat: "Menu names change between JetBrains versions. If you cannot find an OpenAI-compatible option, use the Continue setup instead: it works in every JetBrains IDE.",
    steps: [
      { title: "Open AI Assistant settings", text: "Settings (Ctrl/Cmd + Alt + S), Tools, AI Assistant, then Models or Providers & API keys." },
      { title: "Add a third-party provider", text: "Choose OpenAI-compatible (or Custom), and paste these values.", blocks: vals([["URL", (v) => v.base], KEY, MODEL]) },
      { title: "Test the connection", text: "Use the Test connection button in that dialog. It should turn green." },
      { title: "Choose it for chat", text: "Under Models, set Core features or Chat to the new model, then Apply." },
    ],
    verify: "Open the AI Assistant chat panel and send a message.",
    trouble: [CONN_NOTE, AUTH_NOTE, ["No custom provider option", "Use the Continue plugin from the JetBrains marketplace and follow the Continue steps on this page."]],
  },
  {
    id: "void",
    name: "Void",
    takes: "all",
    group: "Editors",
    blurb: "The open-source Cursor alternative.",
    url: "https://voideditor.com",
    steps: [
      { title: "Open Void settings", text: "Click the Void gear icon, then Providers." },
      { title: "Choose OpenAI-Compatible", text: "Paste the endpoint and key.", blocks: vals([["Endpoint", (v) => v.base], KEY]) },
      { title: "Add the models", text: "Under Models add each name below and switch it on.", blocks: vals([MODELS]) },
      { title: "Select it", text: "In the chat, pick the model from the dropdown." },
    ],
    verify: "Send a chat message and watch it appear in Gateway Logs.",
    trouble: [CONN_NOTE, AUTH_NOTE],
  },
  {
    id: "cline",
    name: "Cline",
    group: "Extensions",
    blurb: "Autonomous coding agent for VS Code.",
    url: "https://cline.bot",
    needs: "VS Code with the Cline extension installed.",
    steps: [
      { title: "Open Cline settings", text: "Click the Cline icon in the sidebar, then the gear at the top." },
      { title: "Choose the provider", text: "API Provider: OpenAI Compatible." },
      { title: "Fill in the fields", text: "Paste these, then Done.", blocks: vals([BASE, KEY, ["Model ID", (v) => v.model]]) },
      { title: "Start a task", text: "Describe a task. Use a route that supports tool calling so Cline can read and edit files." },
    ],
    verify: "Cline answers and shows token counts; the request appears in Gateway Logs.",
    trouble: [AGENT_NOTE, AUTH_NOTE, CONN_NOTE],
  },
  {
    id: "roo",
    name: "Roo Code",
    group: "Extensions",
    blurb: "Cline's fork with modes and profiles.",
    url: "https://roocode.com",
    needs: "VS Code with the Roo Code extension installed.",
    steps: [
      { title: "Open settings", text: "Click the Roo Code icon, then the gear. Add or edit a configuration profile." },
      { title: "Choose the provider", text: "API Provider: OpenAI Compatible." },
      { title: "Fill in the fields", text: "Paste these and save.", blocks: vals([BASE, KEY, ["Model ID", (v) => v.model]]) },
      { title: "Pick a mode", text: "Choose Code, Architect or Ask. A profile can be set per mode if you want different routes for each." },
    ],
    verify: "Send a message. A reply and a new row in Gateway Logs means it works.",
    trouble: [AGENT_NOTE, AUTH_NOTE],
  },
  {
    id: "kilo",
    name: "Kilo Code",
    group: "Extensions",
    blurb: "Another Cline-family agent for VS Code and JetBrains.",
    url: "https://kilocode.ai",
    steps: [
      { title: "Open settings", text: "Click the Kilo Code icon, then the gear." },
      { title: "Choose the provider", text: "API Provider: OpenAI Compatible." },
      { title: "Fill in the fields", text: "Paste these and save.", blocks: vals([BASE, KEY, ["Model ID", (v) => v.model]]) },
    ],
    verify: "Send a message and check Logs in Gateway.",
    trouble: [AGENT_NOTE, AUTH_NOTE],
  },
  {
    id: "continue",
    name: "Continue",
    takes: "all",
    group: "Extensions",
    blurb: "Chat, edit and autocomplete for VS Code and every JetBrains IDE.",
    url: "https://continue.dev",
    needs: "The Continue extension (VS Code or JetBrains).",
    steps: [
      { title: "Open the config", text: "In the Continue panel click the gear, then Configure (it opens config.yaml)." },
      {
        title: "Add the model",
        text: "Replace the file's contents, or add this entry to your models list.",
        blocks: (v) => [
          {
            label: "config.yaml",
            where: "~/.continue/config.yaml (Windows: %USERPROFILE%\\.continue\\config.yaml)",
            file: "config.yaml",
            code: `name: ai-routes\nversion: 1.0.0\nschema: v1\nmodels:\n${v.models.map((m) => `  - name: ai-routes ${m}\n    provider: openai\n    model: ${m}\n    apiBase: ${v.base}\n    apiKey: ${v.key}\n    roles:\n      - chat\n      - edit\n      - apply`).join("\n")}`,
          },
        ],
      },
      {
        title: "Optional: autocomplete",
        text: "Add this entry under models too. It uses your fast route, since autocomplete sends many tiny requests, each counting against your free limits. Keep the slash at the end of apiBase.",
        blocks: (v) => [{ label: "config.yaml (add under models)", code: `  - name: ai-routes autocomplete\n    provider: openai\n    model: auto\n    apiBase: ${v.base}/\n    apiKey: ${v.key}\n    roles:\n      - autocomplete` }],
      },
      { title: "Pick it in chat", text: "Save the file and choose ai-routes in the model dropdown." },
    ],
    verify: "Ask a question in the Continue chat. It should answer and show in Logs.",
    trouble: [["Config shows an error", "YAML is indentation-sensitive. Use spaces (never tabs) and keep the list dashes aligned."], AUTH_NOTE],
  },
  {
    id: "copilot",
    name: "GitHub Copilot Chat",
    takes: "all",
    group: "Extensions",
    blurb: "Add the gateway as a custom model in VS Code's Copilot Chat.",
    url: "https://code.visualstudio.com/docs/copilot/overview",
    needs: "VS Code with GitHub Copilot Chat, signed in to a Copilot plan.",
    caveat: "Bring-your-own-model is a preview feature and the setting name may change. Inline code completions always use GitHub's own model.",
    steps: [
      { title: "Open the model file", text: "Command palette (Ctrl/Cmd + Shift + P), then Chat: Manage Language Models, Add Models, Custom Endpoint. VS Code asks for a name and your key, then opens chatLanguageModels.json." },
      { title: "Add the models", text: "Keep the apiKey line VS Code wrote and make the rest of the ai-routes entry match this.", blocks: (v) => [{ label: "chatLanguageModels.json", code: j([{ name: "ai-routes", vendor: "customendpoint", apiKey: "(keep what VS Code wrote)", apiType: "chat-completions", models: v.models.map((m) => ({ id: m, name: `ai-routes: ${m}`, url: `${v.base}/chat/completions`, toolCalling: true, vision: true, maxInputTokens: v.ctx, maxOutputTokens: v.out, requiresAPIKey: true })) }]) }] },
      { title: "Pick the model", text: "Save, then choose an ai-routes model in the Copilot Chat model picker." },
    ],
    verify: "Pick the model in Copilot Chat and send a message.",
    trouble: [["The model does not appear", "Your VS Code or Copilot Chat may be too old, or the feature may be renamed. Update both, or use Continue or Cline instead."], AUTH_NOTE],
  },
  {
    id: "claude-code",
    name: "Claude Code",
    takes: "all",
    group: "Command line",
    blurb: "Anthropic's coding CLI, running on any model through your routes.",
    url: "https://docs.anthropic.com/en/docs/claude-code",
    needs: "Claude Code installed (the claude command).",
    steps: [
      {
        title: "Point it at the gateway",
        text: "Set these in your terminal. They last only for that terminal window. If you picked more than one, the first is the main model, the second does small background tasks and a third is used when you choose Opus.",
        blocks: (v) => [
          { label: "macOS / Linux", code: claudeEnv(v).map(([k, x]) => `export ${k}="${x}"`).join("\n") },
          { label: "Windows PowerShell", code: claudeEnv(v).map(([k, x]) => `$env:${k} = "${x}"`).join("\n") },
        ],
      },
      { title: "Start it", text: "Run claude in your project folder. It now talks to your gateway instead of Anthropic.", blocks: () => [{ label: "Run", code: "claude" }] },
      {
        title: "Make it permanent (optional)",
        text: "Put the same values in Claude Code's settings file so you do not need to set them each time.",
        blocks: (v) => [{ label: "settings.json", where: "~/.claude/settings.json", file: "settings.json", code: j({ env: Object.fromEntries(claudeEnv(v)) }) }],
      },
    ],
    verify: "Type a short question at the claude prompt. Then check Logs in Gateway: the model shown there is the one that really answered.",
    trouble: [["404 or 'not found'", "The base URL must NOT end in /v1 for Claude Code: it adds /v1/messages itself."], AGENT_NOTE, AUTH_NOTE, ["It still asks me to log in to Anthropic", "Make sure ANTHROPIC_AUTH_TOKEN is set in the same terminal you start claude from."]],
  },
  {
    id: "codex",
    name: "Codex CLI",
    group: "Command line",
    blurb: "OpenAI's coding CLI with the gateway as its provider.",
    url: "https://github.com/openai/codex",
    needs: "Codex CLI installed (the codex command).",
    steps: [
      {
        title: "Add the provider",
        text: "Put this in Codex's config file (create it if it does not exist).",
        blocks: (v) => [{ label: "config.toml", where: "~/.codex/config.toml (Windows: %USERPROFILE%\\.codex\\config.toml)", file: "config.toml", code: `model = "${v.model}"\nmodel_provider = "ai-routes"\n\n[model_providers.ai-routes]\nname = "ai-routes"\nbase_url = "${v.base}"\nenv_key = "AI_ROUTES_API_KEY"\nwire_api = "responses"` }],
      },
      { title: "Set the key", text: "Codex reads the key from this variable.", blocks: (v) => [{ label: "macOS / Linux", code: `export AI_ROUTES_API_KEY="${v.key}"` }, { label: "Windows PowerShell", code: `$env:AI_ROUTES_API_KEY = "${v.key}"` }] },
      { title: "Run it", text: "Start codex in your project folder.", blocks: () => [{ label: "Run", code: "codex" }] },
    ],
    verify: "Ask it something small and check Logs in Gateway.",
    trouble: [["Errors about wire_api", 'Older Codex versions do not know "responses". Change it to "chat", which the gateway also supports.'], AGENT_NOTE, AUTH_NOTE],
  },
  {
    id: "opencode",
    name: "OpenCode",
    takes: "all",
    group: "Command line",
    blurb: "Terminal coding agent that works with any provider.",
    url: "https://opencode.ai",
    needs: "OpenCode installed (the opencode command).",
    steps: [
      { title: "Save the config", text: "Save this as opencode.json in your project folder, or in ~/.config/opencode/.", blocks: (v) => [{ label: "opencode.json", file: "opencode.json", code: j({ $schema: "https://opencode.ai/config.json", provider: { "ai-routes": { npm: "@ai-sdk/openai-compatible", name: "ai-routes", options: { baseURL: v.base, apiKey: v.key }, models: Object.fromEntries(v.models.map((m) => [m, { name: m }])) } } }) }] },
      { title: "Run it", text: "Start opencode, type /models, and choose the ai-routes model.", blocks: () => [{ label: "Run", code: "opencode" }] },
    ],
    verify: "Send a message and check Logs in Gateway.",
    trouble: [AGENT_NOTE, AUTH_NOTE, ["Do not commit opencode.json", "It contains your key. If it lives in a repository, add it to .gitignore, or use the environment-variable form instead."]],
  },
  {
    id: "aider",
    name: "Aider",
    group: "Command line",
    blurb: "Pair programming in your terminal.",
    url: "https://aider.chat",
    needs: "Aider installed (the aider command).",
    steps: [
      { title: "Run it once", text: "The openai/ prefix tells Aider to use an OpenAI-compatible endpoint.", blocks: (v) => [{ label: "Command", code: `aider --openai-api-base ${v.base} --openai-api-key ${v.key} --model openai/${v.model}` }] },
      { title: "Or save the settings", text: "Put these in a file so a plain aider command works.", blocks: (v) => [{ label: ".aider.conf.yml", where: "Project folder or home folder", file: ".aider.conf.yml", code: `openai-api-base: ${v.base}\nopenai-api-key: ${v.key}\nmodel: openai/${v.model}` }] },
    ],
    verify: "Aider prints the model name at start-up. Ask it a question and check Logs.",
    trouble: [["Warnings about unknown model", "Safe to ignore: Aider does not know the context size of a custom model."], AUTH_NOTE],
  },
  {
    id: "goose",
    name: "Goose",
    group: "Command line",
    blurb: "Block's open-source agent.",
    url: "https://block.github.io/goose",
    needs: "Goose installed (the goose command).",
    steps: [
      {
        title: "Set the variables",
        text: "Goose's OpenAI provider reads these.",
        blocks: (v) => [
          { label: "macOS / Linux", code: `export GOOSE_PROVIDER=openai\nexport OPENAI_HOST="${v.origin}"\nexport OPENAI_API_KEY="${v.key}"\nexport GOOSE_MODEL="${v.model}"` },
          { label: "Windows PowerShell", code: `$env:GOOSE_PROVIDER = "openai"\n$env:OPENAI_HOST = "${v.origin}"\n$env:OPENAI_API_KEY = "${v.key}"\n$env:GOOSE_MODEL = "${v.model}"` },
        ],
      },
      { title: "Start a session", text: "Run goose in your project folder.", blocks: () => [{ label: "Run", code: "goose session" }] },
    ],
    verify: "Say hello and watch Logs in Gateway.",
    trouble: [AGENT_NOTE, AUTH_NOTE],
  },
  {
    id: "mcp",
    name: "MCP server",
    group: "Any tool",
    blurb: "Let an AI assistant look at the gateway: routes, resting models, recent errors and token use.",
    needs: "An assistant that supports MCP servers over HTTP (Claude Code, VS Code, Cursor and others).",
    steps: [
      { title: "Claude Code", text: "Run this once.", blocks: (v) => [{ label: "Command", code: `claude mcp add --transport http ai-routes ${v.origin}/mcp --header "Authorization: Bearer ${v.key}"` }] },
      { title: "VS Code", text: "Put this in .vscode/mcp.json, or run MCP: Open User Configuration from the command palette.", blocks: (v) => [{ label: "mcp.json", file: "mcp.json", code: j({ servers: { "ai-routes": { type: "http", url: `${v.origin}/mcp`, headers: { Authorization: `Bearer ${v.key}` } } } }) }] },
      { title: "Let it change routes (optional)", text: "A gateway key can only read, and only sees its own requests. To let the assistant switch routes on or off and add or remove their models, set ADMIN_TOKEN in api/.env to a long random value, restart the API, and use that value in place of the key. Keep it private: it is full admin access." },
    ],
    verify: "Ask the assistant which of your routes' models are resting.",
    trouble: [["401", "The assistant must send the key in the Authorization header, as above."]],
  },
  {
    id: "env",
    name: "Any other tool",
    takes: "all",
    group: "Any tool",
    blurb: "Most OpenAI- and Anthropic-compatible tools read these environment variables.",
    needs: "A tool with a custom base URL or provider setting.",
    steps: [
      { title: "If the tool has an OpenAI-compatible option", text: "Fill its fields with the three values, or set the variables.", blocks: (v) => [...vals([BASE, KEY, MODELS])(v), { label: "macOS / Linux", code: `export OPENAI_BASE_URL="${v.base}"\nexport OPENAI_API_BASE="${v.base}"\nexport OPENAI_API_KEY="${v.key}"` }, { label: "Windows PowerShell", code: `$env:OPENAI_BASE_URL = "${v.base}"\n$env:OPENAI_API_BASE = "${v.base}"\n$env:OPENAI_API_KEY = "${v.key}"` }] },
      { title: "If it expects Anthropic instead", text: "The base URL has no /v1 at the end.", blocks: (v) => [{ label: "macOS / Linux", code: `export ANTHROPIC_BASE_URL="${v.origin}"\nexport ANTHROPIC_AUTH_TOKEN="${v.key}"` }] },
      { title: "Use a route name as the model", text: "Any route name (like best or coding) or any Provider/model name works as the model." },
    ],
    verify: "Run the tool, ask a question and watch Logs in Gateway.",
    trouble: [CONN_NOTE, AUTH_NOTE, ["No custom endpoint option at all", "Tools like Windsurf and Copilot's inline completions have none, so they cannot use the gateway."]],
  },
  {
    id: "curl",
    name: "curl",
    group: "Code & apps",
    blurb: "A quick test from any terminal.",
    steps: [{ title: "Run this in a terminal", blocks: (v) => [{ label: "Request", code: `curl ${v.base}/chat/completions \\
  -H "Authorization: Bearer ${v.key}" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${v.model}", "messages": [{"role": "user", "content": "Hello"}]}'

# Embeddings (use an embedding model from the Models page, e.g. OpenAI/text-embedding-3-small)
curl ${v.base}/embeddings \\
  -H "Authorization: Bearer ${v.key}" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "OpenAI/text-embedding-3-small", "input": "Hello"}'` }] }],
    verify: "Run it: you should get a short reply, and the request shows up in Logs.",
  },
  {
    id: "python",
    name: "Python",
    group: "Code & apps",
    blurb: "The official OpenAI package works as is: only the base URL and key change.",
    steps: [{ title: "Install the package and run this", blocks: (v) => [{ label: "app.py", code: `# pip install openai
from openai import OpenAI

client = OpenAI(base_url="${v.base}", api_key="${v.key}")
r = client.chat.completions.create(
    model="${v.model}",
    messages=[{"role": "user", "content": "Hello"}],
)
print(r.choices[0].message.content)` }] }],
    verify: "Run it: you should get a short reply, and the request shows up in Logs.",
  },
  {
    id: "node",
    name: "Node",
    group: "Code & apps",
    blurb: "Same idea with the OpenAI package for JavaScript and TypeScript.",
    steps: [{ title: "Install the package and run this", blocks: (v) => [{ label: "app.mjs", code: `// npm install openai
import OpenAI from "openai";

const client = new OpenAI({ baseURL: "${v.base}", apiKey: "${v.key}" });
const r = await client.chat.completions.create({
  model: "${v.model}",
  messages: [{ role: "user", content: "Hello" }],
});
console.log(r.choices[0].message.content);` }] }],
    verify: "Run it: you should get a short reply, and the request shows up in Logs.",
  },
  {
    id: "langchain",
    name: "LangChain",
    group: "Code & apps",
    blurb: "Use ChatOpenAI with a custom base URL.",
    steps: [{ title: "Install the package and run this", blocks: (v) => [{ label: "app.py", code: `# pip install langchain-openai
from langchain_openai import ChatOpenAI

llm = ChatOpenAI(base_url="${v.base}", api_key="${v.key}", model="${v.model}")
print(llm.invoke("Hello").content)` }] }],
    verify: "Run it: you should get a short reply, and the request shows up in Logs.",
  },
  {
    id: "anthropic",
    name: "Anthropic SDK",
    group: "Code & apps",
    blurb: "Claude-style tools and the Anthropic SDK work too. Use the address without /v1 as the base URL; any model or route works, not just Claude.",
    steps: [{ title: "Install the package and run this", blocks: (v) => [{ label: "app.py", code: `# pip install anthropic
import anthropic

client = anthropic.Anthropic(base_url="${v.origin}", api_key="${v.key}")
msg = client.messages.create(
    model="${v.model}",
    max_tokens=1024,
    messages=[{"role": "user", "content": "Hello"}],
)
print(msg.content[0].text)` }] }],
    verify: "Run it: you should get a short reply, and the request shows up in Logs.",
  },
  {
    id: "openwebui",
    name: "Open WebUI",
    group: "Code & apps",
    blurb: "Gives you a ChatGPT-style web app on top of your gateway.",
    steps: [
      { title: "Go to Admin Settings, then Connections" },
      { title: "Add an OpenAI connection", text: "Paste the URL and key below, then save. Your routes appear in the model list.", blocks: (v) => [{ label: "Values to paste", code: `URL: ${v.base}\nKey: ${v.key}` }] },
    ],
    verify: "Pick a route in the model list and send a message.",
  },
  {
    id: "more",
    name: "Images and audio",
    group: "Code & apps",
    blurb: "Other endpoints use the same key. Pick a model that can do the job (see the Image, Audio and Embedding filters on the Models page).",
    steps: [{ title: "Pick a model that can do the job", blocks: (v) => [{ label: "Requests", code: `# Image generation
curl ${v.base}/images/generations \\
  -H "Authorization: Bearer ${v.key}" -H "Content-Type: application/json" \\
  -d '{"model": "OpenAI/gpt-image-1", "prompt": "A watercolor fox", "size": "1024x1024"}'

# Text to speech
curl ${v.base}/audio/speech -o hello.mp3 \\
  -H "Authorization: Bearer ${v.key}" -H "Content-Type: application/json" \\
  -d '{"model": "OpenAI/tts-1", "input": "Hello there", "voice": "alloy"}'

# Speech to text
curl ${v.base}/audio/transcriptions \\
  -H "Authorization: Bearer ${v.key}" \\
  -F model=OpenAI/whisper-1 -F file=@clip.mp3

# Responses API (newer OpenAI SDKs): client.responses.create(model="${v.model}", input="Hello")` }] }],
    verify: "The request shows up in Logs.",
  },
]
const GROUPS = ["Editors", "Extensions", "Command line", "Code & apps", "Any tool"] as const

/** Tools whose settings are a file the setup script can edit. */
const SCRIPTED = ["continue", "claude-code", "codex", "aider", "opencode", "copilot", "zed", "goose"]

/** The whole setup as one line to paste into a terminal on the computer running Gateway. */
function setupCommand(script: string, tool: string, v: Vars) {
  const url = v.origin === "http://localhost:3000" ? "" : ` --url "${v.origin}"`
  const sizes = tool === "copilot" || tool === "zed" ? `${v.ctx === 128000 ? "" : ` --context ${v.ctx}`}${v.out === 8192 ? "" : ` --reply ${v.out}`}` : ""
  return `node "${script}" ${tool} --key ${v.key} --model "${v.models.join(",")}"${url}${sizes}`
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }))
  const a = document.createElement("a")
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

function CodeBlock({ b }: { b: Block }) {
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium">
          {b.label}
          {b.where && <span className="ml-2 text-xs font-normal text-muted-foreground">{b.where}</span>}
        </div>
        <div className="flex gap-1.5">
          {b.file && (
            <Button size="xs" variant="outline" onClick={() => download(b.file!, b.code)}>
              <Download /> Download
            </Button>
          )}
          <Button size="xs" variant="outline" onClick={() => copy(b.code, "Copied")}>
            <Copy /> Copy
          </Button>
        </div>
      </div>
      <pre className="overflow-x-auto rounded-lg bg-muted p-3 text-xs leading-relaxed">{b.code}</pre>
    </div>
  )
}

/** Setup for editors, agents, SDKs and chat apps: pick yours and copy the exact config. */
export function AppSetup() {
  const invalidate = useInvalidate()
  const [origin, setOrigin] = useState(BASE_ORIGIN)
  const [key, setKey] = useState("")
  const [picked, setPicked] = useState<string[]>([])
  const [ctx, setCtx] = useState("128000")
  const [out, setOut] = useState("8192")
  const [toolId, setToolId] = useState("cursor")
  const [check, setCheck] = useState<{ ok: boolean; text: string } | null>(null)

  const options = useModelOptions()
  const chosenModels = picked.length ? picked : [options.find((o) => o.value === "auto")?.value || options.find((o) => o.hint === "route")?.value || options[0]?.value || "best"]
  const chosen = chosenModels[0]
  const toggle = (m: string) => setPicked(chosenModels.includes(m) ? (chosenModels.length > 1 ? chosenModels.filter((x) => x !== m) : chosenModels) : [...chosenModels, m])
  const cleanOrigin = origin.trim().replace(/\/+$/, "").replace(/\/v1$/, "") || BASE_ORIGIN
  const vars: Vars = { origin: cleanOrigin, base: `${cleanOrigin}/v1`, key: key.trim() || "ar-YOUR_GATEWAY_KEY", model: chosen, models: chosenModels, ctx: Number(ctx) || 128000, out: Number(out) || 8192 }
  const tool = TOOLS.find((t) => t.id === toolId) ?? TOOLS[0]

  const script = useQuery({ queryKey: ["setup-script"], queryFn: () => api<{ path: string | null }>("/api/setup-script"), staleTime: Infinity })
  const command = script.data?.path && SCRIPTED.includes(tool.id) ? setupCommand(script.data.path, tool.id, vars) : null

  const makeKey = useMutation({
    mutationFn: () =>
      api<{ key: string }>("/api/keys", {
        method: "POST",
        // limited to the models shown, so tools that list models show just those
        json: { name: `ide ${new Date().toISOString().slice(0, 10)}`, allowedModels: chosenModels },
      }),
    onSuccess: (r) => {
      setKey(r.key)
      invalidate("keys")
      toast.success("Key created and filled in. It is shown only here, so keep it.")
    },
    onError,
  })

  const test = useMutation({
    mutationFn: async () => {
      if (!key.trim()) throw new Error("Paste a gateway key first, or press Create a key.")
      // one small request per picked model, one after another so a free tier isn't hit all at once
      const lines: string[] = []
      let failed = 0
      for (const m of chosenModels) {
        const started = Date.now()
        const r = await fetch(`${vars.base}/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key.trim()}` }, body: JSON.stringify({ model: m, max_tokens: 64, messages: [{ role: "user", content: "Reply with the single word: ok" }] }) }).catch(() => {
          throw new Error("Could not reach that address from your browser. Check it is right, and that the server allows it (Settings, Network access).")
        })
        const prefix = chosenModels.length > 1 ? `${m}: ` : ""
        if (!r.ok) {
          failed++
          const body = await r.json().catch(() => null)
          lines.push(`${prefix}${body?.error?.message ?? `HTTP ${r.status}`}`)
          continue
        }
        const dec = (k: string) => decodeURIComponent(r.headers.get(k) ?? "")
        const who = dec("x-ai-routes-provider") ? tx("Answered by {0} · {1}", [dec("x-ai-routes-provider"), dec("x-ai-routes-model")]) : t("Answered")
        lines.push(`${prefix}${tx("Works. {0} in {1} ms.", [who, Date.now() - started])}`)
      }
      if (failed) throw new Error(lines.join("\n"))
      return lines.join("\n")
    },
    onSuccess: (text) => setCheck({ ok: true, text }),
    onError: (e) => setCheck({ ok: false, text: e instanceof Error ? e.message : String(e) }),
  })

  return (
    <>

      <Card className="mb-4">
        <CardHeader>
          <CardTitle>1. Your details</CardTitle>
          <CardDescription>These are only used to fill in the settings below. The key is not saved anywhere.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="ide-origin">Server address</Label>
              <Input id="ide-origin" value={origin} onChange={(e) => setOrigin(e.target.value)} className="font-mono text-xs" />
              <p className="text-xs text-muted-foreground">Use a public address if your tool runs somewhere else (some tools, like Cursor, can't reach localhost).</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ide-key">Gateway key</Label>
              <div className="flex gap-2">
                <Input id="ide-key" value={key} onChange={(e) => setKey(e.target.value)} placeholder="ar-… paste, or create one" className="font-mono text-xs" autoComplete="off" />
                <Button variant="outline" size="icon" aria-label="Create a key for my IDE" title="Create a new key for this" disabled={makeKey.isPending} onClick={() => makeKey.mutate()}>
                  {makeKey.isPending ? <Spinner className="animate-spin" /> : <Plus />}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                <Link to="/connect" hash="keys" className="underline underline-offset-4">
                  Your keys
                </Link>{" "}
                is where you add limits per key.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label>Models or routes</Label>
              <SearchPicker options={options} value={chosen} values={chosenModels} onChange={toggle} title="Models" description="Pick one or several. Routes first, then every provider model" ariaLabel="Models" />
              {chosenModels.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                  {chosenModels.map((m, i) => (
                    <Button key={m} size="xs" variant="secondary" aria-label={`Remove ${m}`} title={`Remove ${m}`} onClick={() => toggle(m)}>
                      <span className="max-w-48 truncate font-mono">{m}</span>
                      {i === 0 && <span className="text-muted-foreground">main</span>}
                      <X />
                    </Button>
                  ))}
                </div>
              )}
              <p className="text-xs text-muted-foreground">A route (like coding) falls back automatically, which suits agents. The first pick is the main one. A key you create here only allows the models shown.</p>
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="ide-ctx">Context window (tokens)</Label>
              <Input id="ide-ctx" inputMode="numeric" value={ctx} onChange={(e) => setCtx(e.target.value)} className="w-36" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ide-out">Max reply (tokens)</Label>
              <Input id="ide-out" inputMode="numeric" value={out} onChange={(e) => setOut(e.target.value)} className="w-36" />
            </div>
            <Button variant="secondary" disabled={test.isPending} onClick={() => test.mutate()}>
              {test.isPending ? <Spinner className="animate-spin" /> : <FlaskConical />} Test connection
            </Button>
            {check && (
              <span className={cn("flex items-center gap-1.5 text-sm whitespace-pre-line", check.ok ? "text-emerald-700 dark:text-emerald-400" : "text-destructive")}>
                {check.ok ? <CircleCheck className="size-4" /> : <CircleX className="size-4" />} {check.text}
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground">The context and reply sizes are only used by tools that ask for them (Zed, Copilot Chat).</p>
        </CardContent>
      </Card>

      <Card className="mb-4">
        <CardHeader>
          <CardTitle>2. Choose your tool</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {GROUPS.map((g) => (
            <div key={g}>
              <div className="mb-2 text-xs font-medium text-muted-foreground">{g}</div>
              <Stagger each className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                {TOOLS.filter((t) => t.group === g).map((t) => (
                  <Button key={t.id} variant="outline" aria-pressed={t.id === tool.id} onClick={() => setToolId(t.id)} className={cn("h-auto justify-start gap-2.5 px-2.5 py-2", t.id === tool.id && "border-primary bg-primary/5 ring-1 ring-primary")}>
                    <ToolLogo id={t.id} className="size-8" />
                    <span className="min-w-0 truncate text-left text-sm font-medium">{t.name}</span>
                  </Button>
                ))}
              </Stagger>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-3">
            <ToolLogo id={tool.id} className="size-10" />
            <span>Set up {tool.name}</span>
            <Badge variant="outline">{tool.group}</Badge>
            {tool.url && (
              <a href={tool.url} target="_blank" rel="noreferrer" className="ml-auto inline-flex min-h-6 items-center gap-1 text-xs font-normal text-muted-foreground underline-offset-4 hover:underline">
                Website <ExternalLink className="size-3" />
              </a>
            )}
          </CardTitle>
          <CardDescription>{tool.blurb}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {tool.needs && (
            <p className="text-sm">
              <span className="font-medium">You need:</span> <span className="text-muted-foreground">{tool.needs}</span>
            </p>
          )}
          {tool.caveat && (
            <p className="flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" /> {tool.caveat}
            </p>
          )}
          {chosenModels.length > 1 && tool.takes !== "all" && (
            <p className="rounded-lg bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
              {tool.name} takes one model at a time here, so these settings use <span className="font-mono text-foreground">{chosen}</span>. To switch, change the model name to {chosenModels.slice(1).join(", ")}.
            </p>
          )}
          {command && (
            <div className="space-y-2.5 rounded-xl border border-primary/30 bg-primary/5 p-3">
              <div>
                <div className="font-medium">Fastest: one command</div>
                <p className="text-sm text-muted-foreground">
                  {key.trim() ? "Run this in a terminal on the computer where Gateway is installed." : "Press + beside Gateway key first, then run this in a terminal on the computer where Gateway is installed."} It adds the gateway to your {tool.name} settings, keeps what is already there and saves a copy of the old file.
                </p>
              </div>
              <CodeBlock b={{ label: "Command", code: command }} />
            </div>
          )}
          {command && <p className="text-sm font-medium">Or do it by hand</p>}
          <ol className="space-y-5">
            {tool.steps.map((st, n) => (
              <li key={st.title} className="flex gap-3">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">{n + 1}</span>
                <div className="min-w-0 flex-1 space-y-2.5">
                  <div>
                    <div className="font-medium">{st.title}</div>
                    {st.text && <p className="text-sm text-muted-foreground">{st.text}</p>}
                  </div>
                  {st.blocks?.(vars).map((b) => (
                    <CodeBlock key={b.label} b={b} />
                  ))}
                </div>
              </li>
            ))}
            <li className="flex gap-3">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-primary-foreground">
                <CircleCheck className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="font-medium">Check that it works</div>
                <p className="text-sm text-muted-foreground">{tool.verify}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" disabled={test.isPending} onClick={() => test.mutate()}>
                    {test.isPending ? <Spinner className="animate-spin" /> : <FlaskConical />} Test the gateway now
                  </Button>
                  <Link to="/logs" className={buttonVariants({ size: "sm", variant: "outline" })}>
                    Open Logs
                  </Link>
                </div>
                {check && (
                  <p className={cn("mt-2 flex items-center gap-1.5 text-sm whitespace-pre-line", check.ok ? "text-emerald-700 dark:text-emerald-400" : "text-destructive")}>
                    {check.ok ? <CircleCheck className="size-4" /> : <CircleX className="size-4" />} {check.text}
                  </p>
                )}
              </div>
            </li>
          </ol>
          {tool.trouble && (
            <div className="space-y-2 border-t pt-4">
              <div className="text-sm font-medium">If something goes wrong</div>
              {tool.trouble.map(([q, a]) => (
                <div key={q} className="rounded-lg bg-muted/50 px-3 py-2 text-sm">
                  <div className="font-medium">{q}</div>
                  <div className="text-muted-foreground">{a}</div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </>
  )
}
