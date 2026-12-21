# Redesign notes

Findings and baselines recorded while executing `docs/REDESIGN-PLAN.md`. Newest at the bottom of each section.

## Phase 0 baseline (2026-12-18, branch `redesign/phase-0-shell`)

| Item | Value |
|---|---|
| API tests before Phase 0 | 313 passing in 43 files |
| API tests after Phase 0 | 318 passing in 45 files (+5: keep-list 2, routing engine 3) |
| UI translations (existing gap, not from this work) | `npm run i18n:missing` reports 682 of 914 texts translated |
| UI production build | `dist/` about 3.3 MB; main JS chunk 2,083 kB (635 kB gzip), CSS 108 kB (19 kB gzip) |
| API routes registered | 116 method+path entries, all listed in `api/tests/keep-list.test.ts` |
| UI routes | `/`, `/agents`, `/analytics`, `/keys`, `/models`, `/playground`, `/settings` (`ui/scripts/routes.snapshot.txt`) |
| `app_settings` keys in use | `security`, `saver`, `replay`, `rank-strategy`, `free-limits`, and now `routing-engine` |

## Corrections to the plan

- **UI pages.** The plan's keep list names Usage, Sessions, Logs, Replay and Profile as pages. They are not separate routes: they live as tabs and panels inside Analytics, Keys and Settings (`ui/src/pages/usage.tsx`, `sessions.tsx`, `logs.tsx`, `profile.tsx` are rendered by those pages). The route snapshot therefore has 7 entries, not 11. Keep them reachable from the same places.
- **API surfaces already present** (so P5 is smaller): `/v1/videos/generations`, `/v1/audio/transcriptions`, `/v1/audio/translations`, `/v1/rerank`, `/v1/search`, `/v1/fim/completions`, `/v1/messages`, `/v1/responses`. Still absent: a moderation route, `/v1/docs`.
- **Settings storage.** `app_settings` holds one JSON or plain string per key; there is no typed settings table. New settings in P1.5 follow the same pattern (one key per setting, defaults in code).
- **T0.5.** `routingEngine` is stored and served (`GET/PUT /api/routing-engine`, `classic` default). `router.ts` does not read it yet: it will in P4 when a second engine exists, so there is no unused code in between.
- **Commits.** The owner has not approved commits yet, so T0.1 was skipped and all Phase 0 work is uncommitted in the working tree.

## Environment notes

- Windows, Node 26, npm 12. Dev server: `cd api; npm run dev` (serves the UI with hot reload on :3000; restart it after API changes).
- A redesign test server on port 3100 uses `.redesign-data/` (login in `.redesign-data/LOGIN.txt`); delete that folder to reset it.

## Phase 1 (data model) done

Migration `api/drizzle/0023_brown_korg.sql` adds 11 tables: `model_catalog`, `rate_limit_usage`, `rate_limit_cooldowns`, `provider_quota_state`, `model_monthly_usage`, `server_logs`, `fallback_config`, `profiles`, `profile_models`, `unified_groups`, `unified_group_members`. No existing table is changed. API tests: 341 passing in 47 files (+23 over Phase 0). `tests/hardening.test.ts` counts tables on a fresh database; it now expects 24 (13 + 11).

| Task | What was built | Where |
|---|---|---|
| T1.1 | Catalog table, `loadCatalog()`, `platformOf()`; `rankedModels()` adds an optional `catalog` field (null when there is no row, so nothing changes for existing models) | `schema.ts`, `gateway/catalog.ts`, `gateway/ranking.ts` |
| T1.2 | `parseBudget`, `effectiveMonthlyBudget`, `normalizeBudgetInput`, `monthlyBudgetScore` with tests for every label shape | `lib/budget.ts`, `tests/budget.test.ts` |
| T1.3 | Ledger tables; `pruneQuotaLedger()` (usage older than a day, ended cooldowns; at most once a minute) called from the existing prune job; `model_monthly_usage` | `gateway/quota-store.ts`, `index.ts` |
| T1.4 | `GET/PUT /api/fallback` (replace the whole ordered chain), `GET/POST/PUT/DELETE /api/profiles` (`auto:<name>` alias, one active profile, reserved names refused) | `routes/admin-chains.ts` |
| T1.5 | One `routing-settings` JSON value with every freellmapi default; out-of-range values fall back to the default; `GET/PUT /api/routing-settings` | `lib/routing-settings.ts` |

