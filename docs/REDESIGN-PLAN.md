# Redesign plan v2: rebuild Gateway on freellmapi's approach. Everything free, nothing retired.

Reference: https://github.com/tashfeenahmed/freellmapi (MIT). Clone it read-only **outside this repo** (`git clone --depth 1 https://github.com/tashfeenahmed/freellmapi %TEMP%\freellmapi-ref`) and read the file named in each task. We adopt its **design** (routing, quota engine, catalog, dashboard structure) and write our own code for it. Do not copy its code, branding, images or catalog data. Credit it in README "Acknowledgments".
Written for Haiku (medium effort): one task per run, each names its files, its source in the reference, and how to check it.

## 0. Ground rules

**R1. Their approach wins.** Wherever freellmapi and Gateway do the same job differently, freellmapi's design becomes the default path.
**R2. Nothing is retired.** Every Gateway feature in section 2 stays and keeps working. Where freellmapi's design replaces Gateway's internals, the old behaviour stays selectable (a setting, a strategy, or a compatibility route) and keeps a regression test. Before any task, run the full test suite; after it, the count of passing tests must not go down.
**R3. Everything is free.** No premium page, licence key, feature gate or paid catalog tier. What freellmapi sells ($19/yr "live catalog") is free here. Free-tier first: the default is "free models only".
**R4. Never invent numbers.** A limit, quota or price enters the catalog only with an official `source` URL and a `checked` date. Unknown = "no published quota".
**R5. Hygiene.** Branch `redesign/phase-0-shell`. One commit per task (`Area: what changed`). No push, no PR. Follow `CONTRIBUTING.md` (shadcn form elements, English + `ui/src/i18n/strings.ts` translations, schema changes via `npm run db:generate`, never log or return a provider key). Touch only the files the task lists; if more are needed, stop and write it in `docs/REDESIGN-NOTES.md`.
**R6. Database differs.** freellmapi uses SQLite (`better-sqlite3`); Gateway uses PGlite (Postgres) with Drizzle. Port SQL to Postgres. SQLite triggers become application-level upserts. Datetimes are `timestamp`, not epoch ms, unless a task says otherwise.
**R7. Safety net first (P0).** Do not start P3/P4 (engine) before P0 is green.

Checks after every task:

```powershell
cd api; npm run typecheck; npm test
cd ../ui; npx tsc -b; npm run lint; npm run i18n:missing; npm run build
```

## 1. Concept map: freellmapi -> Gateway

| freellmapi design | Reference file | Gateway today | Action |
|---|---|---|---|
| Catalog of models with rank, size tier, speed rank, rpm/rpd/tpm/tpd, monthly token budget label, context, vision/tools, modality | `docs/en/architecture/05-catalog-sync.md` | Names scored from the model id; `free-limits.json` limits | **Adopt**: catalog fields on every model; name scoring stays as fallback for unknown models |
| Signed catalog sync, twice a day | same | Manual "Update catalog" for `free-limits.json` | **Adopt**, free for all; keep the button |
| Four-window quota ledger per (platform, model, key), leases, provider-wide pools | `02-quota-and-cooldown-engine.md` | `gateway/limits.ts` (partial) | **Adopt**, extend |
| Cooldown ladder with provenance, Retry-After, limit learning, cooldown probe | same | `model-limits.ts` backoff | **Adopt**; old backoff stays as the `classic` engine |
| Scoring: Thompson-sampling reliability, blended speed, tier-first intelligence, headroom and penalty guardrails | `01-routing-and-bandit-scoring.md` | `ranking.ts` + `strategies.ts` | **Adopt** as `bandit` engine; `classic` engine stays selectable |
| 7 strategies: balanced, smartest, fastest, reliable, custom, priority, decision | same | 5 (Manual = priority) | **Add** custom and decision; keep names |
| Key selection: auto / least-remaining / round-robin, per-key bandit | same | basic rotation | **Adopt** |
| Chains: global chain, named profiles, `auto:smart/fast/cheap/reliable/balanced`, `auto:<profile>` | same | `auto` only | **Add** |
| Unified model groups with strict in-group failover | same | partial | **Adopt** |
| Fallback loop: 20 attempts, 45 s budget, hedging, circuit breaker, `X-Fallback-Trail`, exhaustion diagnostics | same | `router.ts` fallback | **Adopt** |
| Peak-hours reweighting, headroom thresholds, per-model overrides | same | peak/floor settings exist (check) | **Adopt**, extend |
| Degraded mode | `04-degraded-mode-and-failover.md` | none | **Add** |
| Dashboard: Models (Chat/Image/Video/Audio/Embeddings/Decision/Search/Fusion tabs), Playground, Keys, Agents, Analytics, Logs | `client/src/App.tsx`, `pages/` | Models, Playground, Keys, Agents, Analytics, Settings | **Adopt** structure; keep Settings and Profile |
| Prompt compression (4 modes) | `docs/en/compression/` | none | **Add** |
| Agent setup CLI generators, MCP server, OpenAPI viewer | `cli/`, `routes/mcp.ts`, `routes/docs.ts` | Agents page, `/mcp` | **Adopt** |
| Premium page, signed paid feed, Wrapped video, desktop/store apps, community prior (needs their servers) | | | **Skip**, by R3 or because they depend on freellmapi.co |

