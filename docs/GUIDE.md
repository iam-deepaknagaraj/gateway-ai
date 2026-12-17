# Gateway guide

The details behind the [README](../README.md).

A local AI gateway (the project folder and ids keep the name `ai-routes`). It puts many LLM providers (paid API keys, subscriptions, free tiers) behind **one OpenAI-compatible endpoint**, with routing, automatic fallback, rate-limit awareness and a web admin UI.

Point any OpenAI SDK, editor or script at `http://localhost:3000/v1` and Gateway decides which provider and account serves each request.

```
your app ──▶  /v1/chat/completions  ──▶  route + strategy ──▶  Groq (free key A)
 (OpenAI SDK)       gateway key            fallback on 429/5xx   ──▶  Gemini (free key B)
                                                                  ──▶  Anthropic (paid key)
```

## Tech stack

| Layer | Choice |
|---|---|
| Layout | Two independent npm projects: `api/` and `ui/` (not a monorepo, no workspaces) |
| Server framework | **Hono** on Node 22+ (`@hono/node-server`), TypeScript |
| UI framework | **React 19 + Vite** (SPA), TanStack Router + Query |
| UI components | **shadcn/ui** + **Tailwind CSS v4** (no raw HTML form elements; enforced by `npm run lint`) |
| Database | **PGlite** (embedded Postgres, stored on disk) |
| ORM / migrations | **Drizzle ORM** + drizzle-kit |
| Secrets | Provider keys encrypted with AES-256-GCM |
| Tests | Vitest (api) |
| Package manager | npm only |

## Quick start

Requires Node 22 or newer.

**From npm:**

```bash
npm install -g gateway-ai
gateway-ai              # gateway-ai --help lists the options; gateway-ai stop stops it; gateway-ai reset starts over
```

Data is kept in `~/.gateway-ai/data` and settings in `~/.gateway-ai/.env`; `GATEWAY_HOME` moves both.

**Start over:** `gateway-ai reset` deletes everything in the data folder (providers, accounts and keys, routes, gateway keys, users, logs, backups and the encryption key). It lists what will go, asks "Are you sure?" and needs you to type `yes`; `gateway-ai reset --yes` skips the question for scripts. It refuses to run while Gateway is running (use `gateway-ai stop` first) and keeps your `.env` file. It cannot be undone, so download a backup from Settings first if you might want your setup back.

**From the source code** (installs, builds, starts and opens the browser; Ctrl+C stops it):

```bash
node start.mjs          # on Windows you can also double-click start.cmd
```

**Development** (one port, hot reload):

```bash
cd ui  && npm install                     # once
cd api && npm install && npm run dev      # API and admin UI on http://localhost:3000
```

To run them apart instead, use `npm run dev:api` in `api/` and `npm run dev` in `ui/` (admin UI on :5173).

**Single process** (production style: the api serves the built UI):

```bash
cd ui  && npm install && npm run build
cd ../api && npm install && npm run build && npm start
# open http://localhost:3000
```

**Docker:**

```bash
docker run -d --name gateway-ai -p 3000:3000 -e ADMIN_TOKEN=choose-a-long-random-string -v gateway-data:/data thedeepaknagaraj/gateway-ai:latest
# or build it yourself
docker build -t gateway-ai . && docker run -d --name gateway-ai -p 3000:3000 -e ADMIN_TOKEN=choose-a-long-random-string -v gateway-data:/data gateway-ai
# another port on your computer: change the left number, e.g. -p 3001:3000
```

### First 5 minutes

0. Open the UI. On first run it asks you to **create an admin account** (username + password). After that it shows a sign-in screen. More users can be added under **Settings → Users**.
1. **Providers** → **Add a provider**: pick one from the catalog (about 150 presets; filter by API key, no key needed or free tier). A connect window opens: paste the key, optionally copy your plan's daily limits, and press **Connect**.
2. The same window shows the progress: the key is checked, the models are loaded and tested, and the working ones are added to routes. You can close it; the work carries on.
3. **Connect** → pick your editor or app and press **+** beside **Gateway key** to create a key (shown once) and fill in the settings. Keys and their limits are under **Connect → Your keys**.
   To set up Continue, Claude Code, Codex, Aider or OpenCode in one step, run the command the Connect page shows, or:

   ```bash
   node api/scripts/setup.mjs continue --key ar-YOUR_GATEWAY_KEY --model auto,coding
   ```

   Copilot Chat (`copilot`), Zed (`zed`) and Goose (`goose`) work the same way. It edits only the gateway's entries and saves a copy of the old file. Add `--dry-run` to see the result first.