Decisions and differences from the plan:
- **Trigger, not application code.** The plan said SQLite triggers become application-level upserts. A Postgres trigger on `usage_logs` works on PGlite and means the two places that write usage rows (`routes/v1.ts`) did not need to change, so the hot path is untouched. The migration also back-fills the table from existing logs.
- **Keys by `providerId`.** Ledger, chain and group tables use Gateway's `providerId` (and `accountId` for keys). Only `model_catalog` uses the preset id (`platform`, e.g. `groq`), because catalog data is the same on every install. `platformOf()` maps a provider to its preset by base URL, then by name; a custom endpoint has no platform and no catalog row.
- **The monthly budget card now reads `model_monthly_usage`**, so "used" survives log pruning (before, it summed `usage_logs`, which is pruned after 30 days).
- **Stored, not enforced yet.** `freeOnly`, `keySelection`, headroom, explore, time budget, peak hours and custom weights are saved and validated, but nothing reads them until Phase 4. `routing-engine` is likewise only stored.
- **Not built in Phase 1 on purpose:** routes for unified groups (tables exist; endpoints come with T4.9), seeding `model_catalog` (T2.1), and anything that changes which model answers a request.
- The first real run of the migration on a database with history back-fills `model_monthly_usage` from `usage_logs` in one statement.

## Phase 2 (catalog, free for everyone) done

API tests: 358 passing in 48 files (+17: `tests/catalog.test.ts`). UI typecheck, lint and build pass.

| Task | What was built | Where |
|---|---|---|
| T2.1 | `seedCatalog()`: for every chat model of a provider that matches a preset, a `derived` row with intelligence rank (1 = smartest by name, per provider), size tier, the limits the provider publishes (`free-limits.json`) and the largest context window reported. Runs at startup and after each model-sync pass. Rows from the catalog or edited by hand are never changed | `gateway/catalog-seed.ts` |
| T2.2 | `catalog.json` format (zod): models, quirks, version `YYYY.MM.DD[.N]`; `applyCatalog()` merges all-or-nothing, refuses a version that is not newer, leaves `source = "user"` rows alone and writes only the fields the file gives | `providers/catalog-file.ts` |
| T2.3 | Detached Ed25519 signature over the raw bytes, checked before the JSON is parsed; `scripts/catalog-keys.mjs gen|sign|verify` | `providers/catalog-file.ts`, `scripts/catalog-keys.mjs` |
| T2.4 | `checkCatalog()` (two plain GETs, 15 s timeout, 10 MB cap); job wakes hourly and checks at most every 12 h, also across restarts; `catalogAutoUpdate` default on; "Check now" runs the signed catalog check and the older published-limits fetch | `gateway/catalog-sync.ts`, `routes/admin-catalog.ts` |
| T2.5 | Quirks stored with the catalog and returned as `notes` on each ranked model (provider-wide, or one model) | `gateway/ranking.ts` |
| T2.6 | Settings > General > "Model catalog" card (version, counts, auto-update switch, Check now, last result, notes). It replaces freellmapi's Premium page | `ui/src/components/catalog-card.tsx` |

Routes added: `GET /api/catalog`, `PUT /api/catalog/settings`, `POST /api/catalog/check` (all in the keep-list test).

Decisions, and things the owner must do:
- **R4 is enforced by the schema.** A catalog model with `limits` or `monthlyTokenBudget` and no `source` URL plus `checked` date is rejected, so an unsourced number cannot enter through the feed.
- **No signing key yet, so downloads are off.** `BUILT_IN_CATALOG_KEY` is empty by design: until the owner runs `node scripts/catalog-keys.mjs gen`, keeps the private key safe, signs `catalog/catalog.json` and sets the public key (in that constant, or as `CATALOG_PUBLIC_KEY` on the server), `checkCatalog()` refuses every download and the card says so. Everything else (derived rows, limits, budget card) works without it. The repo's `catalog/catalog.json` is an empty placeholder with the format described in `catalog/README.md`; it still needs real, sourced models.
- **Where the file is fetched from.** Default `https://raw.githubusercontent.com/iam-deepaknagaraj/gateway-ai/main/catalog/catalog.json` (+ `.sig`); override with `CATALOG_URL`.
- **The old "Update catalog" button was not wired.** `updateCatalog()` for `free-limits.json` existed, but nothing in the API or UI called it (the README describes a button). "Check now" now calls it. It stays manual only: the job does not fetch that unsigned file by itself, which keeps the "only on request" promise in `free-limits.ts`.
- **Translations.** The card adds 18 English texts; `npm run i18n:missing` now reports 682 of 932 translated (it was 682 of 914). They are translated in T8.1, like the other cards written in plain English.
- **Not done on purpose:** showing notes in the Keys page and the Models table (they are in the API; UI comes with T6.x), and no catalog rows with real limits beyond what `free-limits.json` already has.

