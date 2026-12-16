/** The interface's language. English is written in the code; the other languages are looked up by the English text. */
import { cloneElement, isValidElement, type ReactNode } from "react"
import { STRINGS } from "./strings"

// the order of the translations in strings.ts
export const LANGUAGES = [
  { code: "en", name: "English" },
  { code: "es", name: "Español" },
  { code: "zh", name: "简体中文" },
  { code: "hi", name: "हिन्दी" },
  { code: "ta", name: "தமிழ்" },
  { code: "te", name: "తెలుగు" },
  { code: "kn", name: "ಕನ್ನಡ" },
  { code: "ml", name: "മലയാളം" },
] as const

const KEY = "ai-routes-lang"
const saved = () => {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}

export const language = LANGUAGES.find((l) => l.code === saved())?.code ?? "en"
const column = LANGUAGES.findIndex((l) => l.code === language) - 1

/** The page starts again, so every text is redrawn in the new language. */
export function setLanguage(code: string) {
  localStorage.setItem(KEY, code)
  window.location.reload()
}

const lookup = (english: string) => (column < 0 ? undefined : STRINGS[english]?.[column])

/** A whole text, keeping the spaces around it. */
export function t(english: string): string {
  const key = english.replace(/\s+/g, " ").trim()
  const found = lookup(key)
  return found === undefined ? english : english.replace(/^(\s*)[\s\S]*?(\s*)$/, (_, a, b) => `${a}${found}${b}`)
}

/** A value shown as it is, unless it happens to be one of the app's own texts. */
export function v<T>(value: T): T {
  return (typeof value === "string" ? t(value) : value) as T
}

/** A text with gaps: tx("{0} models", [n]). A translation may move the gaps or leave one out (an English plural "s"). */
export function tx(english: string, values: unknown[]): any {
  const key = english.replace(/\s+/g, " ").trim()
  const found = lookup(key)
  const text = found === undefined ? english : english.replace(/^(\s*)[\s\S]*?(\s*)$/, (_, a, b) => `${a}${found}${b}`)
  const parts = text.split(/\{(\d+)\}/).map((piece, i): unknown => (i % 2 ? v(values[Number(piece)]) : piece))
  // only words and numbers: one string, so it can also be used in an attribute or a message
  if (parts.every((p) => p == null || typeof p !== "object")) return parts.map((p) => (p === false || p == null ? "" : String(p))).join("")
  return parts.map((p, i): ReactNode => (isValidElement(p) ? cloneElement(p, { key: p.key ?? `i18n-${i}` }) : (p as ReactNode)))
}