4. Call the gateway:

```bash
curl http://localhost:3000/v1/chat/completions \
  -H "Authorization: Bearer ar-YOUR_GATEWAY_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "Groq/llama-3.3-70b-versatile", "messages": [{"role": "user", "content": "Hello"}]}'
```

```python
from openai import OpenAI
client = OpenAI(base_url="http://localhost:3000/v1", api_key="ar-YOUR_GATEWAY_KEY")
print(client.chat.completions.create(model="smart", messages=[{"role": "user", "content": "Hi"}]).choices[0].message.content)
```

5. Optional: **Routes** → create an alias like `smart` with several targets, so one model name fans out across providers.

## Concepts

- **Provider**: an upstream API (type + base URL). Types: `openai-compat`, `anthropic` (native Messages API, translated to OpenAI format), `ollama` / `keyless` (no key).
- **Account**: credentials for a provider, with a plan (`free`, `subscription`, `paid`) and a *models to allow* setting (any / free only / paid only). A model counts as free if the provider says so (pricing of 0 or a `:free` id), otherwise it follows the account's plan. Keys are encrypted and never returned by the API. New accounts must pass a connection test first, and each account page lists the models it can use.
- **Model name**: either `Provider/upstream-model` (for example `Groq/llama-3.3-70b-versatile`) or a **route alias**.
- **Route**: an alias with ordered targets `(provider, model, optional pinned account)` and a strategy.
- **Gateway key**: what *your apps* use to call `/v1`. Stored as a hash. Separate from provider keys.

### Strategies

| Strategy | Order of candidates |
|---|---|
| `priority` | Target order, then account id |
| `round-robin` | Rotates the starting point on every request |
| `least-used` | Fewest requests in the last 24 h first |
| `free-first` | `free`, then `subscription`, then `paid` |
| `fastest` | Lowest recent response time first; models with no record keep their order after them |
| `cheapest` | Lowest known price first; unknown prices keep their order after them |
| `adaptive` | The route's order, weighed against each model's success and speed in the last few hours |
| `quota` | The account with the most of its tightest limit still free first (per minute, per day, tokens per day, monthly budget). Accounts with no limit set count as fully free |

The Models page shows each free model's context size and the limits its provider publishes, with a link to the page they came from. Providers that publish nothing are learned from their answers. **Update catalog** downloads a newer list from the project's repository; it runs only when you press it and sends nothing about you.

A conversation stays with the model that answered it, on every route and strategy, for 30 minutes after its last reply. If that model is resting, over a limit or gone, another takes over and is told so. The strategy still decides where each new conversation starts.

For a large request (over 8,000 tokens), your other tested free models with a big enough context wait behind the route's own, so an agent's long conversation still gets an answer when the route's large models are resting.

### Other API styles

| Tool speaks | Point it at | Key |
|---|---|---|
| Gemini | `http://localhost:3000` (it calls `/v1beta/...`) | the usual Gemini key field |
| Ollama | `http://localhost:3000/ollama` | `Authorization: Bearer`, or put it in the address: `/ollama/ar-.../` |

`/v1/rerank`, `/v1/videos/generations` and `/v1/search` are passed to the provider named in `model` ("Provider/name"). They work only with providers that have those endpoints: add one (for search, for example a service with a `/search` address) on the Providers page. Video jobs are only started, not polled.

### Merged answers

Call `merge/<route>` or `fusion/<route>` (for example `fusion/reasoning`) to have up to three of the route's models answer and the route write one reply from their drafts. It uses that many requests, and requests with tools are not merged.

### Install on a phone or desktop