## Phase 3 (quota engine) done

API tests: 420 passing in 49 files (+62 in `tests/quota-engine.test.ts`). **No existing file was changed**: the engine is new code in `api/src/gateway/quota/`, nothing calls it yet, `classic` is still the only router (P4 wires it in), and the old `limits.ts` is untouched. The keep-list and the whole earlier suite pass as before.

| Task | File | What it does |
|---|---|---|
| T3.1 | `ledger.ts` | Four windows per (provider, model, key): RPM/TPM 60 s sliding, RPD/TPD sliding 24 h, or since midnight Pacific for Google. `recordRequest/recordTokens`, `canMakeRequest/canUseTokens` (say which window blocked). A failed database write is kept in memory (pruned, 5000 events at most per target) and still counts |
| T3.2 | `leases.ts` | `acquireLease/releaseLease` (idempotent), counted against minute and day windows; age cap max(30 min, 2 x timeout + 2 min), 0 timeout = never; optional `MAX_CONCURRENT_REQUESTS_PER_KEY[_<PLATFORM>]` |
| T3.3 | `pools.ts` | Provider-wide pools (daily requests, daily tokens, minute requests, Cloudflare neurons) counted across every model of one key; environment caps `PROVIDER_DAILY_REQUEST_CAP_<P>`, `..._DAILY_TOKEN_CAP_<P>`, `..._MINUTE_REQUEST_CAP_<P>`, `CLOUDFLARE_DAILY_NEURON_CAP` (0 = off) |
| T3.4 | `cooldowns.ts` | Ladder 2 min / 10 min / 1 h / 24 h over a rolling 24 h; a burst with healthy counters = 90 s with no step; unknown limits cap at 10 min; local endpoints 5 s; Retry-After wins when longer (authoritative); 402 credit 24 h, 403 tier 24 h, daily exhausted until the reset (Google: Pacific midnight, never shorter than Retry-After); stored with its source |
| T3.5 | `learn.ts` | `parseProviderLimit` ("Limit N" plus a confident axis, day before minute, tokens before requests) and `learnLimitFromError`, which writes to the catalog row and only ever tightens. The Groq message `Limit 30000, Requested 33476` is a test |
| T3.6 | `probe.ts` | 60 s scan; ripe = half served and at least 60 s left; backoff 2/4/8/15 min; first sighting delayed by a jitter; 3 per pass; clears all guessed rests of the key; `COOLDOWN_PROBE_DISABLED` |
| T3.7 | `ledger.ts` | `windowUsedFraction(provider, model, keys, limits)`: worst of four windows on the key with the most room, one grouped scan memoised 5 s, null without limits |
| T3.8 | `classify.ts` | `classifyFailure({status, body})` returns skip scope, cooldown reason, penalty (0/1/3), whether to learn, whether to retry. One test row per row of the reference table |

