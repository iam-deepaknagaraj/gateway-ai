/** `models` is everything picked, in order; `model` is the first of them, for tools that take only one. */
export type Vars = { origin: string; base: string; key: string; model: string; models: string[]; ctx: number; out: number }
export type Block = { label: string; code: string; file?: string; where?: string }
export type Step = { title: string; text?: string; blocks?: (v: Vars) => Block[] }
/** One route to the same result, when a tool can be set up in more than one way. */
export type Way = { id: string; label: string; steps: Step[] }
export type Tool = {
  id: string
  name: string
  group: "Editors" | "Extensions" | "Command line" | "Code & apps" | "Any tool"
  blurb: string
  url?: string
  needs?: string
  steps?: Step[]
  ways?: Way[]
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
  ["CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY", "1"], // lists the gateway's models under /model
  ...(v.models[2] ? [["ANTHROPIC_DEFAULT_OPUS_MODEL", v.models[2]] as [string, string]] : []),
]
const AGENT_NOTE: [string, string] = ["The agent loops or says the model can't use tools", "Agents call tools constantly. Use auto, or models that support tool calling (see the tool-calling tag on the Models page) instead of a single small model."]
const AUTH_NOTE: [string, string] = ["401 or 'invalid API key'", "The key must be a gateway key starting with ar-, not a provider key. Create one with the + button above or on the Gateway keys page."]
const CONN_NOTE: [string, string] = ["Connection refused or timed out", "The tool must be able to reach the server address above. If the tool runs on another machine or in the cloud, use a public address for this server instead of localhost."]

