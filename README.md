<div align="center">

<h1>
  <img src="https://raw.githubusercontent.com/iam-deepaknagaraj/gateway-ai/main/ui/public/brand/logo-universal.png" alt="Gateway" width="360">
</h1>

### One address. Every model you have.

A local AI gateway that puts your API keys, subscriptions and free tiers behind **one OpenAI-compatible endpoint**,<br>
and moves to another model by itself when one is busy.

![Version](https://img.shields.io/badge/version-1.0.11-8250fb)
[![npm](https://img.shields.io/npm/v/gateway-ai?color=cb3837&label=npm)](https://www.npmjs.com/package/gateway-ai)
[![Release](https://github.com/iam-deepaknagaraj/gateway-ai/actions/workflows/release.yml/badge.svg)](https://github.com/iam-deepaknagaraj/gateway-ai/actions/workflows/release.yml)
[![Docker](https://img.shields.io/docker/v/thedeepaknagaraj/gateway-ai?label=docker&color=2496ed&sort=semver)](https://hub.docker.com/r/thedeepaknagaraj/gateway-ai)
![Node](https://img.shields.io/badge/node-%E2%89%A522-3c873a)
![Providers](https://img.shields.io/badge/providers-109-f94ba8)
![Tests](https://img.shields.io/badge/tests-282%20passing-2ea44f)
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
| Free tiers go unused because switching is work | Routes try free models first and fall back to paid ones |
| You find out what you spent afterwards | Requests, tokens and estimated cost on one page, with limits per key |
| Keys sit in several config files | Provider keys are stored once, encrypted on your computer |

## How it works

![How it works: your editor, app or script sends one gateway key to the Gateway, which picks a route (coding, fast, reasoning ...). A route tries free tiers, subscriptions, paid API keys and local models, moving from free tiers to subscriptions to paid keys when one is busy or failing.](https://raw.githubusercontent.com/iam-deepaknagaraj/gateway-ai/main/docs/images/how-it-works.png)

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
| 2 | **Providers → Add a provider**: pick one and paste its key (some need none) |
| 3 | **Connect**: pick your editor or app and create a gateway key |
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
| Routes | One name such as `coding` or `fast` standing for an ordered list of models |
| Automatic routes | Built from the models that passed a test, and kept up to date |
| Free-tier limits | what providers publish per model, each linked to its source; an opt-in "Update catalog" button fetches a newer list |
| 8 strategies | priority, round-robin, least-used, free-first, fastest, cheapest, adaptive, quota |
| Automatic fallback | Rate limits, errors and slow replies move the request to the next model |
| Sticky conversations | A conversation stays with the model that answered it |
| Merged answers | `merge/<route>` (also `fusion/<route>`) combines the drafts of up to three models |
| MCP server | `/mcp`: routes, resting models, requests, usage and free models for assistants; admins can also re-route and edit routes |

### Providers and tools

| Feature | What it does |
|---|---|
| 158 provider presets | 64 with a free tier and 19 that need no key (including local runners), plus any custom OpenAI-compatible address |
| Model checks | Lists and tests each account's models, and switches off what does not work |
| API styles | OpenAI (chat, responses, embeddings, images, audio), Anthropic Messages, Gemini, Ollama |
| Editor setup | Copy-ready settings for Cursor, Cline, Continue, Zed, Copilot Chat and more |
| Tab completion | `/v1/completions` for editor autocomplete |
| MCP server | An AI assistant can read routes, usage and recent requests |

### Control and safety

| Feature | What it does |
|---|---|
| Gateway keys | Limits per minute and per day, daily budget, allowed models, expiry |
| Usage and cost | Sessions, token reports and a forecast of when a daily limit will be reached |
| Accounts | Admin and viewer roles, two-factor sign-in, activity log |
| Backups | Daily copy of your settings, with provider keys still encrypted |
| Response cache | Identical requests at temperature 0 are answered from memory |

### Experience

| Feature | What it does |
|---|---|
| Light and dark | With animations built around the logo |
| Phone and desktop | Responsive, swipeable menu, installable as an app |
| Languages | English, Spanish, Chinese, Hindi, Tamil, Telugu, Kannada, Malayalam |

## Screenshots

| Providers | Connect |
|---|---|
| <img src="docs/screenshots/providers.webp" alt="Provider catalog" width="420"> | <img src="docs/screenshots/connect.webp" alt="Connect an editor or app" width="420"> |

| Dashboard (dark) | Dashboard (light) |
|---|---|
| <img src="docs/screenshots/dashboard.webp" alt="Dashboard in dark" width="420"> | <img src="docs/screenshots/dashboard-light.webp" alt="Dashboard in light" width="420"> |

<details>
<summary><b>More screenshots: phone and profile</b></summary>

| Sign in | Dashboard | Menu |
|---|---|---|
| <img src="docs/screenshots/phone-sign-in.webp" alt="Sign in on a phone" width="240"> | <img src="docs/screenshots/phone-dashboard.webp" alt="Dashboard on a phone" width="240"> | <img src="docs/screenshots/phone-menu.webp" alt="Menu on a phone" width="240"> |

<img src="docs/screenshots/profile.webp" alt="Profile page" width="800">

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
