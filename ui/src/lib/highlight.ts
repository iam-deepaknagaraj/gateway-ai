import hljs from "highlight.js/lib/core"
import bash from "highlight.js/lib/languages/bash"
import c from "highlight.js/lib/languages/c"
import cpp from "highlight.js/lib/languages/cpp"
import csharp from "highlight.js/lib/languages/csharp"
import css from "highlight.js/lib/languages/css"
import diff from "highlight.js/lib/languages/diff"
import go from "highlight.js/lib/languages/go"
import ini from "highlight.js/lib/languages/ini"
import java from "highlight.js/lib/languages/java"
import javascript from "highlight.js/lib/languages/javascript"
import json from "highlight.js/lib/languages/json"
import kotlin from "highlight.js/lib/languages/kotlin"
import markdown from "highlight.js/lib/languages/markdown"
import php from "highlight.js/lib/languages/php"
import powershell from "highlight.js/lib/languages/powershell"
import python from "highlight.js/lib/languages/python"
import ruby from "highlight.js/lib/languages/ruby"
import rust from "highlight.js/lib/languages/rust"
import sql from "highlight.js/lib/languages/sql"
import swift from "highlight.js/lib/languages/swift"
import typescript from "highlight.js/lib/languages/typescript"
import xml from "highlight.js/lib/languages/xml"
import yaml from "highlight.js/lib/languages/yaml"

// This module is loaded on demand (the first time a code block appears), so the languages cost nothing up front.
const LANGS = { bash, c, cpp, csharp, css, diff, go, ini, java, javascript, json, kotlin, markdown, php, powershell, python, ruby, rust, sql, swift, typescript, xml, yaml }
for (const [name, def] of Object.entries(LANGS)) hljs.registerLanguage(name, def)

// Names models commonly put after the opening fence.
const ALIASES: Record<string, string> = {
  js: "javascript", jsx: "javascript", mjs: "javascript", node: "javascript", ts: "typescript", tsx: "typescript",
  py: "python", python3: "python", sh: "bash", shell: "bash", zsh: "bash", console: "bash", ps1: "powershell",
  html: "xml", svg: "xml", vue: "xml", yml: "yaml", toml: "ini", "c++": "cpp", cs: "csharp", "c#": "csharp",
  rs: "rust", rb: "ruby", kt: "kotlin", md: "markdown", patch: "diff", jsonc: "json", json5: "json", postgresql: "sql", mysql: "sql",
}

/** Highlighted HTML for a fenced block, or null when the language is unknown (the caller shows plain text). */
export function highlight(code: string, lang: string): string | null {
  const name = ALIASES[lang.toLowerCase()] ?? lang.toLowerCase()
  if (!hljs.getLanguage(name)) return null
  try {
    return hljs.highlight(code, { language: name, ignoreIllegals: true }).value // highlight.js escapes the source text itself
  } catch {
    return null
  }
}
