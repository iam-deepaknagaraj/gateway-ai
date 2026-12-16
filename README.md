<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="ui/public/brand/logo-dark.webp">
    <img src="ui/public/brand/logo-light.webp" alt="Gateway" width="360">
  </picture>
</h1>

### One address. Every model you have.

A local AI gateway that puts your API keys, subscriptions and free tiers behind **one OpenAI-compatible endpoint**,<br>
and moves to another model by itself when one is busy.

![Version](https://img.shields.io/badge/version-1.0.0-8250fb)
![Node](https://img.shields.io/badge/node-%E2%89%A522-3c873a)
![Providers](https://img.shields.io/badge/providers-109-f94ba8)
![Tests](https://img.shields.io/badge/tests-275%20passing-2ea44f)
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

```mermaid
flowchart LR
    A[Your editor, app or script] -->|one gateway key| G{Gateway}
    G --> R[Route: coding, fast, reasoning ...]
    R --> F[Free tiers]
    R --> S[Subscriptions]
    R --> P[Paid API keys]
    R --> L[Local models]
    F -. busy or failing .-> S
    S -. busy or failing .-> P
```

## Quick start

You need [Node.js](https://nodejs.org) 22 or newer. In the project folder:

```bash
git clone https://github.com/iam-deepaknagaraj/gateway-ai.git
cd gateway-ai
node start.mjs
```

It installs what is missing, builds, starts and opens `http://localhost:3000`. On Windows you can double-click `start.cmd` instead.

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
cp .env.example .env      # set ADMIN_TOKEN
docker compose up -d --build
```

The database, encryption key and daily backups live in the `ai-routes-data` volume.

</details>

<details>
<summary><b>Run for development</b></summary>

```bash
cd ui && npm install                      # once
```

```bash
cd api && npm install && npm run dev      # API and interface on http://localhost:3000, with hot reload
```

</details>

## Features

### Routing

| Feature | What it does |
|---|---|
| Routes | One name such as `coding` or `fast` standing for an ordered list of models |
| Automatic routes | Built from the models that passed a test, and kept up to date |
| 7 strategies | priority, round-robin, least-used, free-first, fastest, cheapest, adaptive |
| Automatic fallback | Rate limits, errors and slow replies move the request to the next model |
| Sticky conversations | A conversation stays with the model that answered it |
| Merged answers | `merge/<route>` combines the drafts of up to three models |

### Providers and tools

| Feature | What it does |
|---|---|
| 109 provider presets | 56 with a free tier and 12 that need no key, plus any custom OpenAI-compatible address |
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
