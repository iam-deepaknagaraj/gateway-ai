/** Helpers for ranking models: what a model name says about it, and how to spread a list across providers. */

// Names that are not chat models, so they never join the ranking.
export const NON_CHAT = /embed|whisper|tts|rerank|image|flux|stable|diffusion|audio|moderat|guard|transcri|speech|dall|sdxl|midjourney|ocr|translat|reward|safety|parse|detector|orpheus|playai|kokoro|parler|bark\b|voice|:batch$/i;

// Models built for one language or purpose answer an ordinary "hello" in that language, so auto never picks them.
export const NICHE = /allam|\bjais\b|sea-?lion|arabic|saba\b|bloomz|llm-jp|kanana|hyperclova|sarvam|indic/i;

const sizeB = (m: string) => {
  const hit = m.toLowerCase().match(/(\d+(?:\.\d+)?)\s*b(?![a-z])/);
  return hit ? Number(hit[1]) : null;
};
const has = (m: string, re: RegExp) => re.test(m.toLowerCase());

/** A small model by its name. Whole words only: "gemini" is not "mini". */
export const isSmall = (model: string) => has(model, /(^|[-_/:. ])(mini|nano|small|lite|tiny|micro|xs|instant)(?![a-z])|(^|[-_/: ])[1-8](\.\d+)?b(?![a-z])|e[24]b/);

/** Rough general strength: bigger / flagship / newer scores higher. */
export function strength(model: string): number {
  const m = model.toLowerCase();
  let s = 50;
  const b = sizeB(m);
  if (b) s += Math.min(40, Math.log2(b + 1) * 5);
  if (has(m, /opus|ultra|pro\b|max|large|plus|sonnet|405b|maverick|flagship|gpt-?5|gpt-?4\.1(?!-)|o3|o4|r1|k2|glm-?[45]|qwen3?-?(235|max)|gemini-[2-9]|claude/)) s += 18;
  if (isSmall(m) || has(m, /flash|haiku/)) s -= 14;
  const ver = m.match(/(?:v|gpt-?|gemini-?|claude-?|llama-?|qwen-?|glm-?|gemma-?)(\d+(?:\.\d+)?)/);
  if (ver) s += Math.min(12, Number(ver[1]) * 1.5);
  if (has(m, /preview|experimental|beta/)) s -= 2;
  return s;
}

// Volunteer-run pools take only short prompts and queue requests: fine as a last resort, not for coding agents.
const LAST_RESORT = /ai ?horde/i;

/**
 * A route is only as reliable as the accounts behind it: if every model is on one account, one rate limit takes the whole
 * route down. So take one model per provider first (best ranked first), then a second round, and put volunteer pools last.
 */
export function spread<T extends { providerName: string; providerId: number; model: string }>(ranked: T[], n: number): T[] {
  const unique = [...new Map(ranked.map((c) => [`${c.providerId}:${c.model}`, c])).values()];
  const main = unique.filter((c) => !LAST_RESORT.test(c.providerName));
  const rest = unique.filter((c) => LAST_RESORT.test(c.providerName));
  const taken = new Map<number, number>();
  // round = how many better-ranked models the same provider already has; the sort keeps rank order inside a round
  const byRound = main.map((c) => {
    const round = taken.get(c.providerId) ?? 0;
    taken.set(c.providerId, round + 1);
    return { c, round };
  }).sort((a, b) => a.round - b.round);
  return [...byRound.map((x) => x.c), ...rest].slice(0, n);
}