Decisions and things to know:
- **R4 in pools.** Only the two figures read from official pages on 2026-12-18 are built in: OpenRouter `:free` 50 per day (1000 with $10+ credits) and Cloudflare 10,000 neurons per day, stopping at 9,000. Caps the reference lists for NVIDIA (40 rpm), ModelScope, Requesty and NavyAI are **not** built in because their pages were not checked: set them with the environment variables, or add them to the catalog later with a source.
- **Neurons.** Nothing here guesses a Cloudflare price per model; `recordNeurons` takes the figure from its caller (P4 can add a sourced price table).
- **Ladder memory is in process.** The count of ladder steps is kept in memory (24 h window), so a restart starts the ladder from the bottom; the cooldowns themselves are stored in the database and survive.
- **Learned limits** go on the `model_catalog` row, so a later signed catalog update can overwrite a tightened value; it will be learned again on the next rejection.
- **Skipped from the reference:** the `checkin` cooldown source (a single provider's feature), `provider_quota_state` reads for key selection (P4, with `least-remaining`).
- **Probe needs a key check.** `runCooldownProbePass` takes a function that answers "does this key work?"; P4 supplies it from the existing key test.

## Phase 4 (router and scoring) done

API tests: 488 passing in 53 files (+68: `scoring`, `engine-order`, `engine-loop`, `engine-routing`). **`classic` is still the default and its behaviour is unchanged**: the whole earlier suite passes untouched, and a test checks that with `classic` there is no new header, no ledger write and `auto:smart` still answers 400. Select `bandit` with `PUT /api/routing-engine {"engine":"bandit"}`; it applies on the next request and switching back is instant.

| Task | Where | Status |
|---|---|---|
| T4.1 scoring formulas | `gateway/engine/scoring.ts` | done: Beta sampling (seedable), decay, speed, tier-first intelligence, headroom ramp, rate-limit penalty, strategy weights, peak hours, overrides |
| T4.2 stats | `engine/stats.ts` | done: 7 days, 2-day half-life, timeouts count as failures and as speed, 401/402/403 count against the key only |
| T4.3 chain | `engine/chain.ts` | done: `auto`, `auto:smart/fast/cheap/reliable/balanced`, `auto:<profile>`, unified-group slug; source order active profile, then fallback chain |
| T4.4 ordering | `engine/order.ts` | done: seven strategies, `match_tier` as outer key, combined headroom, `MODEL_ROUTING_OVERRIDES` |
| T4.5 key selection | `engine/order.ts` | done: auto (75/25 Thompson), least-remaining (unknown 0.5, shared pools ignored), round-robin |
| T4.6 retry loop | `engine/loop.ts`, `routes/v1.ts` | done for chat: 20 attempts, 45 s budget (attempts 0 and 1 always run), breaker, `x-fallback-trail`, `x-routed-via`, exhaustion summary. Not done: opt-in `x-fallback-detail` is built (`formatDetail`) but not yet sent; aborting an in-flight attempt when the budget runs out (hedging) is not built |
| T4.7 benching | `engine/outcome.ts` | done: 3 failures in 15 min bench the model on all keys for 10 min; empty answers forgiven twice |
| T4.8 sticky + gates | `auto-pick.ts` | `x-session-id` added; vision, tools, context and `prefer` gates were already in `resolve()` and still apply |
| T4.9 unified groups | `engine/chain.ts` | resolution done and tested (strict failover inside the group, `match_tier` 1). No API or screen to create groups yet: that belongs with the dashboard (P6) |
| T4.10 degraded mode | `engine/degraded.ts` | state machine done and tested; the planner stops exploring and rolling dice while degraded. **Nothing feeds it health readings yet**, so it stays "normal" until P5/P6 wire the health pass |
| T4.11 parity harness | `tests/engine-routing.test.ts` | done: 200 seeded random situations; bandit never serves a disabled, resting or over-limit model, never adds a model classic excluded, and always finds one when one is usable |
| T4.12 flip default | not done | needs the owner's approval, as planned |

How it plugs in: `resolve()` calls `planWithBandit()` in place of `orderCandidates()` only when the engine is `bandit`; the classic gates (account limits, cooldowns, budgets, context) still run first, so bandit can only remove or reorder, never add. The chat loop in `routes/v1.ts` calls `engineLease/engineSuccess/engineFailure` only when the engine is `bandit`. Other surfaces (embeddings, images, speech, responses, messages) still use their own loops.

Behaviour worth knowing:
- Classic route strategies map to bandit ones: `priority` and `fastest` stay, `balanced/smartest/reliable/custom/decision` are accepted as they are, everything else (`round-robin`, `least-used`, `free-first`, `cheapest`, `adaptive`, `quota`) becomes `balanced`.
- Local endpoints (loopback and private addresses) rest only 5 seconds, per the reference. Tests run on 127.0.0.1, so they see that.
- The classic per-account cooldowns keep running alongside the engine's own, so a rate-limited model is rested by both; the engine's exhaustion summary only appears when its own gates cause the block.
- The ledger starts empty when `bandit` is first turned on, so limits only start counting from then.
- `decision` picks `reliable` for tool-using requests, `fastest` under 2,000 tokens, `smartest` over 30,000, otherwise `balanced`. That mapping is mine, not the reference's; change it in `chain.ts`.

## Phase 5 (API surfaces) done

API tests: 515 passing in 54 files (+27 in `tests/api-surfaces.test.ts`). One schema change (migration `0024`, table `idempotency_claims`), so the fresh-database table count in `hardening.test.ts` is now 25. Everything works with either routing engine.

| Task | What | Where |
|---|---|---|
| T5.1 | `/v1/moderations` added to the provider pass-through list (video, rerank and transcriptions already existed) | `routes/v1.ts` |
| T5.2 | `n` from 2 to 8 on non-streamed chat: the request is sent n times, choices are merged and renumbered, usage added up, header `x-ai-routes-choices: 3/3`. `n` outside 1 to 8 or not a whole number is a 400. Streams are left as they were. The response-cache key now ignores defaults written out (`n:1`, `top_p:1`, penalties 0, `stream:false`), ignores field order, and carries a version (`v2`) | `routes/v1.ts`, `lib/response-cache.ts` |
| T5.3 | Audit only, nothing to build: `response_format`, sampling fields, `stop`, `seed`, `reasoning_effort`, `max_completion_tokens`, tools and `tool_choice` already reach the provider unchanged, and the text-to-tool-call repair exists. A test now pins this | `tests/api-surfaces.test.ts` |
| T5.4 | `/v1/docs` (a page with no script and no outside file, strict CSP) and `/v1/openapi.json`, both made from the live route list and needing no key. A test fails if a route of the v1 router is missing from the file | `routes/docs.ts` |
| T5.5 | `Idempotency-Key` on non-streamed chat: replay returns the stored answer with `x-routed-via: idempotency` and no provider call; same key with different content is 409 `idempotency_key_conflict`; 24 h (`IDEMPOTENCY_TTL_MS`); a cut-off (`length`) answer is never stored; only a hash is stored | `lib/idempotency.ts` |
| T5.6 | New MCP tools: `chat`, `list_models`, `provider_health`, `routing_info`, `cache_info` (all keys) and `set_strategy` (admin only). The four existing tools are unchanged | `routes/mcp.ts` |

Differences from the reference, on purpose:
- The idempotency hash includes **which gateway key asked**, so two keys using the same word never see each other's answers.
- The fingerprint also covers `stop`, `response_format`, `seed`, `n`, `reasoning_effort`, `parallel_tool_calls` and `max_completion_tokens`.
- `/v1/docs` lists only what the v1 router serves (not `/v1beta`, `/ollama`, `/mcp`).

Not done: the request body schemas in the OpenAPI file are field lists, not full JSON schemas; two requests racing with the same key both run (as in the reference); `n > 1` fan-out for the Anthropic and Responses surfaces.

## Phase 6 (dashboard), part 1 done

UI checks: `tsc -b` clean, lint OK (8 routes kept), build OK. I could not look at the pages signed in (no admin password), so these are checked by build and types only.

| Task | Status | Where |
|---|---|---|
| T6.1 Models subtabs | Done. `/models` redirects to `/models/chat`; tabs Chat, Image, Video, Audio, Embeddings are routes. Decision, Search and Fusion tabs exist but say they are not switched on (their features are P7) | `router.tsx`, `pages/models.tsx` |
| T6.3 Ranked table | Done in part: extracted to `components/model-table.tsx`; sortable columns (rank, model, reliability, speed, intelligence, context, score), context column, catalog notes badge. Not done: RPM/RPD/TPM range bars, headroom column, drag to reorder (no reorder API for Manual yet) | `components/model-table.tsx` |
| T6.4 Chains | Done: create, rename, reorder (arrows), add/remove models, delete, "use for auto", copy `auto:<name>` | `components/chains-card.tsx` |
| T6.6 Routing settings | Done as a Settings card, not a popover: engine, key selection, headroom start and floor, explore, free only, time budget, failures in a row, peak hours with time zone | `components/routing-card.tsx` |
| T6.10 Settings | Routing engine card added. Not done: Compression, system-date injection | `pages/settings.tsx` |
| T6.11 Command palette | Done: Ctrl+K jumps to pages, models, provider keys | `components/command-palette.tsx` |

Not started: T6.2 (per-provider colours, collapse to 3 rows, Custom strategy; needs a Custom strategy in the API), T6.5 model detail page (needs a per-model quota/history endpoint), T6.7 Keys tabs, T6.8 Analytics, T6.9 server logs, T6.12 Playground. New UI text is English only; translations are P8.

## Phase 6 (dashboard), part 2 done

API: 520 tests passing in 55 files (+5 in `tests/redesign-p6.test.ts`; the older `phase6.test.ts` is untouched). UI: tsc, lint (9 routes) and build pass. Still not looked at signed in.

| Task | Status | Where |
|---|---|---|
| T6.5 Model detail | Done: `GET /api/models/detail?providerId&model` and page `/models/detail?providerId=..&model=..` (linked from each table row): rank, notes, 7-day requests / success rate / latency / tokens, per key use against each of the four limit windows, resting with reason, limit source link, on/off | `routes/admin-detail.ts`, `pages/model-detail.tsx` |
| T6.9 Server logs | Done: `server_logs` is now written (model rested, unexpected HTTP error; keys and long secrets are scrubbed; 30-day prune) and read by `GET /api/server-logs`; shown as Analytics > Server events | `lib/server-log.ts`, `components/server-logs.tsx` |
| T6.8 Analytics | In part: 90-day range and a By provider table (requests, errors, tokens). Not done: TTFT and tokens/s columns, recent-calls filters for canceled | `pages/usage.tsx` |
| T6.7 Keys | In part: banner for keys that are resting, and a list of free providers not yet added with "Get a key" links. Not done: import/export, quota signals, client profiles, proxy settings, custom provider budget field | `pages/keys.tsx` |

Detail page limits come from the catalog only (the user's own per-key overrides are not shown), and use is counted from this gateway.
Not started: T6.2, T6.12, T6.10 Compression/system date.

## Phase 6 (dashboard), part 3 done

API 523 tests (55 files), UI tsc, lint and build pass. Not looked at signed in.

- **Custom strategy (T6.2):** `custom` is a ranking strategy (API: `RANK_STRATEGIES`, weights from `routing-settings.customWeights`, shares of their total). Models page has a Custom tab with three number fields (Save weights re-ranks).
- **Budget card (T6.2):** one colour per provider in the bar and the list; the list shows 3 rows of 3 with "Show all".
- **Playground (T6.12):** with the Adaptive engine on, the model picker also offers `auto:smart|fast|cheap|reliable|balanced` and `auto:<your chain>` (`GET /api/models`). Reasoning display already existed.
- **Keys (T6.7):** Import .env: paste, preview which lines are provider keys (masked), pick, add. Only providers that need just a key are matched. Text is never stored.

Left in Phase 6: Settings compression and system-date injection (new features, need engine work), Keys export / quota signals / client profiles / proxy settings / custom provider budget field, Analytics first-token time and tokens per second, RPM/RPD/TPM bars and drag reorder in the table, per-key limit overrides on the detail page.

## Phase 7 (extras) done

API 579 tests in 59 files (new: `compression.test.ts` 20, `fusion.test.ts` 9, `decision.test.ts` 13, `agent-setup.test.ts` 12, plus search in `redesign-p6.test.ts`). UI tsc, lint and build pass.

| Task | What | Where |
|---|---|---|
| T7.1 Compression | Modes off / lossless / standard / aggressive (default off, `GATEWAY_COMPRESSION` bootstraps it; the saved setting wins). Engines: whitespace, JSON on one line (lossless); tool-output filter (ANSI, progress redraws, repeated lines) in standard; trim of long older output keeping error lines in aggressive. Fail-open: an engine's result is dropped if it grew the request, threw, lost a number (lossless) or an error line (lossy), or touched the last user turn. Only tool-result text is ever rewritten. Header `X-Gateway-Compress: off\|on\|lossless\|standard\|aggressive` can lower, never raise; answers carry `x-gateway-compress: <mode>; saved~=N`. Optional token target and auto-trigger. Compression config is part of the response-cache key. `GET/PUT /api/settings/compression`, `POST /api/compression/preview` (dry run, not counted), `GET /api/compression/stats`, MCP `compression_stats`. Settings card in Settings > General. The three older saver switches (repeats, tool output, tool descriptions) are unchanged and still run first | `gateway/compression/`, `routes/admin-compression.ts` |
| T7.2 Fusion | `fusion` is now a model name (= `fusion/auto`; `merge/<route>` and `fusion/<route>` unchanged). Panel size 2 to 5, optional named judge, judge time limit (default 60 s), per-request `fusion: {panel, judge}`. A judge that errors or is too slow gives the first draft instead (also for streams). `GET/PUT /api/fusion`; tab on Models | `gateway/merge.ts`, `gateway/fusion-settings.ts` |
| T7.3 Decision | Opt-in, needs the Adaptive engine and a chosen model. One small question per new user message ("smartest / fastest / balanced / reliable" plus confidence), cached 30 min, balanced when confidence < 0.5, slower than 1.5 s (setting), failed, or off. Never asked for a request that names a Provider/model. Header `x-routing-strategy`. `GET/PUT /api/decision`; tab on Models. Any chat model can be the decision model: no special decision-model providers are assumed | `gateway/engine/decision.ts` |
| T7.4 Search | `GET /api/models/search` lists models whose names suggest web search (a guess, and the page says so); tab on Models | `routes/admin-detail.ts` |
| T7.5 Agent CLI | `gateway-ai setup <agent> --key ar-... [--model] [--url] [--dry-run]`, `--list`. Writes Claude Code (settings.json env), OpenCode (JSON provider), Codex (TOML, key from `GATEWAY_API_KEY`, never written), Aider (YAML block). Gemini CLI, Cursor, Cline, Roo, Continue, Zed print the values to paste. Copies the old file first; refuses a JSON file with comments or a setting it would clash with; running twice changes nothing | `bin/setup.mjs`, `bin/tools.json` |

Not done: compression savings are not a separate line on the Savings card (they are inside the total); no stale-file-read supersession, lexical relevance filter or user filter files; the Agents page does not yet read `bin/tools.json`; decision calls are not logged on their own; Fusion has no panel picker in the UI.

## Translations removed (Phase 8, T8.1 replaced)

On the owner's instruction the interface is English only. `ui/src/i18n/strings.ts` is empty (the earlier translations are in git history), the language picker renders nothing, `language` is fixed to `"en"`, and the `i18n:missing` script is gone. `t()`/`tx()` stay, so the English text in the code is what shows. T8.1 (translate new strings) is therefore dropped.

## Phase 8 (finish) done

API 581 tests in 60 files; UI tsc, lint (9 routes kept) and build pass. Version set to 1.1.0 (`node scripts/version.mjs` reports it consistent).

| Task | Result |
|---|---|
| T8.1 Translations | Dropped on the owner's instruction: the interface is English only (see "Translations removed" above). The keep-list line "8 languages" is superseded by that instruction |
| T8.2 Docs | README (new features, "Honest limits"), `docs/GUIDE.md` (engines, quota, catalog, chains, compression, fusion/decision, idempotency, setup command), CHANGELOG 1.1.0, version 1.1.0. README screenshots were not retaken |
| T8.3 Clean install | Fresh data folder, fake upstream on a throwaway port: health, add provider and key, `auto`, `Provider/model`, `/v1/docs`, `/v1/openapi.json` all 200 under both engines; `auto:smart` 200 under Adaptive and 400 under Classic (by design). Found and fixed: `auto:<sort>` returned 503 on a fresh Adaptive install because it only read the fallback chain or a profile; it now falls back to the ranked `auto` list (`tests/auto-sort-fallback.test.ts`) |
| T8.4 Keep list | `keep-list.test.ts` passes, and the full suite passes |

## Owner items (after Phase 8)

- **Analytics**: each request row shows time to first words and tokens per second (`ttftMs` was already stored).
- **Catalog signing key**: generated; the private half is in `~/.gateway-catalog/keys.env` outside the repository (back it up; never commit it). The public half is `BUILT_IN_CATALOG_KEY` in `api/src/providers/catalog-file.ts`.
- **catalog/catalog.json**: only the six Groq models whose free-plan limits were read on 2026-12-18 from https://console.groq.com/docs/rate-limits. Gemini's free limits are set per project inside AI Studio with no public figure, so none are listed. The file is signed (`catalog.json.sig`); `tests/catalog-file-shipped.test.ts` checks the schema and the signature against the built-in key. After any edit, re-sign: `set -a; . ~/.gateway-catalog/keys.env; set +a; node scripts/catalog-keys.mjs sign catalog/catalog.json`, and bump `version`.
- **Default engine**: a server with no saved choice now starts on Adaptive (`bandit`). `ROUTING_ENGINE=classic` restores the old default for such a server, and a choice saved in Settings always wins. Tests run with `ROUTING_ENGINE=classic` (in `api/vitest.config.ts`) so the older suites keep testing the engine they were written for; `routing-engine.test.ts` checks the real default. Installs that never touched the setting move to Adaptive on update.

## Open items, second pass

Done: Keys export (JSON, CSV, blank .env template; keys are never sent to the browser) and "Quota signals" from provider rate-limit headers; per-key request limits on the model detail page (`PATCH /api/accounts/:id`); Settings "Tell the model today's date" (`injectDate`, applied in `compressRequest`, skipped by `X-Gateway-Compress: off`); Fusion panel picker (`panelModels`, 2 to 5 names, falls back to one model per provider); opt-in `X-Fallback-Detail: 1` header; Analytics rows show first words and tokens per second.

Not done, and why:
- **Keys: client profiles, proxy settings, custom-provider monthly token budget field.** The plan names them without saying what they store or how the gateway would use them; each needs a design decision first (proxy: per provider or global, which protocols; budget: where it is enforced).
- **Models table: RPM/RPD/TPM range bars, headroom column, drag to reorder.** Needs a per-model limits feed for the whole table and a reorder endpoint for Manual order.
- **Phase 4: hedging (aborting a slow attempt when the time budget ends), feeding degraded mode, unified-group create/edit UI, starting the background probe.** These change which model answers real requests, so they want a parity run against real traffic before shipping.
- **Agents page reading `bin/tools.json`.** The UI build does not always have `bin/` (Docker builds the UI on its own), so sharing the file needs a build step first.
- **Decision calls not logged on their own; compression not a separate Savings line; no stale-file-read or relevance filters.** Small, but each needs a schema or engine change.

## Engine items done

- **Degraded mode is fed.** `gateway/engine/background.ts` reads provider health every 15 s (a provider is healthy while one of its enabled keys is not resting as a whole) and calls `updateDegradation`. `GET /api/routing-engine` now includes `health`. Started from `index.ts` (`startEngineJobs`).
- **Background probe started.** The existing early-recovery pass (`quota/probe.ts`) now runs every minute; a key "answers" if its provider lists models (no quota spent). Only our own guessed rests are probed.
- **Time budget enforced on a running attempt.** From the third attempt on, the first-reply wait is capped at the budget still left (never under 3 s), so a silent model no longer holds the request past the budget. This is a cut-off, not a second parallel request: true hedging (racing two models at once) was not built, because it would double quota use on free tiers.
- **Unified groups.** `routes/admin-groups.ts` (`GET/POST /api/groups`, `PUT/DELETE /api/groups/:id`) and a Groups card on the Models page. Names cannot be `auto`, `fusion`, `merge`, `auto:*` or an existing route. Groups resolve under the Adaptive engine only (as before).
- Models table: per-window limit bars (RPM, RPD, TPM, TPD, only where a limit is published) and a Room column, from `GET /api/ranking/pressure` (`windowShares` in `quota/ledger.ts`). Drag reorder (Manual strategy): `PUT /api/ranking/order` stores the order in app setting `manual-order` and rewrites the auto route; handles on the table rows (mouse drag or arrow keys).
- Tests: `engine-background.test.ts`, `groups-api.test.ts`, `engine-hedging.test.ts`.

## Providers from freellmapi (2026-12-18)

- Checked freellmapi's adapters against ours: ours already had ~150 hosts. 27 OpenAI-compatible hosts were missing and all answered a model-list request (200, or 401 asking for a key). Added as presets (20 flagged free per freellmapi's own notes, added to the Add key list).
- Not added: Sail (uses a background-job Responses API, not chat completions), Logfare (shut down), Silvr and Apinex (Cloudflare 403), Waterfall (pay per request), BlockRun, Speka, Kenari, LLM.kiwi, Onomeo (unreachable or 404), Aclide, BeatAPI, Experiential (custom adapters, not verified), search, speech and image-only services.
- None of the new hosts answers chat without a key, so the key-less list is unchanged (Pollinations, Kilo, OVHcloud, AI Horde, APILLMFree, LLM7).
- Free models arrive by themselves once a key is added: the model sync marks a model free from the provider's price or a `:free` id, and "free only" keys keep only those.
- Key-less seeding is now per provider (`keyless-providers-seeded`).
