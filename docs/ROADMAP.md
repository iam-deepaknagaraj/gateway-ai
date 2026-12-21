# Roadmap: better answers, fewer tokens, new features

Written 21 Dec 2026, from the code as it is on `redesign/phase-0-shell`. Effort is relative: S (one area), M (API and UI), L (new subsystem).

## What already exists

- **Routing:** balanced, smartest, fastest, reliable, custom and manual orders; scoring from recent results, speed, model tier and quota left; context-window filtering; sticky conversations; a handoff note when the model changes; optional decision routing (a small model picks the preset); merged answers; tool-call repair; empty-reply handling.
- **Token saving:** optional compression of tool results (whitespace, JSON, filtering, trimming), shorter tool lists, dropping repeats, and a 10-minute in-memory cache for `temperature: 0` and embeddings.
- **Gaps found:** `cache_control` is not passed on to providers that support prompt caching, and cached tokens are not reported; long chat history is only trimmed, never summarised; nothing learns whether an answer was any good.

## Phase 1: Measure first (built)

| Item | What it gives | Effort |
|---|---|---|
| Thumbs up/down in the Playground and a `POST /v1/feedback` for apps | A quality signal, not only "did it reply" | M |
| Token breakdown per request: system, tools, history, tool results, reply | Shows where tokens really go | M |
| "Why this model" view for each request | Makes routing explainable and debuggable | S |
| A small saved set of your own prompts, run against chosen models | Compare quality, speed and tokens before and after a change | M |

Done when: any later change can be shown to help or hurt on your own requests.

## Phase 2: Save tokens (built)

| Item | What it gives | Effort |
|---|---|---|
| Pass `cache_control` through to Anthropic, keep the start of the prompt unchanged, report cached tokens | Cheaper, faster long sessions where the provider supports it | M |
| Keep cache-capable models sticky for longer | Protects that prompt cache | S |
| Summarise old turns with a free small model once a chat passes a size you set | Long chats fit and cost less | L |
| Send only the tools likely to be needed (opt-in) | Smaller requests for agents with many MCP tools | M |
| Sensible `max_tokens` defaults per task (titles, commit messages) | Less wasted output | S |
| Persistent response cache with a size and age you set | Repeats survive restarts | M |

Rules: opt-in, fail open, never change the last user message, never drop an error line or a number. Check each against the Phase 1 prompts.

## Phase 3: Better answers from routing (built)

| Item | What it gives | Effort |
|---|---|---|
| Recognise the task locally (code, reasoning, short chat, images, tools) with no extra model call | Right kind of model, no added delay or quota | M |
| Keep reliability and speed scores per task type | A model good at chat but poor at tools stops getting agent work | M |
| Feed the thumbs signal and quick retries into scoring | Routing learns from quality | M |
| Check the reply (cut off, invalid JSON, broken tool call, refusal) and retry one tier up | Fewer bad answers reach your app | M |
| Use p95 as well as p50 in the fastest strategy | Avoids models that are sometimes very slow | S |
| Optional second request if the first is slow, keep the faster reply | Lower worst-case wait; spends more quota, so off by default | M |

## Phase 4: New features (built)

| Item | What it gives | Effort |
|---|---|---|
| Side-by-side model comparison in the Playground | Choose models by seeing them | M |
| Alerts: quota nearly used, key failing, budget reached (in app, webhook) | No surprises | M |
| Secret and personal-data masking before a request leaves your machine (opt-in) | Safer use of free providers | M |
| Projects: own key, chain, budget and report per project | Cleaner use across apps | M |
| Prompt library and reusable system prompts | Less retyping | S |
| One-command setup for more apps | Easier onboarding | S |

## Phase 5: Reach (tray and deploy guide built; the catalog publishes on the next push to main)

Publish the signed model catalog for automatic limit updates, desktop tray app, cloud deploy guide. A2A and more languages only if someone asks.

## Order

1, then 2 and 3 (they can run side by side), then 4 and 5. Commit the current redesign before starting.