Build both (`npm run build` in `api/` and `ui/`), then:
- **Desktop:** `node api/scripts/desktop.mjs` starts the server if needed and opens the dashboard in its own window. Add `--shortcut` (Windows) for a Desktop icon. Chrome and Edge can also install it from the address bar.
- **Phone:** phones only install a web app over HTTPS. Make a certificate the phone trusts (for example with [mkcert](https://github.com/FiloSottile/mkcert): run `mkcert -install`, then `mkcert <computer address>`, and add mkcert's root certificate to the phone), then start with `TLS_CERT`, `TLS_KEY` and `ADMIN_TOKEN` set. Open `https://<computer address>:3443` on the phone and choose "Add to Home Screen". The plain `http://localhost:3000` address keeps working for tools on the computer. Windows may ask you to allow Node through the firewall.

### Coding agents

| What | How it works |
|---|---|
| Agent test | Routes page, "Test for agents" (also 5 untested models an hour, `AGENT_CHECK_MINUTES=0` turns it off). One request of about 12,000 tokens per model: a tool call with history must come back right. Requests with tools use passed models first and failed ones only if nothing else is left |
| Waiting | If every model is resting and one is back within 20 s (`MAX_WAIT_SECONDS`), the request waits instead of failing |
| Route warning | Routes and Dashboard say when a route cannot serve a 40,000-token request with tools |
| Failed requests | The log detail explains the error and offers to clear the rest or switch the model off |
| Tool lists | Very long tool descriptions are shortened (switch in Settings); names and parameters are untouched |
| Free limits | Published account limits are filled in for new free OpenRouter and Cohere accounts |

### Reranking, search and video

`POST /v1/rerank`, `/v1/search` and `/v1/videos/generations` are passed to the provider you name as `<Provider>/<model>`. Reranking was tested with Cohere (`Cohere/rerank-v3.5`); search and video have not been tried against a real provider.

### Activity and troubleshooting

| What | How it works |
|---|---|
| Sessions | Activity → Sessions groups the last 7 days into conversations (by a hash of the first message; no words are stored) with a timeline of every call |
| Quota forecast | Activity → Token usage says when a daily limit you set would be reached at the last hour's pace |
| Replay | Settings → "Keep failed requests" (off by default): the newest 20 are stored encrypted for a day and can be sent again from the log detail |

### Response cache

An identical request with `temperature: 0` (or an identical embeddings request) sent again with the same key within 10 minutes is answered from memory, shown in Logs as "from cache" with an `x-ai-routes-cache: hit` header. Send `Cache-Control: no-cache` to skip it, or switch it off in Settings.

### MCP server

`POST /mcp` lets an AI assistant read routes, resting models, recent requests and usage with a gateway key (its own requests only). With `ADMIN_TOKEN` it can also switch routes and add or remove their models. The Connect page has the setup.

### Fallback and cooldowns

For each request the gateway tries candidates in strategy order (up to 5 attempts).

| Upstream result | Behaviour |
|---|---|
| 2xx | Return it (streams pass straight through) |
| 429 | Next candidate. Account cools down for `Retry-After` (default 60 s, max 1 h) |
| 5xx or network error | Next candidate. The model rests 30 s |
| No reply in time (when streaming, 15 s plus 1 s per 1,000 tokens sent, at most 60 s, until the first piece of the answer; 60 s otherwise; `FIRST_REPLY_SECONDS` sets both) | Next candidate. The model rests 10 minutes, and the wait counts against its speed ranking |
| 401 / 403 | Next candidate. 10 min cooldown (bad or expired key) |
| Other 4xx (400, 404, 422) | Returned to the client as is, no retry (the request itself is wrong) |
| All candidates failed | The last upstream error is returned |

Accounts over their `rpm` / `rpd` limit, disabled, or cooling down are skipped before any call is made. A stream can only fall back before its first byte. Responses carry `x-ai-routes-account` and `x-ai-routes-fallbacks` headers.

## API

OpenAI-compatible, authenticated with a gateway key:

| Endpoint | Notes |
|---|---|
| `POST /v1/chat/completions` | Streaming and non-streaming, tools, images (for Anthropic: translated) |
| `GET /v1/models` | Route aliases plus `Provider/model` for every enabled provider |

Admin API (used by the UI) lives under `/api/*`: providers, accounts, routes, keys, logs, stats, playground, settings, users. It needs a session from `POST /api/auth/login` (the UI does this), or `Authorization: Bearer $ADMIN_TOKEN` for scripts.

## Configuration

Environment variables, or `api/.env` (see `api/.env.example`):

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Listen port |
| `HOST` | `127.0.0.1` | Listen address. A non-localhost address **requires** `ADMIN_TOKEN` |
| `ADMIN_TOKEN` | unset | Script access to `/api/*` as a bearer token, and required to create the first account when set. **Required** when `HOST` is not localhost |
| `AUTH_DISABLED` | unset | `1` turns the admin login off (single-user localhost convenience; never on a network) |
| `MASTER_KEY` | auto | 64 hex chars. Otherwise generated into `data/master.key` on first run |
| `PGLITE_DIR` | `./data/pglite` | Database directory |
| `LOG_RETENTION_DAYS` | `30` | Usage logs older than this are deleted (`0` = keep) |
| `UI_DIST` | auto | Folder of the built UI (found automatically in `../ui/dist` or `./public`) |
| `TLS_CERT`, `TLS_KEY` | unset | Certificate and key files. Adds an HTTPS address for other devices (needs `ADMIN_TOKEN`) |
| `HTTPS_PORT`, `HTTPS_HOST` | `3443`, `0.0.0.0` | Where the HTTPS address listens |
| `ALLOW_INSECURE_ADMIN` | unset | `1` allows a network `HOST` without `ADMIN_TOKEN` (not recommended) |

## Security model

How to report a problem: [SECURITY.md](../SECURITY.md).

- Default bind is `127.0.0.1`. The server **refuses to start** on any other address unless `ADMIN_TOKEN` is set.
- Provider keys are AES-256-GCM encrypted in the database. The API only ever returns metadata.
- **Back up `data/master.key` (or your `MASTER_KEY`) together with the database.** Without it the stored keys cannot be decrypted.
- Admin accounts: passwords hashed with scrypt; sessions are random tokens stored only as SHA-256 hashes (30 days, revoked on sign-out or password change). 5 failed logins lock that username/address for 15 minutes.
- Gateway keys are hashed (SHA-256). A new key is shown once.
- CORS allows only `localhost` / `127.0.0.1` origins. Request bodies are capped at 25 MB.
- Admins can change everything; viewers can only look around and use the Playground. Gateway keys can carry their own limits and budgets.

## Project layout

```
ai-routes/
  api/                      Hono server
    src/gateway/            router (resolve + filter), strategies, fallback rules
    src/providers/          adapters (openai-compat, anthropic), presets, registry
    src/routes/             /v1 (gateway) and /api (admin)
    src/db/                 Drizzle schema, PGlite client, migrations, log pruning
    drizzle/                SQL migrations (npm run db:generate after schema changes)
    tests/                  Vitest suites
  ui/                       React admin UI
    src/pages/              dashboard, providers, routes, connect, logs, playground, profile, settings
    src/components/ui/      shadcn components (the only place raw form elements may appear)
  Dockerfile
```

## Development

```bash
cd api
npm test               # strategies, fallback, adapters, admin API, auth, migrations
npm run typecheck
npm run db:generate    # after editing src/db/schema.ts
npm run db:migrate     # applied automatically on startup too

cd ../ui
npm run build          # tsc + vite build
npm run lint           # fails on any raw <input>/<select>/<form>/<button>/... outside components/ui
```

Existing databases created before migrations existed are adopted automatically on first start.

## Troubleshooting

- **`Application Control policy has blocked this file` (Windows)**: some native Node addons are blocked on locked-down machines. Both projects use Vite 7 with `@rollup/wasm-node` (via an npm `overrides` entry) to avoid rollup's native binary.
- **`Refusing to listen on 0.0.0.0 without ADMIN_TOKEN`**: set `ADMIN_TOKEN`, or keep `HOST=127.0.0.1`.
- **Mobile / tablet**: the UI is responsive; secondary table columns are hidden on narrow screens.
- **Forgot the admin password**: stop the server and start it once with `AUTH_DISABLED=1`, then change it under Profile → Security (or delete the `users` row and set up again).
- **All accounts "cooling down"**: Providers page → *Clear cooldown* on the account, or wait for the cooldown to end.
- **`No models found` in Playground**: add an account for a provider (the model list comes from the provider's `/models`), or create a route.

## No-auth providers and logos

- `cd api && npm run check:keyless` re-tests every no-auth preset live (model list + one real chat call, no `Authorization` header). Free anonymous services change often, so re-run it when one stops working.
- Provider logos are the sites' own icons in `ui/public/logos/`. `cd ui && npm run logos` re-downloads them.

## Tab completion

`POST /v1/completions` (and `/v1/fim/completions`) serve editor autocomplete. Send `prompt`, optionally `suffix`; common fill-in-the-middle markers inside the prompt are understood too. The request goes to a chat model and the reply is trimmed to the bare text, so any route works; `auto` means the `fast` route here. The answer arrives in one piece, even when streaming.

## Suggest routes

Routes → **Suggest routes** picks the models you have switched on (not failing, within each account's free/paid setting) and proposes routes for use cases such as coding, reasoning, chat, fast, vision, long context, or your own (a name plus a sentence). With **Ask an AI**, the strongest tested model on your accounts ranks them; only model names are sent to it. **Names and sizes only** needs no AI call, and is also the fallback if the AI fails. You review and edit the result before anything is created; existing aliases are skipped unless you choose to replace them.

## Playground

Two tabs: **Chat**, and **Compare models** (one prompt to several models side by side).

A ChatGPT-style chat through your gateway: searchable model/route picker, streaming markdown with copyable code blocks, regenerate, stop, up to 5 image attachments (button, paste or drag-and-drop; images are downscaled in the browser), and a chat history kept in your browser (images are not saved). Image input needs a vision-capable model.

## More providers

The catalog also includes open-model hosts (Ollama Cloud, Scaleway, Chutes, Parasail, FriendliAI, Inference.net, GMI, Nscale, Baseten, Venice, Mancer...), more aggregators (ZenMux, Electron Hub, AI/ML API, Glama, Requesty, Helicone) and free-tier providers from the OmniRoute Free-Tiers wiki (LongCat, PublicAI, BazaarLink, Hack Club, InclusionAI, Reka, Arcee, Tencent Hunyuan). I tested each one anonymously: none of these accept chat without a key (UncloseAI, PublicAI, Hack Club, BazaarLink and Gitlawb all refused), so the only truly no-auth providers remain Kilo, OVHcloud, AI Horde and APILLMFree.

Code blocks in the Playground are syntax-highlighted (highlight.js, loaded on demand, light and dark themes).

Every catalog provider has a description, a website link and (when it needs a key) a "Get key" link to its key page. The text lives in `api/src/providers/preset-info.ts`. Account and dashboard lists show provider logos.

Provider choosers (new account, route targets) show logos and have a search box.

### Quality levels in Suggest routes

Besides the plain route (`best`), Suggest routes can create `best:high`, `best:medium` and `best:low` for every use case. High holds the strongest models, low the small, fast and cheap ones. In AI mode the judge is asked for each level separately; in names-and-sizes mode the whole ranking is split into thirds. The judge picker is searchable and shows provider logos.

## Provider page workflow

The **Providers** page has two tabs: **Connected** (your accounts, with test, edit, delete and **Sync & check models**) and **Add a provider** (the catalog). Click a connected provider to open its page at `/providers/<id>`: description and links, keys, and the account's models with per-model switches, testing, sync, auto-sync and auto-check.

The catalog has tabs (All, Popular, Latest, No auth, Free tier) and an "Offers" filter (Text, Reasoning, Vision, Images, Video). The offers are a guide to what each provider typically has; the gateway itself routes chat/text requests only. Catalog metadata lives in `api/src/providers/preset-info.ts`.

## Models page and model kinds

**Models** (sidebar) lists every model the gateway can serve right now across all providers: provider and account on, model switched on and available, inside the account's free/paid setting, and not failing its last test. Filter by status (tested OK / not tested), free or paid, kind and provider, search, copy the `Provider/model` name, or switch a model off. The data comes from `GET /api/models/working`.

Model lists show a kind per model (text, reasoning, vision, code, image, video, audio, embedding, safety), with filter chips. Providers rarely publish capabilities, so kinds are guessed from the model name (`ui/src/lib/model-kinds.ts`).

## Keys, spend and limits

- **Gateway keys** (Connect → Your keys) can carry limits: requests per minute, tokens per day, a daily budget in USD, a list of allowed models (`best`, `Groq/*`, ...), and an expiry date. Each key shows its own 24-hour requests, tokens and estimated cost. A key over a limit gets HTTP 429 (or 403 for a model it may not use).
- **Cost tracking:** prices per 1M tokens are read from the provider's model list when it publishes them (OpenRouter-style pricing, OpenCode Zen) and can be set by hand with the `$` button on a model. Every answer is logged with an estimated cost; models with no known price are left out of the totals. Free models cost $0.
- **Account budgets and limits:** each account can have a monthly budget plus requests per minute/day. The gateway stops using an account that reached its budget and falls back to the others. The Dashboard shows spend and raises "Needs attention" alerts (budget used up, key rejected by the provider, account cooling down, key near its limit or expiring).
- **Provider quota:** `x-ratelimit-*` headers the provider sends are remembered per account and shown ("provider says 7 of 10 requests left"). When a provider reports nothing left until a reset time, that account rests until then.
- **Images:** a request that contains an image is sent to vision-capable models first when you call a route.
- **Connect** (sidebar) has copy-ready setup for Cursor, Cline, Continue, Open WebUI, Aider, LangChain, Python, Node and curl.
- **Local models:** presets for Ollama, LM Studio, llama.cpp, vLLM, LocalAI and Jan (free, no key). In Docker, use `host.docker.internal` instead of `localhost`.

## Backups

Settings has Download backup / Restore from file for providers, accounts, models, routes and gateway keys (not logs). A copy is also saved once a day to `BACKUP_DIR` (default `data/backups` under the data folder, newest `BACKUP_KEEP=7` kept; `0` turns it off). API keys stay encrypted in the file: keep `data/master.key` (or `MASTER_KEY`) with it.

## Docker Compose

```
copy .env.example .env      # set ADMIN_TOKEN
docker compose up -d --build
```
Data (database, encryption key, daily backups) lives in the `ai-routes-data` volume. The image has a health check on `/health`.

## Endpoints

All of these use the same gateway key and the same routing, fallback, limits and usage log.

| Endpoint | For |
|---|---|
| `POST /v1/chat/completions` | Chat (OpenAI format), streaming, tools, images in |
| `POST /v1/messages` | Anthropic Messages format (use the address without `/v1` as the Anthropic SDK base URL; `x-api-key` works) |
| `POST /v1/responses` | OpenAI Responses format (function tools; built-in tools such as web search are not supported) |
| `POST /v1/embeddings` | Embeddings |
| `POST /v1/images/generations` | Image generation |
| `POST /v1/audio/speech` | Text to speech |
| `POST /v1/audio/transcriptions`, `/v1/audio/translations` | Speech to text (multipart upload) |
| `GET /v1/models` | Routes and models |

Embeddings, images and audio need a provider that offers them (OpenAI, many OpenAI-compatible hosts, local runners). Anthropic's own API has none of these, so those requests skip it.

## Security

- **Roles:** an admin can change everything; a viewer can look around and use the Playground but not change anything (and cannot see backups, network settings or the activity log). The last admin can't be removed or demoted.
- **Two-factor sign-in:** each user can turn on an authenticator-app code (Profile → Security). Eight one-time recovery codes are shown once. An admin can reset a user's two-factor if they lose their phone and codes.
- **Admin activity log:** Settings shows every change and sign-in (who, what, result, address). Request contents are never recorded. Kept 180 days (`AUDIT_RETENTION_DAYS`).
- **Network access:** Settings can limit the admin UI and the `/v1` gateway to listed addresses or IPv4 ranges, and list extra websites allowed to call the gateway from a browser (CORS). This computer is always allowed. Behind your own reverse proxy set `TRUST_PROXY=1` so the real client address is used.
