import { parseProviderLimit } from "./learn.js";
import type { CooldownReason } from "./cooldowns.js";

/**
 * What a failed attempt means, in one place. For every kind of failure: what to skip for the rest of this request, how to
 * rest it, whether the model's record takes a hit, and whether a limit can be learned from the message.
 *
 * `penalty` is applied only when no other usable key of the model is left (a bad key is not a bad model).
 */
export type SkipScope =
  | "key" // this key, for this model only
  | "key-all-models" // this key on every model of the provider
  | "model" // this model, on every key
  | "provider" // the whole provider for this request
  | "none";
export type Failure = { status: number | "timeout" | "transport" | "empty" | "response_format"; body?: string };
export type Classification = {
  kind: string; // a stable name, for logs and tests
  skip: SkipScope;
  cooldown: CooldownReason | null; // null = no rest
  penalty: 0 | 1 | 3; // how hard the model's reliability record is hit
  learn: boolean; // a limit may be read from the message
  retryable: boolean; // try another route
};

const t = (b?: string) => (b ?? "").toLowerCase();
const KEY_INVALID = /invalid[^.]{0,30}api[ -]?key|api[ -]?key[^.]{0,30}(invalid|incorrect|not valid|revoked|expired)|incorrect api key|invalid authentication|unauthorized/;
const NO_CREDIT = /insufficient (balance|funds|credit|quota)|out of credit|no credit|payment required|add (a )?(payment|credit)|billing|wallet|exceeded your current quota|balance is (too low|insufficient)/;
const SUSPENDED = /suspend|deactivated|disabled (account|organization)|account (is )?(blocked|banned|disabled)|banned/;
const DAILY = /per day|\bdaily\b|\brpd\b|\btpd\b|requests per day|tokens per day|free-models-per-day|quota (has been )?(exceeded|exhausted)[^.]{0,40}(day|24)/;
const CONTEXT = /context[ _]length|maximum context|context window|too many (input )?tokens|prompt is too long|reduce the length|input is too long/;

export function classifyFailure(f: Failure): Classification {
  const body = t(f.body);
  const make = (kind: string, skip: SkipScope, cooldown: CooldownReason | null, penalty: 0 | 1 | 3, learn = false, retryable = true): Classification => ({ kind, skip, cooldown, penalty, learn, retryable });

  if (f.status === "empty") return make("empty-completion", "key", null, 0); // exempt until the caller sees three in a row
  if (f.status === "response_format") return make("response-format-ignored", "model", null, 0);
  if (f.status === "timeout" || f.status === "transport") return make("timeout", "provider", "server", 1);

  const s = f.status;
  if (s === 401 || (s === 403 && KEY_INVALID.test(body))) return make("key-invalid", "key-all-models", "auth", 0);
  if (s === 402 || ((s === 429 || s === 403) && NO_CREDIT.test(body))) return make("payment-required", "key-all-models", "credit", 0);
  if (s === 403) return SUSPENDED.test(body) ? make("account-suspended", "key-all-models", "suspended", 0) : make("model-forbidden", "model", "tier", 1);
  if (s === 413 || (s === 400 && CONTEXT.test(body)) || (s === 422 && CONTEXT.test(body))) {
    // a provider that says "Limit N" for tokens per minute is describing a rate window, not the model's context
    if (parseProviderLimit(body)) return make("rate-limited", "key", "transient", 3, true);
    return make("context-too-large", "model", null, 0, true);
  }
  if (s === 429) return DAILY.test(body) ? make("daily-exhausted", "key", "daily", 3, true) : make("rate-limited", "key", "transient", 3, true);
  if (s === 408 || (typeof s === "number" && s >= 500)) return make("server-error", "provider", "server", 1);
  if (s === 404) return make("model-not-found", "model", "tier", 1);
  return make("client-error", "none", null, 0, false, false); // other 4xx: the request itself is wrong, another route will not help
}
