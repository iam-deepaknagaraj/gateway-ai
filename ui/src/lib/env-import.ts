import type { Preset } from "@/lib/api-types"

export type EnvLine = { name: string; value: string; preset: Preset | null }

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "")
/** Names people use for a provider's key that are not simply its name. */
const ALIASES: Record<string, string> = { googleai: "google", geminiapi: "google", gemini: "google", togetherai: "together", mistralai: "mistral", xai: "xai", grok: "xai", hf: "huggingface" }

/** Pulls `NAME=value` pairs out of pasted .env text: `export` prefixes, quotes, comments and blank lines are ignored. */
export function parseEnv(text: string): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, "")
    if (!line || line.startsWith("#")) continue
    const eq = line.indexOf("=")
    if (eq < 1) continue
    const name = line.slice(0, eq).trim()
    let value = line.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
    else value = value.replace(/\s+#.*$/, "")
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && value) out.push({ name, value })
  }
  return out
}

/** Which provider a variable name points at (GROQ_API_KEY → Groq), or null. Only providers that need nothing but a key are matched. */
export function matchPreset(name: string, presets: Preset[]): Preset | null {
  const stem = norm(name.replace(/_?(API)?_?(KEY|TOKEN|SECRET)S?$/i, ""))
  if (!stem) return null
  const want = ALIASES[stem] ?? stem
  const usable = presets.filter((p) => p.requiresKey && !p.params?.length)
  return usable.find((p) => norm(p.id) === want) ?? usable.find((p) => norm(p.name) === want) ?? null
}

export const readEnv = (text: string, presets: Preset[]): EnvLine[] => parseEnv(text).map((l) => ({ ...l, preset: matchPreset(l.name, presets) }))

/** "gsk_…a1b2": enough to recognise a key, never all of it. */
export const mask = (v: string) => (v.length <= 10 ? "••••" : `${v.slice(0, 4)}…${v.slice(-4)}`)
