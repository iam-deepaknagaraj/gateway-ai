import { PRESETS } from "./presets.js";
import { getAdapter } from "./registry.js";
import type { AuthMethod } from "./types.js";

/** One way of signing in to a provider, as the account form offers it. */
export interface AuthOption {
  id: string; // unique within a provider
  method: AuthMethod; // how the credential is sent upstream (stored on the account)
  label: string;
  hint?: string;
  secretLabel?: string; // what the pasted value is called ("API key", "Access token"...)
  optional?: boolean; // the secret may be left empty
  oauth?: "openrouter"; // sign in through the provider's own page instead of pasting
  keyUrl?: string;
}

const KEY: AuthOption = { id: "key", method: "bearer", label: "API key", secretLabel: "API key" };

/** Providers that work anonymously: no sign-in, with an optional key to lift the limits. */
const keylessOptions = (local: boolean): AuthOption[] => [
  { id: "none", method: "none", label: "No sign-in", hint: local ? "Runs on your own machine, so no account is needed." : "Works without an account, with the provider's lowest limits and fewest models." },
  { id: "key", method: "bearer", label: "API key", secretLabel: "API key", optional: true, hint: local ? "Only if the server was started with a key, or sits behind a proxy that asks for one." : "Optional. A key unlocks more models or higher limits." },
];

/** Any endpoint that is not in the catalog: every way of sending a credential is offered. */
export const CUSTOM_AUTH: AuthOption[] = [
  { id: "key", method: "bearer", label: "API key (Bearer)", secretLabel: "API key", hint: "Sent as Authorization: Bearer <key>. What most providers use." },
  { id: "api-key", method: "api-key", label: "Key in an api-key header", secretLabel: "API key", hint: "Sent as api-key: <key>. Azure OpenAI uses this." },
  { id: "x-api-key", method: "x-api-key", label: "Key in an x-api-key header", secretLabel: "API key", hint: "Sent as x-api-key: <key>. Anthropic-style APIs use this." },
  { id: "none", method: "none", label: "No authentication", hint: "For a server that needs no key (for example one you run yourself)." },
];

// Providers whose sign-in differs from a plain "API key".
const OVERRIDES: Record<string, AuthOption[]> = {
  anthropic: [
    { id: "key", method: "x-api-key", label: "API key", secretLabel: "API key" },
    { id: "token", method: "bearer", label: "Auth token", secretLabel: "Auth token", hint: "For Anthropic-compatible proxies and gateways that expect Authorization: Bearer. A Claude.ai subscription login cannot be used here." },
  ],
  openrouter: [
    KEY,
    { id: "oauth", method: "bearer", label: "Sign in with OpenRouter", oauth: "openrouter", hint: "Approve Gateway in your OpenRouter account. It receives a normal API key, so there is nothing to copy and paste." },
  ],
  "cloudflare-aig": [{ id: "key", method: "bearer", label: "API token", secretLabel: "API token" }],
  "cloudflare-workers": [{ id: "key", method: "bearer", label: "API token", secretLabel: "API token" }],
  github: [{ id: "key", method: "bearer", label: "Personal access token", secretLabel: "Access token", hint: "A GitHub token with the models permission." }],
  huggingface: [{ id: "key", method: "bearer", label: "Access token", secretLabel: "Access token", hint: "A Hugging Face token with Inference Providers permission." }],
};

export const authOptionsForPreset = (p: { id: string; requiresKey: boolean; category?: string }): AuthOption[] =>
  OVERRIDES[p.id] ?? (p.requiresKey ? [KEY] : keylessOptions(p.category === "local"));

/** The sign-in options for a saved provider: its preset's, or the full custom list. */
export function authOptionsFor(prov: { type: string; baseUrl: string; name: string }): AuthOption[] {
  const preset = PRESETS.find((p) => p.baseUrl === prov.baseUrl) ?? PRESETS.find((p) => p.name === prov.name);
  if (preset) return authOptionsForPreset(preset);
  if (prov.type === "anthropic") return OVERRIDES.anthropic;
  return getAdapter(prov.type).requiresKey ? CUSTOM_AUTH : [...CUSTOM_AUTH.slice(3), ...CUSTOM_AUTH.slice(0, 3)];
}
