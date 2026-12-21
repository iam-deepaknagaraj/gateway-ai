// Readable model names and context sizes, shared by the Models page and the key's model list.
const WORDS: Record<string, string> = { gpt: "GPT", oss: "OSS", llama: "Llama", qwen: "Qwen", qwq: "QwQ", glm: "GLM", gemma: "Gemma", gemini: "Gemini", mistral: "Mistral", mixtral: "Mixtral", deepseek: "DeepSeek", kimi: "Kimi", nemotron: "Nemotron", it: "IT", vl: "VL", moe: "MoE", r1: "R1", v3: "V3" }
const DROP = new Set(["versatile", "instruct", "chat", "latest", "free"])

/** "meta-llama/llama-3.3-70b-versatile" becomes "Llama 3.3 70B", "openai/gpt-oss-120b:free" becomes "GPT-OSS 120B (free)". */
export function niceName(id: string) {
  const free = id.endsWith(":free")
  const base = id.slice(id.lastIndexOf("/") + 1).replace(/:free$/, "")
  const words = base
    .split(/[-_\s]+/)
    .filter((w) => w && !DROP.has(w.toLowerCase()))
    .map((w) => {
      const lw = w.toLowerCase()
      if (WORDS[lw]) return WORDS[lw]
      if (/^\d+(\.\d+)?[bkm]$/i.test(w)) return w.toUpperCase() // 70b -> 70B
      return /^[a-z]/.test(w) ? w[0].toUpperCase() + w.slice(1) : w
    })
  const text = words.join(" ").replace(/GPT OSS/, "GPT-OSS")
  if (!text) return id // nothing readable left, so show the model id as the provider names it
  return free ? `${text} (free)` : text
}
export const ctxLabel = (n: number) => (n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M ctx` : n >= 1000 ? `${Math.round(n / 1000)}K ctx` : `${n} ctx`)

/**
 * Shown right after a key is added: choose which models this key may serve. On a free plan it lists the free chat models
 * (the ones worth choosing between); "Show all" adds the rest. Everything listed starts ticked.
 */