## 2. Keep list (must still work after every phase)

Admin and auth: first-run admin account, sign-in, **users with admin/viewer roles**, **two-factor sign-in**, **activity (audit) log**, profile page, security card, session handling.
Keys: provider keys (encrypted AES-256-GCM), **gateway keys** with per-minute/per-day limits, daily token and USD budget, allowed models, expiry; per-account rpm/rpd/tpd/monthlyBudgetUsd; plan kind and model access (any/free/paid).
Routing: `auto`, `Provider/model` names, the 5 existing strategies, sticky conversations (30 min), handoff note, **merge/auto and fusion/auto**, large-request fallback (>8,000 tokens), tool-call repair, empty-turn handling, first-data timeouts, response shortening/**Saver**, auto-pick, agent check, model check and sync, route planner and automatic routes.
APIs: `/v1` chat, responses, completions, embeddings, images, audio, models; Anthropic Messages, Gemini `/v1beta`, Ollama `/ollama`; **MCP `/mcp`**.
Pages: Models, Playground, Keys, Agents, Analytics, **Usage, Sessions, Logs** (with **Replay**), Settings, Profile; **Savings and Speed cards**; daily and monthly token budget cards (built in this session).
Ops: backups, response cache, update check, `gateway-ai` CLI (`stop`, `reset`, `--port`, `--no-open`), `start.mjs`/`start.cmd`, Docker image and compose, `GATEWAY_HOME`.
Data: 158 provider presets, no-key providers, provider logos, `free-limits.json` with the manual "Update catalog" button.
UX: 8 languages, light/dark, animated logo scenes, phone layout and PWA install.

## 3. Phases

### P0. Safety net (do first)

- **T0.1** Ask the owner to approve a commit of the current work (monthly token budget), then commit as `Models: monthly token budget per model, list every model`.
- **T0.2** Write `api/tests/keep-list.test.ts`: a route inventory test that boots the app and asserts every path in section 2 answers (not 404): list from `api/src/routes/*.ts`. Fails if a route disappears.
- **T0.3** Write `ui/scripts/check-routes.mjs`: prints every route in `ui/src/router.tsx`; add a snapshot file `ui/scripts/routes.snapshot.txt`. Add to the checks. Routes may be added, never removed.
- **T0.4** Record the baseline in `docs/REDESIGN-NOTES.md`: test count (currently 313 API tests), bundle size, list of settings keys in `app_settings`.
- **T0.5** Engine switch skeleton: setting `routingEngine` = `classic` | `bandit` (default `classic` until P4 gate passes). `router.ts` reads it once per request. No behaviour change yet. Test: both values accepted, bad value rejected.

### P1. Data model (catalog and ledger tables)

Read `server/src/db/migrations/` (baseline and the 2026* files) for column meanings.
- **T1.1** Add to the model record (new table `model_catalog`, keyed by provider preset id + model id + endpoint scope): `intelligenceRank`, `sizeLabel` (Frontier/Large/Medium/Small), `speedRank`, `rpm`, `rpd`, `tpm`, `tpd`, `monthlyTokenBudget` (text label), `contextWindow`, `supportsVision`, `supportsTools`, `modality`, `enabled`. Drizzle schema in `api/src/db/schema.ts` + generated migration. Join it into `rankedModels()` as optional data (missing row = today's behaviour).
- **T1.2** Port `parseBudget`, `effectiveMonthlyBudget`, `normalizeBudgetInput`, `monthlyBudgetScore` from `server/src/lib/budget.ts` to `api/src/lib/budget.ts`, with tests for: `~120M`, `~50-100M`, `500K tokens/day` (x30), `free · 14.4K rpd` (0, it is requests), `40 RPM` (0), `credits-based` (0), plain `30000000`.
- **T1.3** Tables for the ledger: `rate_limit_usage` (provider, model, account, kind request|tokens, tokens, created_at), `rate_limit_cooldowns` (provider, model, account, expires_at, set_at, source heuristic|authoritative|credit|tier), `provider_quota_state`, `model_monthly_usage` (provider, model, month `YYYY-MM`, tokens; upserted when a request is logged), `server_logs` (warn/error only). Indexes as in `02-quota-and-cooldown-engine.md` section 9. Pruning: usage 1 day, throttled once a minute.
- **T1.4** Tables for chains: `fallback_config` (model, priority, enabled), `profiles`, `profile_models`, `unified_groups` + members. Routes `GET/PUT /api/fallback`, `GET/POST/PUT/DELETE /api/profiles`. Existing `routes` table and `auto` behaviour untouched.
- **T1.5** Settings keys (all in `app_settings`, all with defaults from the reference docs): `routing_strategy` (keep current key too), `routing_weights_custom`, `key_selection_strategy`, `routing_headroom_ramp_start` 0.2, `routing_headroom_floor` 0.1, `peak_hours_*`, `routing_explore_enabled` false, `fallback_time_budget_ms` 45000, `max_consecutive_upstream_fails` 0, `freeOnly` true. Typed getters/setters in `api/src/lib/app-settings.ts`.

### P2. Catalog (free for everyone)

- **T2.1** Seed `model_catalog` from what we already know: intelligence/size from the current name scoring (`intelligenceOf`, `tierOf`), limits from `free-limits.json`. Mark seeded rows `source: "derived"`; only catalog-sourced rows may later overwrite them.
- **T2.2** Catalog file format `catalog.json` in the project repo: `{version, generatedAt, models[], quirks[]}` with the fields in `05-catalog-sync.md` section 2; zod schema; loader that **merges** into `model_catalog` transactionally and never rolls back to an older version.
- **T2.3** Verification: detached Ed25519 signature `catalog.json.sig`, public key embedded in `api/src/providers/catalog-key.ts`. Reject bad signature or not newer. Test with a fixture key pair (owner generates the real pair later).
- **T2.4** Background job: fetch twice a day (setting `catalogAutoUpdate` default on; nothing about the user is sent). Keep the manual "Update catalog" button; both call the same function.
- **T2.5** Quirks: apply `quirks[]` advisories (for example "model needs paid billing") as notes on the model row and in the Keys page.
- **T2.6** Settings -> "Catalog" card: version, date, source, last check, "Check now". This replaces freellmapi's Premium page.

### P3. Quota engine (reference: `02-quota-and-cooldown-engine.md`). HIGH RISK: write the tests first from the doc.

Create `api/src/gateway/quota/` with `ledger.ts`, `leases.ts`, `cooldowns.ts`, `pools.ts`, `learn.ts`, `probe.ts`. The old `limits.ts` stays and is called by the `classic` engine.
- **T3.1** `ledger.ts`: `canMakeRequest`, `canUseTokens`, `recordRequest`, `recordTokens` over four windows. RPM/TPM = sliding 60 s; RPD/TPD = sliding 24 h, except Google = since midnight Pacific. In-memory fallback if a DB write fails.
- **T3.2** `leases.ts`: `acquireLease(provider, model, account, estTokens)` / `releaseLease` (idempotent, in `finally`). Leases count against minute and day windows. Max age = max(30 min, 2 x provider timeout + 2 min). Optional per-key concurrency cap env.
- **T3.3** `pools.ts`: provider-wide pools: daily requests since UTC midnight (OpenRouter 1000/day with credits, 50 without; ModelScope; Requesty), daily neurons (Cloudflare 10,000 per account, capped at 9,000, estimated per model), minute pool (NVIDIA 40 rpm). Each cap configurable by env `PROVIDER_DAILY_REQUEST_CAP_<PROVIDER>` etc. Only enter numbers the official pages state (R4); the OpenRouter and Cloudflare figures above were read from their docs on 2026-12-18.
- **T3.4** `cooldowns.ts`: ladder 2 min / 10 min / 1 h / 24 h per (model, account) over a rolling 24 h; transient RPM/TPM 429 with healthy counters = 90 s and no ladder step; unknown limits capped at 10 min; local/loopback endpoints capped at 5 s. Honour `Retry-After` (authoritative) over our guess (heuristic). Special cases: 402 = 24 h credit, 403 model = 24 h tier, daily exhausted = next UTC midnight (Gemini: next midnight Pacific).
- **T3.5** `learn.ts`: `parseProviderLimit(message)` and `learnLimitFromError`: read "Limit N" plus a confident axis (TPD, TPM, RPD, RPM) from an error body and **only tighten** a stored limit. Test with the Groq message `Limit 30000, Requested 33476`.
- **T3.6** `probe.ts`: every 60 s, probe keys whose heuristic cooldown has served >=50% and has >=60 s left; per-key backoff 2/4/8/15 min; max 3 per pass; clears all heuristic cooldowns for the key on success; env kill switch `COOLDOWN_PROBE_DISABLED`.
- **T3.7** `windowUsedFraction(model, limits, now)`: worst of the four windows, 5 s memoised snapshot (one grouped scan). Returns null when no limits.
- **T3.8** Failure classification table (section 9 of `01-routing...md`): one function `classifyFailure(status, body)` returning skip scope, cooldown, penalty, learn flag. Table-driven test with every row.

Gate P3: all new tests pass; the old suite is unchanged; `classic` engine still default.

### P4. Router and scoring (reference: `01-routing-and-bandit-scoring.md`). HIGH RISK: tests first.

Create `api/src/gateway/engine/scoring.ts`, `chain.ts`, `bandit-router.ts`. `router.ts` calls it when `routingEngine = bandit`.
- **T4.1** `scoring.ts` pure functions with unit tests (formulas in Appendix A): `reliabilityPosterior`, `expectedReliability`, `sampleBeta` (Marsaglia-Tsang, seedable for tests), `speedScore`, `intelligenceComposite`, `intelligenceScore`, `headroomFactor`, `rateWindowHeadroomFactor`, `rateLimitFactor`, `combineScore`, `peakAdjustedWeights`, `isPeakHours`.
- **T4.2** Stats query: decay-weighted successes/failures per (provider, model, account) over 7 days with a 2-day half-life from `usage_logs`; timeouts count as failures for reliability and feed speed (cap 120 s, zero tokens); key-scoped failures (401/402/suspended) count against the key only.
- **T4.3** `chain.ts`: `resolveRoutingChain(model)` for `auto`, `auto:smart|fast|cheap|reliable|balanced`, `auto:<profile>`; chain source order: active profile, global fallback config, sort alias. Chain rows carry the catalog fields plus endpoint scope.
- **T4.4** `orderChain(chain, strategy, sampled)` with the 7 strategies and weights table (Appendix A); `scoreChainEntry`; combined headroom = `min(monthly, window)`; `MODEL_ROUTING_OVERRIDES` multipliers 0..2 on the final score; `match_tier` as outer sort key.
- **T4.5** Key selection: `auto` (per-key Thompson `0.75 rel + 0.25 speed`, round-robin if under 2 keys or no data), `least-remaining` (skip `::account` pools; unknown headroom = 0.5), `round-robin`.
- **T4.6** Fallback loop `lib/fallback-loop.ts`: max 20 attempts, 45 s wall budget (first retry always allowed), abort in-flight on budget (hedging), circuit breaker, `X-Fallback-Trail` header (+ opt-in `X-Fallback-Detail`), `X-Routed-Via`, exhaustion diagnostics with `summarizeExhaustion`. One loop shared by chat, responses, messages, completions.
- **T4.7** Model benching: 3 retryable failures across keys in 15 min -> bench the model on all keys for 10 min (probe-eligible). Empty-completion streak limit 3.
- **T4.8** Sticky sessions: key = `x-session-id` header else hash of first user message + strategy; TTL 30 min (same as today, add the header). Capability gates: vision, tools, response_format, context size.
- **T4.9** Unified groups: a logical model (for example `glm-4.7`) resolves to several providers; failover strictly inside the group; slug-resolved members get `match_tier = 1`.
- **T4.10** Degraded mode (`04-degraded-mode-and-failover.md`): enter when healthy ratio < 0.5 over >=3 providers for 60 s, exit after 120 s above; effects as in the doc.
- **T4.11** Parity harness: replay 200 recorded requests (fixtures from `usage_logs` shape) through `classic` and `bandit`; assert `bandit` never routes to a model that is over a hard limit, never to a disabled model, and always returns a model when `classic` does.
- **T4.12** Flip the default to `bandit` only after T4.11 and the owner's approval. `classic` stays selectable under Settings -> Routing engine.

Gate P4: full suite green; both engines tested; `auto` works with a clean `GATEWAY_HOME`.

### P5. API surfaces

Check each against `docs/en/api/01-rest-api.md`; add only what is missing.
- **T5.1** `/v1/videos/generations`, `/v1/audio/transcriptions`, moderation: add if absent, routed through the same loop.
- **T5.2** `n > 1` on chat (fan out, merge `choices`; cache key ignores default-valued params, version the cache key).
- **T5.3** Tool-call rescue (plain-text tool calls to real `tool_calls`), structured outputs and `response_format`, sampling params passthrough, reasoning control, output caps. Extend the existing tool-repair; do not replace it.
- **T5.4** `/v1/docs` dependency-free OpenAPI viewer generated from the route list.
- **T5.5** Idempotency keys (`02-idempotency.md`) for POST routes.
- **T5.6** MCP tools parity: inference, list usable models, provider health/usage/cache/routing metadata, set strategy. Existing tools stay.

### P6. Dashboard (structure from `client/src/App.tsx` and `pages/`)

Top nav stays: Models, Playground, Keys, Agents, Analytics, Settings (Usage, Sessions, Logs stay reachable as today). Do pages in this order, one commit each.
- **T6.1** Models subtabs: Chat, Image, Video, Audio, Embeddings, Decision, Search, Fusion (routes `/models/chat`, `/models/image` ...; `/models` redirects to `/models/chat`). Existing tabs keep working.
- **T6.2** Chat tab layout: monthly token budget bar (done; add per-provider colours, collapse to 3 rows with "Show all"), strategy tabs (add Custom with a three-slider popover, and Decision), then the ranked table.
- **T6.3** Ranked table columns: rank, model, provider, intelligence, speed, reliability, headroom, context, vision/tools badges, RPM/RPD/TPM range bars, on/off. Sortable. Drag to reorder when strategy = Manual (priority). Extract `model-table.tsx` first.
- **T6.4** Chain manager and profiles: create, rename, reorder and delete named chains; choose the active one; show `auto:<name>` to copy.
- **T6.5** Model detail page `/models/chat/:id`: quota readings per key, cooldowns with source, 7-day success rate, latency, limit source link, catalog notes, enable/disable, edit rank and limits (user override wins over catalog).
- **T6.6** Routing popovers: headroom thresholds, peak hours (timezone via `Intl`), reliability floor, key selection strategy, per-model weight, exploration floor.
- **T6.7** Keys page tabs: Provider keys, Gateway keys (existing), plus sections: provider checklist with signup links, quota signals, client profiles, proxy settings, backups (existing card), import (.env paste with preview) and export (JSON/.env/CSV), paused-keys banner, key-check hints, custom provider (chat, embeddings, image, audio, monthly token budget field via `normalizeBudgetInput`).
- **T6.8** Analytics: window 24 h to 90 d; errors and errors by provider; recent calls with filters (all/errors/canceled, provider); per-provider and per-model breakdown (requests, errors, avg latency, TTFT, tokens/s, in/out tokens); keep Usage, Savings and Speed cards.
- **T6.9** Logs page: server logs (warn/error) next to request logs; Replay stays.
- **T6.10** Settings: add Compression (off, lossless, standard, aggressive), system-date injection, routing engine, catalog card, language, theme. Existing cards stay.
- **T6.11** Command palette (Ctrl+K) to jump to pages, models and keys; getting-started card gains "see your monthly budget".
- **T6.12** Playground parity: model picker including `auto:<profile>`, reasoning display, artifact panel is optional (skip).

### P7. Extra features

- **T7.1** Prompt compression (`docs/en/compression/01-compression-pipeline.md`): shared fail-open pipeline before cache lookup and routing; engines toggled independently (dedupe, tool-output filter, JSON compaction, stale-context trim); never alter the last user turn; preview endpoint and stats; default off.
- **T7.2** Fusion judge mode: keep `merge/auto`; add the virtual `fusion` model behaviour from the reference (panel in parallel, judge synthesises); `fusion/auto` stays an alias.
- **T7.3** Decision routing (opt-in): a decision model picks one of four presets per request; cache the answer 30 min; fall back to balanced on low confidence (< 0.5), slowness (> 1.5 s) or no usable decision model. Ship only if a free decision-capable model exists in the user's providers; otherwise the tab shows how to enable it.
- **T7.4** Search tab: web-search capable models and the readiness notice.
- **T7.5** Agent setup CLI: `gateway-ai setup <agent> [--dry-run]` for Claude Code, Codex, Gemini CLI, Cursor, Cline, Roo, OpenCode, Aider, Continue, Zed; backs up and merges config; a `tools.json` of agents shared with the Agents page.

### P8. Finish

- **T8.1** Translate every new string into the 8 existing languages (`npm run i18n:missing` must print nothing).
- **T8.2** Docs: README (features, honest limits section modelled on the reference, screenshots), `docs/GUIDE.md` (7 strategies, engine switch, quota engine, catalog), CHANGELOG, then `node scripts/version.mjs <next>`.
- **T8.3** Clean-install test: fresh `GATEWAY_HOME`, `node start.mjs`, create admin, add a no-key provider, call `/v1/chat/completions` with `auto` and `auto:smart`; both engines.
- **T8.4** Keep-list review: tick every line of section 2 by hand and by `keep-list.test.ts`.

## 4. How to run it with Haiku

Per task: "Execute task T<id> from docs/REDESIGN-PLAN.md. Read sections 0 and 1 first, and the reference file the task names. Touch only the listed files. Write tests first for P3 and P4 tasks. Run the checks. Commit. Report what changed and any failing check." Start a fresh context at every phase. HIGH RISK tasks (all of P3, T4.1 to T4.11): if a test cannot be made to pass in two tries, stop and report; do not loosen the test. I recommend a stronger model, or at least a review pass, for T3.1 to T3.4 and T4.1 to T4.6 because a mistake there changes which model every request uses.

## Appendix A. Formulas to implement (from the reference docs)

```
base      = w_rel*reliability + w_speed*speed + w_intel*intelligence        (weights sum to 1)
effective = base * headroomFactor * rateLimitFactor                          (each in [floor, 1])
reliability (routing) = sampleBeta(alpha, beta); (display) = alpha/(alpha+beta)
alpha = successes + 1 ; beta = failures + 1        (decay weight = 0.5^(age_days/2), window 7 days)
throughput = 1 - exp(-tokPerSec/60); ttfb = linear 300ms->1.0 .. 5000ms->0.0
speed = 0.6*throughput + 0.4*ttfb ; no samples -> 0.6
tierValue: Frontier 4, Large 3, Medium 2, Small 1, unknown 0
intelligenceComposite = tierValue*1000 - sqrt(rank)*31 ; then min-max normalise over the chain
remaining = 1 - used/budget ; factor = 1 if remaining >= rampStart(0.2) else floor(0.1) + (1-floor)*(remaining/rampStart)
budget = monthlyTokenBudget * usableKeyCount(provider) ; unknown budget -> factor 1
windowFactor = same ramp on (1 - worst window used fraction) ; headroom = min(monthly, window)
rateLimitFactor = 1 - (penalty/10)*0.6 ; penalty in [0,10], -1 every 2 min
peak hours (opt-in, balanced and smartest only): move 60% of speed weight onto reliability
```

| Strategy | Reliability | Speed | Intelligence |
|---|---|---|---|
| balanced | 0.50 | 0.25 | 0.25 |
| smartest | 0.35 | 0.10 | 0.55 |
| fastest | 0.35 | 0.55 | 0.10 |
| reliable | 0.70 | 0.15 | 0.15 |
| custom | user weights, normalised | | |
| priority (Manual) | order set by the user, plus 429 penalty | | |
| decision | one of the four presets, chosen per request | | |

## Appendix B. Risks

- Router changes alter which model answers every request: hence the `classic` engine, the engine switch, the parity harness and the owner's approval at T4.12.
- Free-tier numbers change without notice: sourced entries, dates, and the self-updating catalog (P2).
- Port effort is large (the reference is far bigger than Gateway's gateway folder). The order P0 -> P8 keeps the app working after every phase; stop at any gate and ship.
- Provider terms: personal single-user use; keep the "do not expose to the internet" note in the docs.
