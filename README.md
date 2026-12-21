<div align="center">

<h1>
  <img src="https://raw.githubusercontent.com/iam-deepaknagaraj/gateway-ai/main/ui/public/brand/logo-universal.png" alt="Gateway" width="360">
</h1>

### One address. Every model you have.

A local AI gateway that puts your API keys, subscriptions and free tiers behind **one OpenAI-compatible endpoint**,<br>
and moves to another model by itself when one is busy.

![Version](https://img.shields.io/badge/version-1.1.1-8250fb)
[![npm](https://img.shields.io/npm/v/gateway-ai?color=cb3837&label=npm)](https://www.npmjs.com/package/gateway-ai)
[![Release](https://github.com/iam-deepaknagaraj/gateway-ai/actions/workflows/release.yml/badge.svg)](https://github.com/iam-deepaknagaraj/gateway-ai/actions/workflows/release.yml)
[![Docker](https://img.shields.io/docker/v/thedeepaknagaraj/gateway-ai?label=docker&color=2496ed&sort=semver)](https://hub.docker.com/r/thedeepaknagaraj/gateway-ai)
![Node](https://img.shields.io/badge/node-%E2%89%A522-3c873a)
![Providers](https://img.shields.io/badge/providers-185-f94ba8)
![Tests](https://img.shields.io/badge/tests-639%20passing-2ea44f)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Quick start](#quick-start) • [Features](#features) • [Screenshots](#screenshots) • [Guide](docs/GUIDE.md) • [Changelog](CHANGELOG.md)<br>
[Contributing](CONTRIBUTING.md) • [License](LICENSE) • [Security](SECURITY.md)

<img src="docs/screenshots/sign-in.webp" alt="The sign-in page" width="800">

</div>

## Why Gateway?

| Without it | With it |
|---|---|
| Every tool needs its own provider address and key | One address and one key for every tool |
| A rate limit stops your coding agent mid-task | The next model takes over, and is told where the conversation stands |
| Free tiers go unused because switching is work | One ranked list tries your best working models first and falls back down the list |
| You find out what you spent afterwards | Requests, tokens and estimated cost on one page, with limits per key |
| Keys sit in several config files | Provider keys are stored once, encrypted on your computer |

## How it works

![How it works: your editor, app or script sends one gateway key to the Gateway, which picks the best working model (`auto`). It tries free tiers, subscriptions, paid API keys and local models, moving from free tiers to subscriptions to paid keys when one is busy or failing.](https://raw.githubusercontent.com/iam-deepaknagaraj/gateway-ai/main/docs/images/how-it-works.png)

## Quick start

You need [Node.js](https://nodejs.org) 22 or newer.

```bash
npm install -g gateway-ai
```

```bash
gateway-ai
```

It starts on `http://localhost:3000` and opens your browser.

| Command | What it does |
|---|---|
| `gateway-ai --port 8080` | Use another port |
| `gateway-ai --no-open` | Don't open the browser |
| `gateway-ai stop` | Stop a running server |
| `gateway-ai reset` | Delete all saved data and start from scratch. Shows what goes and asks "Are you sure?" first; `--yes` skips the question |
| `npm update -g gateway-ai` | Update |
| `npx gateway-ai` | Run without installing |

Your providers, keys and database are kept in `~/.gateway-ai` (change with `GATEWAY_HOME`), so updating or removing the package leaves them alone. Settings can go in `~/.gateway-ai/.env`. `gateway-ai reset` deletes the data folder (providers, keys, users, logs, backups and the encryption key) after you type `yes`; it won't run while Gateway is running, and the `.env` file is kept. With Docker, start over by removing the container and its volume: `docker rm -f gateway-ai` then `docker volume rm gateway-data`.

### First steps

| Step | What you do |
|---|---|
| 1 | Create your admin account on the first screen |
| 2 | **Keys → Add key**: pick a provider and paste its key. On first run you are asked whether to use the providers that need no key |
| 3 | **Agents**: create a gateway key and pick your editor or app |
| 4 | Point the tool at `http://localhost:3000/v1` |

```bash
curl http://localhost:3000/v1/chat/completions \
  -H "Authorization: Bearer ar-YOUR_GATEWAY_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "auto", "messages": [{"role": "user", "content": "Hello"}]}'
```

<details>
<summary><b>Run with Docker</b></summary>

```bash
docker run -d --name gateway-ai -p 3000:3000 -e ADMIN_TOKEN=choose-a-long-random-string -v gateway-data:/data thedeepaknagaraj/gateway-ai:latest
```

`ADMIN_TOKEN` must be at least 4 characters (longer is safer, because it also works as an admin password for scripts). To use another port on your computer, change the **left** number: `-p 3001:3000` serves it at http://localhost:3001 (Gateway itself always listens on 3000 inside the container).

The image is on [Docker Hub](https://hub.docker.com/r/thedeepaknagaraj/gateway-ai) for Intel and Apple-silicon/ARM computers, and also at `ghcr.io/iam-deepaknagaraj/gateway-ai`. The database, encryption key and daily backups live in the `gateway-data` volume. To build it yourself instead, copy `.env.example` to `.env`, set `ADMIN_TOKEN` and run `docker compose up -d --build`.

</details>

<details>
<summary><b>Run from the source code</b></summary>

```bash
git clone https://github.com/iam-deepaknagaraj/gateway-ai.git
cd gateway-ai
node start.mjs
```

It installs what is missing, builds, starts and opens the app. On Windows you can double-click `start.cmd` instead. Data is kept in `api/data/`.

To work on the code with hot reload, see [Contributing](CONTRIBUTING.md).

</details>

## Features

### Routing

| Feature | What it does |
|---|---|
| One ranked list | Every model that passed its test, scored for intelligence, speed and reliability. Send the model name `auto` to use it from the top |
| Free-tier limits | what providers publish per model, each linked to its source; an opt-in "Update catalog" button fetches a newer list |
| 6 strategies | Balanced, smartest, fastest, most reliable, custom weights, or manual order |
| Two routing engines | Adaptive (default: scores models on recent results and quota left, up to 20 attempts, rests a limited model or key) or Classic (the original ordering, five tries). Switch under Settings → Routing |
| Adaptive routes | With the Adaptive engine: `auto:smart`, `auto:fast`, `auto:cheap`, `auto:reliable`, `auto:balanced`, and your own named chains as `auto:<chain>` |
| Decision routing | Optional: a small model picks the best preset for each new message (off by default) |
| Signed model catalog | Rank, size and published free limits for each model, checked against a signature; updates are opt-in |
| Quota tracking | Requests and tokens per minute, per day and per month counted per key; models near a limit are tried later |
| Automatic fallback | Rate limits, errors and slow replies move the request to the next model |
| Sticky conversations | A conversation stays with the model that answered it |
| Merged answers | `merge/auto` (also `fusion/auto`) combines the drafts of up to three models; a judge model and time limit can be set |
| MCP server | `/mcp`: models, resting models, requests, usage and free models for assistants |

### Providers and tools

| Feature | What it does |
|---|---|
| 185 provider presets | 84 with a free tier and 19 that need no key (including local runners), plus any custom OpenAI-compatible address. **Add key** lists 32 of them (29 with a free tier), and on first run you are asked whether to enable the 6 that need no key |
| Model checks | Lists and tests each account's models, and switches off what does not work |
| API styles | OpenAI (chat, responses, embeddings, images, audio), Anthropic Messages, Gemini, Ollama |
| Editor setup | Copy-ready settings for Cursor, Cline, Continue, Zed, Copilot Chat and more |
| Agent setup command | `gateway-ai setup claude-code`, `opencode`, `codex` or `aider` writes the config for you (backs up the old file; `--dry-run` shows the change first) |
| Keys from the terminal | `gateway-ai keys list` and `gateway-ai keys add <provider>` work with the running server; the provider key is typed at a hidden prompt |
| API docs | `/v1/docs` and `/v1/openapi.json`, no key needed |
| Tab completion | `/v1/completions` for editor autocomplete |
| MCP server | An AI assistant can read models, usage and recent requests |

### Control and safety

| Feature | What it does |
|---|---|
| Key export and import | Export your key list as JSON, CSV or a blank `.env` template (never the keys themselves); import keys from a pasted `.env` |
| Gateway keys | Limits per minute and per day, daily budget, allowed models, expiry |
| Usage and cost | Sessions, token reports and a forecast of when a daily limit will be reached |
| Accounts | Admin and viewer roles, two-factor sign-in, activity log |
| Backups | Daily copy of your settings, with provider keys still encrypted |
| Response cache | Identical requests at temperature 0 are answered from memory; optionally kept, encrypted, across restarts |
| Windows tray icon | `gateway-ai tray`: open, start and stop Gateway from by the clock, and start it at sign-in |
| Server deployment | [docs/DEPLOY.md](docs/DEPLOY.md): Docker with HTTPS, backups and updates |
| Compare and prompts | Ask up to four models side by side; one shared library of system prompts |
| Alerts | Refused keys and limits or budgets at 80% or more, shown in the app and optionally posted to a webhook |
| Privacy masking | Off by default: secrets, emails and card numbers are swapped for placeholders before a chat request leaves, and restored in the reply |
| Projects | Each gateway key can have its own meaning of `auto`, limits and a 30-day report |
| Better routing | Off by default: score each kind of task separately, learn from ratings and retries, retry flawed answers on a stronger model, send a second request when a model is slow |
| Prompt caching | `cache_control` marks reach Anthropic and OpenRouter, and cached tokens are reported |
| More token savings | Off by default: send only likely tools, summarise old messages above a size you set, cap chat-title and commit-message answers |
| Prompt compression | Optional (off by default): shrinks old tool output, tool descriptions and repeated results before sending, never touching your last message |
| Idempotency keys | Send `Idempotency-Key` on a chat request and a retry returns the first answer instead of spending quota twice |
| Answer quality | Thumbs up or down on any answer (apps can use `POST /v1/feedback`), why each model was chosen, and your own test prompts run across models |

### Experience

| Feature | What it does |
|---|---|
| Light and dark | With animations built around the logo |
| Phone and desktop | Responsive, swipeable menu, installable as an app |
| Command palette | Ctrl+K jumps to any page, model or key |
| Language | English |

## Honest limits

- **Free tiers change.** Limits come from each provider's published pages, with a link and a date. If a provider changes a limit, the catalog can be out of date until it is refreshed; where no limit is published, none is shown.
- **Replies can be wrong.** `auto` picks the best model that works right now, not a guaranteed-correct one. Check anything important.
- **Adaptive is newer than Classic.** It is now the default. It scores models on results seen by this gateway, so it needs some traffic before its choices are good; until then it works from the catalog and your ranked list. Switch to Classic under Settings → Routing, or start the server with `ROUTING_ENGINE=classic`.
- **Compression and decision routing are opt-in.** They trade a little extra work for fewer tokens or a better model choice, and are off until you switch them on. Compression never rewrites your last message and discards any result that grew the request or lost a number or an error line.
- **Fusion spends more quota.** It sends one request per model in the panel.
- **Usage is counted from this gateway only.** Requests made to a provider directly are not seen.
- **Everything is free.** There is no paid tier, licence or locked feature.

## Screenshots

| Keys | Agents |
|---|---|
| <img src="docs/screenshots/providers.webp" alt="Keys page with the providers that need no key" width="420"> | <img src="docs/screenshots/connect.webp" alt="Setup guides on the Agents page" width="420"> |

| Models (dark) | Models (light) |
|---|---|
| <img src="docs/screenshots/dashboard.webp" alt="Models page in dark" width="420"> | <img src="docs/screenshots/dashboard-light.webp" alt="Models page in light" width="420"> |

<details>
<summary><b>More screenshots: phone and account</b></summary>

| Sign in | Models | Menu |
|---|---|---|
| <img src="docs/screenshots/phone-sign-in.webp" alt="Sign in on a phone" width="240"> | <img src="docs/screenshots/phone-dashboard.webp" alt="Models on a phone" width="240"> | <img src="docs/screenshots/phone-menu.webp" alt="Menu on a phone" width="240"> |

<img src="docs/screenshots/profile.webp" alt="Account settings" width="800">

</details>

## Tech stack

| Layer | Choice |
|---|---|
| Server | Hono on Node 22+, TypeScript |
| Interface | React 19, Vite, TanStack Router and Query, framer-motion |
| Components | shadcn/ui and Tailwind CSS v4 |
| Database | PGlite (embedded Postgres) with Drizzle ORM |
| Secrets | AES-256-GCM for provider keys |
| Tests | Vitest |
| Layout | Two independent npm projects, `api/` and `ui/` |

The folder name, environment and config entries keep the project's id, `ai-routes`.

## Website

[gateway-ai.pages.dev](https://gateway-ai.pages.dev)

## Documentation

| Read | For |
|---|---|
| [Guide](docs/GUIDE.md) | Concepts, endpoints, configuration, troubleshooting |
| [Changelog](CHANGELOG.md) | What changed in each version |
| [Contributing](CONTRIBUTING.md) | How to set up, test and send a change |
| [Security](SECURITY.md) | How keys are protected and how to report a problem |
| [License](LICENSE) | MIT |

## Acknowledgments

Ideas for free-tier routing came from [OmniRoute](https://github.com/cheaper-inference/omniroute) and [FreeLLMAPI](https://github.com/tashfeenahmed/freellmapi).

## License

[MIT](LICENSE)
