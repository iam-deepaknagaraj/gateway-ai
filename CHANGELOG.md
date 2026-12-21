# Changelog

What changed in each version. The version number is set with `node scripts/version.mjs <number>`.

## 1.1.2 (2026-12-21)

- Ask before using the free providers that need no key

## 1.1.1 (2026-12-21)

- Update README numbers and screenshots; remove the empty Language row

## 1.1.0 (2026-12-18)

- Adaptive routing engine, now the default (Settings → Routing; `ROUTING_ENGINE=classic` or the Classic choice keeps the original): scores models on recent results, speed, intelligence and quota left, up to 20 attempts, rests limited models and keys
- New strategies and routes: Custom weights, `auto:smart|fast|cheap|reliable|balanced`, named chains as `auto:<chain>`, optional decision routing
- Four-window quota tracking (requests and tokens per minute and day, monthly token budget) from a signed model catalog with sourced limits; opt-in catalog updates
- Models page rebuilt as a dashboard: strategy card, budget bars, router pressure, sortable table, model detail page, Image/Audio/Embeddings/Decision/Search/Fusion tabs, Ctrl+K command palette
- Optional prompt compression (lossless, standard, aggressive), fusion judge settings, `Idempotency-Key`, `/v1/docs` and `/v1/openapi.json`, more MCP tools
- `gateway-ai setup` writes agent config for Claude Code, OpenCode, Codex and Aider
- Keys: import from a .env file, free-providers checklist; Analytics: server events, first-word timing; Usage: 90 days and by provider
- Keys: export list (JSON, CSV, .env template), provider quota signals; model page: your own per-key request limits; Settings: optional system-date line; Fusion: choose the panel models; `X-Fallback-Detail: 1` adds timings to the fallback trail
- 27 more providers from freellmapi's list in Add key (20 with free routes): FreeInference, FreeModel, Inferbase, IteraCompute, KiosAPI, LLMTR, Lucidity, Meldport, NovAI, Plugsky, Router9, Typhoon, cheapllm.shop, Gizmo, Nabh, Septor, SimpleLLM, Zro, DreamPrompting, TokenReply, plus Clod, Kado, MegaNova, Munito, AINative, B.AI and Pollinations (API key). Each endpoint answered when tested; free-route wording follows freellmapi's notes
- Key-less providers are remembered per provider: a new one in a later version is added on the next start, one you removed stays removed, and any whose models were never fetched are fetched at start
- Adaptive engine upkeep: degraded mode now follows real provider health, resting keys are probed for early recovery, and a late attempt is cut off when the time budget ends; unified groups can be created and edited on the Models page
- The interface is English only; translations were removed

## 1.0.13 (2026-12-18)

- Do not fetch every provider's catalogue when listing models for a route-only key

## 1.0.12 (2026-12-17)

- Fix automatic routes crashing when a provider is deleted mid-rebuild

## 1.0.11 (2026-12-17)

- README: a logo that reads on light and dark, and the flowchart as a picture so it shows on npm

## 1.0.10 (2026-12-17)

- Security: make drizzle-kit's old loader use a patched esbuild (fixes the open esbuild alert)

## 1.0.9 (2026-12-17)

- Token savings and speed, free-tier catalog and 158 providers: Savings and Speed cards, quota strategy, fusion alias, re-route all, update check

## 1.0.8 (2026-12-17)

- Docker and CLI: name the container, explain ports, require a 16+ character ADMIN_TOKEN, add gateway-ai reset, Docker Hub overview

## 1.0.7 (2026-12-17)

- Docs: use the Docker Hub image thedeepaknagaraj/gateway-ai

## 1.0.6 (2026-12-17)

- Release workflow: also push the container image to Docker Hub when configured

## 1.0.5 (2026-12-17)

- CLI: survive a non-JSON reply on the port and say clearly when the port is taken

## 1.0.4 (2026-12-17)

- Run the translation step through @rolldown/plugin-babel for Vite 8 and plugin-react 6
- deps: bump vite from 7.3.8 to 8.4.2 in /api
- deps: bump vite from 7.3.8 to 8.4.2 in /ui
- deps: bump @vitejs/plugin-react from 5.2.0 to 6.3.1 in /ui
- deps: bump vitest from 3.2.7 to 5.1.2 in /api
- ci: bump the actions group with 2 updates

## 1.0.3 (2026-12-16)

- Recognise Google's address by host name, and two code scan fixes

## 1.0.2 (2026-12-16)

- Docs: install from npm, one command to run locally, how releases work
- Issue forms, pull request template, Dependabot, CodeQL and install checks
- Every push to main releases: npm, GitHub release, GitHub package and container image

## 1.0.1 (2026-12-16)

- Releases are now published to npm from GitHub. The app itself is unchanged.

## 1.0.0 (2026-12-16)

First release under the name Gateway.

- One OpenAI-compatible address for API keys, subscriptions and free tiers, with routes, automatic fallback and usage tracking.
- Anthropic, Responses, Gemini and Ollama API styles.
- Admin accounts with roles and two-factor sign-in, gateway keys with limits, backups.
- New look in light and dark, an animated sign-in page, a Profile page and a menu that swipes on phones.
- Interface in eight languages.
- A website: https://gateway-ai.pages.dev
