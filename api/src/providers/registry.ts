import { anthropic } from "./anthropic.js";
import { cloudflareAig, cloudflareWorkers, openaiCompat } from "./openai-compat.js";
import type { Adapter } from "./types.js";

const generic = openaiCompat();
const adapters: Record<string, Adapter> = {
  "openai-compat": generic,
  ollama: openaiCompat("ollama", false), // local, no key needed
  keyless: openaiCompat("keyless", false), // anonymous public endpoints: no Authorization header at all (Kilo and OVHcloud reject a dummy token)
  "keyless-token": openaiCompat("keyless-token", false, "unused"), // LLM7 wants the documented dummy token
  "cloudflare-aig": cloudflareAig(),
  "cloudflare-workers": cloudflareWorkers(),
  anthropic,
};

export const getAdapter = (type: string): Adapter => adapters[type] ?? generic;
export const ADAPTER_TYPES = Object.keys(adapters);