export const TOOLS: Tool[] = [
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
      { title: "Open the model settings", text: "In Cursor open Settings (Ctrl/Cmd + Shift + J), then Models." },
      { title: "Paste your key and address", text: "Under API Keys, paste the key into OpenAI API Key. Turn on Override OpenAI Base URL and paste the base URL, ending in /v1.", blocks: vals([BASE, KEY]) },
      { title: "Add the models", text: "Add each name below and switch it on.", blocks: vals([MODELS]) },
      { title: "Use it in chat", text: "Open chat (Ctrl/Cmd + L), pick the model, and send a message." },
    ],
    verify: "Ask the chat anything. Then open Analytics, Requests in Gateway: the request should appear within a second.",
    trouble: [
      CONN_NOTE,
      AUTH_NOTE,
      ["The request never reaches Gateway", "Cursor may send a model whose name starts with claude- or gemini- its own way and skip your address. Use auto."],
      ["Cursor's own models stop working", "The override applies to every OpenAI model. Switch it off to use Cursor's models again."],
      ["Tab completion does not use it", "Tab completion stays on Cursor's own models. Custom keys are for chat."],
    ],
  },
  {
    id: "zed",
    name: "Zed",
    takes: "all",
    group: "Editors",
    blurb: "Add the gateway as an OpenAI-compatible provider in Zed's agent panel.",
    url: "https://zed.dev",
    needs: "A recent Zed with the Agent panel.",
    ways: [
      {
        id: "ui",
        label: "In Zed",
        steps: [
          { title: "Open Agent Settings", text: "Run agent: open settings from the command palette, then choose Add Provider under LLM Providers." },
          { title: "Enter the provider", text: "Name it ai-routes, so the key variable matches. Add one model entry for each name.", blocks: vals([["Provider", () => "ai-routes"], ["API URL", (v) => v.base], KEY, MODELS, ["Context", (v) => String(v.ctx)]]) },
          { title: "Pick the model", text: "In the Agent panel model picker choose ai-routes and start a thread." },
        ],
      },
      {
        id: "file",
        label: "settings.json",
        steps: [
          {
            title: "Merge this into settings.json",
            text: "Add the language_models section. If you already have one, add ai-routes inside it. Do not put the key in this file.",
            blocks: (v) => [
              {
                label: "settings.json",
                where: "macOS/Linux: ~/.config/zed/settings.json. Windows: %APPDATA%\\Zed\\settings.json",
                file: "settings.json",
                code: j({ language_models: { openai_compatible: { "ai-routes": { api_url: v.base, available_models: v.models.map((m) => ({ name: m, display_name: `ai-routes: ${m}`, max_tokens: v.ctx, max_output_tokens: v.out, capabilities: { tools: true, images: false, parallel_tool_calls: false, prompt_cache_key: false } })) } } } }),
              },
            ],
          },
          { title: "Give Zed the key", text: "Paste it in the provider's settings, where Zed keeps it in your system keychain. Or set this variable and restart Zed.", blocks: (v) => [{ label: "Environment variable", code: `AI_ROUTES_API_KEY=${v.key}` }] },
          { title: "Pick the model", text: "In the Agent panel model picker choose ai-routes and start a thread." },
        ],
      },
    ],
    verify: "Send a message in the Agent panel. It should answer, and the request shows in Gateway.",
    trouble: [["The model does not appear", "settings.json must stay valid JSON. Merge into an existing language_models block instead of adding a second one."], ["Edit prediction does not use it", "Zed sets up edit prediction separately."], AUTH_NOTE],
  },
  {
    id: "jetbrains",
    name: "JetBrains IDEs",
    group: "Editors",
    blurb: "IntelliJ IDEA, PyCharm, WebStorm, GoLand and the rest.",
    url: "https://www.jetbrains.com/ai",
    needs: "A JetBrains IDE with AI Assistant. Some features need a JetBrains AI subscription, and an organisation admin can turn custom providers off.",
    steps: [
      { title: "Open the providers page", text: "Settings, Tools, AI Assistant, Providers & API keys. Find Third-party AI providers." },
      { title: "Add the provider", text: "Set Provider to OpenAI-compatible, fill in URL and API Key, and tick Tool calling.", blocks: vals([["URL", (v) => v.base], KEY]) },
      { title: "Test and apply", text: "Press Test Connection, then Apply." },
      { title: "Assign the model", text: "Models are not used until assigned. Under Models Assignment set Core features and Instant helpers, and set the Context window (the default is 64,000).", blocks: vals([MODEL, ["Context", (v) => String(v.ctx)]]) },
    ],
    verify: "Open AI Chat and send a message.",
    trouble: [CONN_NOTE, AUTH_NOTE, ["Code completion does not use it", "Inline completion has its own AI Completion settings and needs a completion (FIM) model."], ["No OpenAI-compatible option", "Update the IDE, or ask your admin whether third-party providers are allowed."]],
  },
  {
    id: "void",
    name: "Void",
    takes: "all",
    group: "Editors",
    blurb: "The open-source Cursor alternative.",
    url: "https://voideditor.com",
    caveat: "Void has since been rebuilt as a different product. These steps are for the older, VS Code based editor, and we could not confirm them in current official docs.",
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
      { title: "Open Cline settings", text: "Click the Cline icon in the sidebar, then the gear." },
      { title: "Choose the provider", text: "API Provider: OpenAI Compatible." },
      { title: "Fill in Base URL, API Key and Model", text: "Under Model Configuration you can also set the context window and maximum output tokens.", blocks: vals([BASE, KEY, ["Model", (v) => v.model]]) },
      { title: "Start a task", text: "Describe a task. Use auto, or a model that supports tool calling, so Cline can read and edit files." },
    ],
    verify: "Cline answers and shows token counts; the request appears in Gateway Logs.",
    trouble: [AGENT_NOTE, AUTH_NOTE, CONN_NOTE],
  },
  {
    id: "roo",
    name: "Roo Code",
    group: "Extensions",
    blurb: "Cline's fork with modes and profiles.",
    url: "https://github.com/RooCodeInc/Roo-Code",
    caveat: "Roo Code was shut down on 15 May 2026 and its repository is read-only. These steps work only for a copy you already have. For a new setup use Cline or Kilo Code.",
    needs: "VS Code with the Roo Code extension installed.",
    steps: [
      { title: "Open settings", text: "Click the Roo Code icon, then the gear. Add or edit a configuration profile." },
      { title: "Choose the provider", text: "API Provider: OpenAI Compatible." },
      { title: "Fill in the fields", text: "Paste these and save.", blocks: vals([BASE, KEY, ["Model", (v) => v.model]]) },
      { title: "Pick a mode", text: "Choose Code, Architect or Ask. A profile can be set per mode if you want a different model for each." },
    ],
    verify: "Send a message. A reply and a new row in Gateway Logs means it works.",
    trouble: [AGENT_NOTE, AUTH_NOTE],
  },
  {
    id: "kilo",
    name: "Kilo Code",
    takes: "all",
    group: "Extensions",
    blurb: "Another Cline-family agent for VS Code and JetBrains.",
    url: "https://kilo.ai",
    steps: [
      { title: "Open the Providers tab", text: "Open Kilo Code's settings (gear), go to Providers, scroll to the bottom and choose Custom provider." },
      { title: "Fill in the dialog", text: "Set Provider API to OpenAI Compatible. Kilo adds /chat/completions itself, so the Base URL ends at /v1.", blocks: vals([["Provider ID", () => "ai-routes"], ["Name", () => "Gateway"], BASE, KEY]) },
      { title: "Add the models", text: "Press Fetch models, or type each name under Models. Then press Submit.", blocks: vals([MODELS]) },
      { title: "Pick the model", text: "Choose it in the model list and start a task." },
    ],
    verify: "Send a message and check Requests in Gateway.",
    trouble: [AGENT_NOTE, AUTH_NOTE, CONN_NOTE],
  },
  {
    id: "continue",
    name: "Continue",
    takes: "all",
    group: "Extensions",
    blurb: "Chat, edit and autocomplete for VS Code and every JetBrains IDE.",
    url: "https://continue.dev",
    caveat: "The Continue project says its repository is no longer maintained. It still works, but expect no fixes.",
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
        text: "Add this entry under models too. It uses auto, since autocomplete sends many tiny requests, each counting against your free limits. Keep the slash at the end of apiBase.",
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
    url: "https://code.visualstudio.com/docs/agent-customization/model-providers",
    needs: "VS Code 1.122 or newer with Copilot Chat.",
    caveat: "Custom models are for chat. Inline code completions keep using GitHub's own model.",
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
    blurb: "Anthropic's coding CLI, running on any model through your gateway.",
    url: "https://docs.anthropic.com/en/docs/claude-code",
    needs: "Claude Code installed (the claude command).",
    ways: [
      {
        id: "file",
        label: "Settings file",
        steps: [
          {
            title: "Add the gateway to settings.json",
            text: "Merge the env section into the file, so every session uses the gateway. The first model picked is the main one, the second does small background tasks and a third is used for Opus. Keep this file out of your repository: it holds your key.",
            blocks: (v) => [{ label: "settings.json", where: "~/.claude/settings.json (Windows: %USERPROFILE%\\.claude\\settings.json)", file: "settings.json", code: j({ env: Object.fromEntries(claudeEnv(v)) }) }],
          },
          { title: "Start it", text: "Run claude in your project folder. /model lists the gateway's models.", blocks: () => [{ label: "Run", code: "claude" }] },
        ],
      },
      {
        id: "shell",
        label: "This terminal only",
        steps: [
          {
            title: "Set the variables",
            text: "They last until you close the terminal. A value in settings.json wins over these.",
            blocks: (v) => [
              { label: "macOS / Linux", code: claudeEnv(v).map(([k, x]) => `export ${k}="${x}"`).join("\n") },
              { label: "Windows PowerShell", code: claudeEnv(v).map(([k, x]) => `$env:${k} = "${x}"`).join("\n") },
            ],
          },
          { title: "Start it", text: "Run claude in the same terminal.", blocks: () => [{ label: "Run", code: "claude" }] },
        ],
      },
    ],
    verify: "Type a short question at the claude prompt. Then check Requests in Gateway: the model shown there is the one that really answered.",
    trouble: [["404 or 'not found'", "The base URL must NOT end in /v1 for Claude Code: it adds /v1/messages itself."], ["Auth conflict warning", "Set ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY, not both."], AGENT_NOTE, AUTH_NOTE],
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
        text: "Put this in your user config file (create it if it does not exist), not in a project folder.",
        blocks: (v) => [{ label: "config.toml", where: "~/.codex/config.toml (Windows: %USERPROFILE%\\.codex\\config.toml)", file: "config.toml", code: `model = "${v.model}"\nmodel_provider = "ai-routes"\n\n[model_providers.ai-routes]\nname = "ai-routes"\nbase_url = "${v.base}"\nenv_key = "AI_ROUTES_API_KEY"\nwire_api = "responses"` }],
      },
      { title: "Set the key", text: "Codex reads the key from this variable.", blocks: (v) => [{ label: "macOS / Linux", code: `export AI_ROUTES_API_KEY="${v.key}"` }, { label: "Windows PowerShell", code: `$env:AI_ROUTES_API_KEY = "${v.key}"` }] },
      { title: "Run it", text: "Start codex in your project folder.", blocks: () => [{ label: "Run", code: "codex" }] },
    ],
    verify: "Ask it something small and check Logs in Gateway.",
    trouble: [["wire_api = \"chat\" is no longer supported", 'Current Codex only speaks the Responses API. Set wire_api = "responses" in every provider block, including ones you no longer use.'], AGENT_NOTE, AUTH_NOTE],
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
    needs: "Aider installed: python -m pip install aider-install, then aider-install.",
    ways: [
      {
        id: "file",
        label: "Config file",
        steps: [
          { title: "Save the settings", text: "Then a plain aider command uses the gateway.", blocks: (v) => [{ label: ".aider.conf.yml", where: "Project folder or home folder", file: ".aider.conf.yml", code: `openai-api-base: ${v.base}\nopenai-api-key: ${v.key}\nmodel: openai/${v.model}` }] },
          { title: "Run it", blocks: () => [{ label: "Run", code: "aider" }] },
        ],
      },
      {
        id: "env",
        label: "Variables",
        steps: [
          {
            title: "Set the variables",
            text: "On Windows, setx needs a new terminal afterwards.",
            blocks: (v) => [
              { label: "macOS / Linux", code: `export OPENAI_API_BASE="${v.base}"\nexport OPENAI_API_KEY="${v.key}"` },
              { label: "Windows", code: `setx OPENAI_API_BASE "${v.base}"\nsetx OPENAI_API_KEY "${v.key}"` },
            ],
          },
          { title: "Run it", text: "The openai/ prefix is required.", blocks: (v) => [{ label: "Run", code: `aider --model openai/${v.model}` }] },
        ],
      },
    ],
    verify: "Aider prints the model name at start-up. Ask it a question and check Requests.",
    trouble: [["Warnings about unknown model", "Safe to ignore: Aider does not know the context size of a custom model."], AUTH_NOTE],
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    group: "Command line",
    blurb: "Qwen's coding agent for the terminal.",
    url: "https://github.com/QwenLM/qwen-code",
    needs: "Qwen Code installed (the qwen command).",
    steps: [
      { title: "Merge this into settings.json", text: "Keep any other settings the file already has.", blocks: (v) => [{ label: "settings.json", where: "~/.qwen/settings.json", file: "settings.json", code: j({ env: { AI_ROUTES_API_KEY: v.key }, modelProviders: { openai: v.models.map((m) => ({ id: m, name: `ai-routes ${m}`, envKey: "AI_ROUTES_API_KEY", baseUrl: v.base })) }, security: { auth: { selectedType: "openai" } }, model: { name: v.model } }) }] },
      { title: "Run it", text: "Start qwen in your project folder.", blocks: () => [{ label: "Run", code: "qwen" }] },
    ],
    verify: "Send a message and check Logs in Gateway.",
    trouble: [AGENT_NOTE, AUTH_NOTE],
  },
  {
    id: "crush",
    name: "Crush",
    group: "Command line",
    blurb: "Charm's terminal coding agent.",
    url: "https://github.com/charmbracelet/crush",
    needs: "Crush installed (the crush command).",
    steps: [
      { title: "Add these lines to crushrc", blocks: (v) => [{ label: "crushrc", where: "~/.config/crush/crushrc (Windows: %USERPROFILE%\\.config\\crush\\crushrc)", file: "crushrc", code: [`provider add ai-routes --type completions --base-url "${v.base}" --api-key "${v.key}"`, ...v.models.map((m) => `model add ai-routes/${m} --name "${m}" --context-window ${v.ctx}`)].join("\n") }] },
      { title: "Pick the model", text: "Start crush, press Ctrl+L and choose an ai-routes model.", blocks: () => [{ label: "Run", code: "crush" }] },
    ],
    verify: "Send a message and check Logs in Gateway.",
    trouble: [AGENT_NOTE, AUTH_NOTE],
  },
  {
    id: "goose",
    name: "Goose",
    group: "Command line",
    blurb: "Block's open-source agent.",
    url: "https://goose-docs.ai",
    needs: "Goose installed (CLI or Desktop).",
    ways: [
      {
        id: "env",
        label: "Variables",
        steps: [
          {
            title: "Set the variables",
            text: "OPENAI_HOST is the address without /v1: Goose adds v1/chat/completions itself.",
            blocks: (v) => [
              { label: "macOS / Linux", code: `export GOOSE_PROVIDER=openai\nexport OPENAI_HOST="${v.origin}"\nexport OPENAI_API_KEY="${v.key}"\nexport GOOSE_MODEL="${v.model}"` },
              { label: "Windows PowerShell", code: `$env:GOOSE_PROVIDER = "openai"\n$env:OPENAI_HOST = "${v.origin}"\n$env:OPENAI_API_KEY = "${v.key}"\n$env:GOOSE_MODEL = "${v.model}"` },
            ],
          },
          { title: "Start a session", blocks: () => [{ label: "Run", code: "goose session" }] },
        ],
      },
      {
        id: "custom",
        label: "Custom provider",
        steps: [
          { title: "Add a custom provider", text: "Run goose configure, choose Custom Providers, then Add A Custom Provider, type OpenAI Compatible. In Desktop: Settings, Models, Configure providers, Add Custom Provider.", blocks: () => [{ label: "Run", code: "goose configure" }] },
          { title: "Enter the details", text: "A custom provider wants the full path, not just the address.", blocks: vals([["Name", () => "gateway"], ["URL", (v) => `${v.base}/chat/completions`], KEY, MODELS]) },
          { title: "Start a session", blocks: () => [{ label: "Run", code: "goose session start --provider gateway" }] },
        ],
      },
    ],
    verify: "Say hello and watch Requests in Gateway.",
    trouble: [["goose configure will not take my model name", "Its OpenAI option cannot take custom names. Set GOOSE_MODEL, or use the custom provider."], AGENT_NOTE, AUTH_NOTE],
  },
  {
    id: "mcp",
    name: "MCP server",
    group: "Any tool",
    blurb: "Let an AI assistant look at the gateway: your models, resting models, recent errors and token use.",
    needs: "An assistant that supports MCP servers over HTTP (Claude Code, VS Code, Cursor and others).",
    ways: [
      { id: "claude", label: "Claude Code", steps: [{ title: "Run this once", text: "Add --scope user to have it in every project. Check it with claude mcp list.", blocks: (v) => [{ label: "Command", code: `claude mcp add --transport http ai-routes ${v.origin}/mcp --header "Authorization: Bearer ${v.key}"` }] }] },
      { id: "vscode", label: "VS Code", steps: [{ title: "Add it to mcp.json", text: "The top key is servers. Put this in .vscode/mcp.json, or run MCP: Open User Configuration from the command palette.", blocks: (v) => [{ label: "mcp.json", file: "mcp.json", code: j({ servers: { "ai-routes": { type: "http", url: `${v.origin}/mcp`, headers: { Authorization: `Bearer ${v.key}` } } } }) }] }] },
      { id: "cursor", label: "Cursor", steps: [{ title: "Add it to mcp.json", text: "Cursor's top key is mcpServers. Put this in .cursor/mcp.json.", blocks: (v) => [{ label: "mcp.json", where: ".cursor/mcp.json", file: "mcp.json", code: j({ mcpServers: { "ai-routes": { url: `${v.origin}/mcp`, headers: { Authorization: `Bearer ${v.key}` } } } }) }] }] },
    ],
    verify: "Ask the assistant which of your models are resting.",
    trouble: [["401", "The assistant must send the key in the Authorization header, as above."], ["The server does not appear", "Check the top key: servers for VS Code, mcpServers for Cursor."]],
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
      { title: "Pick the model", text: "Use auto, or any Provider/model name, as the model." },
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
    blurb: "Claude-style tools and the Anthropic SDK work too. Use the address without /v1 as the base URL; any model works, not just Claude.",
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
    takes: "all",
    group: "Code & apps",
    blurb: "Gives you a ChatGPT-style web app on top of your gateway.",
    url: "https://docs.openwebui.com/getting-started/quick-start/connect-a-provider/starting-with-openai-compatible",
    ways: [
      {
        id: "direct",
        label: "Installed directly",
        steps: [
          { title: "Open Connections", text: "Admin Settings, then Connections, then OpenAI." },
          { title: "Add the connection", text: "Press Add Connection, fill in URL and API Key, then Save.", blocks: vals([["URL", (v) => v.base], KEY]) },
          { title: "Pick the model", text: "Start a new chat and choose it in the model list." },
        ],
      },
      {
        id: "docker",
        label: "Running in Docker",
        steps: [
          { title: "Use the host's address", text: "Inside a container, localhost means the container itself. On Linux also start the container with --add-host=host.docker.internal:host-gateway." },
          { title: "Add the connection", text: "Admin Settings, Connections, OpenAI, Add Connection, then Save.", blocks: vals([["URL", (v) => v.base.replace(/\/\/(localhost|127\.0\.0\.1)/, "//host.docker.internal")], KEY]) },
          { title: "Pick the model", text: "Start a new chat and choose it in the model list." },
        ],
      },
    ],
    verify: "Pick auto in the model list and send a message.",
    trouble: [["No models appear", "Check the URL ends in /v1 and that the container can reach it."], AUTH_NOTE],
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

/** How each tool is set up, and how far its steps were checked against the maker's own documentation. */
export type How = "In the app" | "Config file" | "Terminal" | "Code"
export const CHECKED = "21 Dec 2026"
export const META: Record<string, { how: How; docs?: string; source: "docs" | "search" | "unchecked"; badge?: string }> = {
  cursor: { how: "In the app", source: "unchecked" },
  zed: { how: "In the app", docs: "https://zed.dev/docs/ai/use-api-access", source: "docs" },
  jetbrains: { how: "In the app", docs: "https://www.jetbrains.com/help/ai-assistant/use-custom-models.html", source: "docs" },
  void: { how: "In the app", source: "unchecked", badge: "Old version" },
  cline: { how: "In the app", docs: "https://docs.cline.bot/provider-config/openai-compatible", source: "docs" },
  roo: { how: "In the app", docs: "https://github.com/RooCodeInc/Roo-Code", source: "docs", badge: "Shut down" },
  kilo: { how: "In the app", docs: "https://kilo.ai/docs/ai-providers/openai-compatible", source: "docs" },
  continue: { how: "Config file", docs: "https://docs.continue.dev/customize/model-providers/top-level/openai", source: "docs", badge: "Unmaintained" },
  copilot: { how: "Config file", docs: "https://code.visualstudio.com/docs/agent-customization/model-providers", source: "search" },
  "claude-code": { how: "Config file", docs: "https://code.claude.com/docs/en/llm-gateway-connect", source: "docs" },
  codex: { how: "Config file", docs: "https://developers.openai.com/codex/config-advanced", source: "search" },
  opencode: { how: "Config file", docs: "https://opencode.ai/docs/providers/", source: "search" },
  aider: { how: "Terminal", docs: "https://aider.chat/docs/llms/openai-compat.html", source: "docs" },
  "qwen-code": { how: "Config file", docs: "https://qwenlm.github.io/qwen-code-docs/en/users/configuration/model-providers/", source: "docs" },
  crush: { how: "Config file", docs: "https://crush.charm.land/providers/custom", source: "docs" },
  goose: { how: "Terminal", docs: "https://goose-docs.ai/docs/getting-started/providers", source: "docs" },
  openwebui: { how: "In the app", docs: "https://docs.openwebui.com/getting-started/quick-start/connect-a-provider/starting-with-openai-compatible", source: "search" },
  mcp: { how: "Config file", docs: "https://code.claude.com/docs/en/mcp", source: "search" },
  langchain: { how: "Code", docs: "https://docs.langchain.com/oss/python/integrations/chat/openai", source: "docs" },
  anthropic: { how: "Code", docs: "https://github.com/anthropics/anthropic-sdk-python", source: "unchecked" },
  env: { how: "Terminal", source: "unchecked" },
  curl: { how: "Code", source: "unchecked" },
  python: { how: "Code", source: "unchecked" },
  node: { how: "Code", source: "unchecked" },
  more: { how: "Code", source: "unchecked" },
}
