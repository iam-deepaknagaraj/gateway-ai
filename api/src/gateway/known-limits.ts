/**
 * Free-tier limits that providers publish for a whole account (read on 2026-12-16). Providers that publish limits per
 * model, or only on your own account page, are not listed: their limits are learned from answers instead.
 */
export const KNOWN_LIMITS: { match: RegExp; rpm: number; rpd?: number; source: string }[] = [
  { match: /openrouter\.ai/i, rpm: 20, rpd: 50, source: "https://openrouter.ai/docs/api-reference/limits" },
  { match: /api\.cohere\.(ai|com)/i, rpm: 20, source: "https://docs.cohere.com/docs/rate-limits" },
];

export const knownLimits = (baseUrl: string) => KNOWN_LIMITS.find((k) => k.match.test(baseUrl));
