import { siClaude, siCline, siCursor, siGithubcopilot, siGnubash, siJetbrains, siZedindustries } from "simple-icons"
import { cn } from "@/lib/utils"

type Icon = { path: string; hex: string }
type Mark = { icon: Icon } | { file: string } | { letters: string; color: string }

// Brand marks (simple-icons, CC0) or downloaded logos where they exist; otherwise a coloured monogram.
const MARKS: Record<string, Mark> = {
  cursor: { icon: siCursor },
  zed: { icon: siZedindustries },
  jetbrains: { icon: siJetbrains },
  void: { letters: "V", color: "6D5BFF" },
  cline: { icon: siCline },
  roo: { letters: "Roo", color: "E11D48" },
  kilo: { file: "kilo" },
  continue: { letters: "C", color: "0EA5E9" },
  copilot: { icon: siGithubcopilot },
  "claude-code": { icon: siClaude },
  codex: { file: "openai" },
  opencode: { file: "opencode" },
  aider: { letters: "ai", color: "14B8A6" },
  goose: { letters: "G", color: "F59E0B" },
  "qwen-code": { letters: "Q", color: "6D5BF6" },
  crush: { letters: "Cr", color: "E8558F" },
  curl: { letters: "cU", color: "073551" },
  python: { letters: "Py", color: "3776AB" },
  node: { letters: "JS", color: "3C873A" },
  langchain: { letters: "LC", color: "1C3C3C" },
  anthropic: { letters: "An", color: "B5651D" },
  openwebui: { letters: "OW", color: "334155" },
  more: { letters: "IA", color: "7C3AED" },
  mcp: { letters: "MC", color: "0F766E" },
  env: { icon: siGnubash },
}

const luminance = (hex: string) => {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Square logo tile for an editor or coding agent. */
export function ToolLogo({ id, className }: { id: string; className?: string }) {
  const m = MARKS[id]
  const box = cn("flex size-9 shrink-0 items-center justify-center rounded-lg", className)
  if (m && "file" in m)
    return (
      <span className={cn(box, "bg-white p-1 ring-1 ring-border")} aria-hidden>
        <img src={`/logos/${m.file}.png`} alt="" className="size-full rounded-md object-contain" />
      </span>
    )
  if (m && "icon" in m) {
    const dark = luminance(m.icon.hex) < 0.3
    return (
      <span className={cn(box, "bg-muted")} style={dark ? undefined : { backgroundColor: `#${m.icon.hex}1f` }} aria-hidden>
        <svg viewBox="0 0 24 24" className="size-5" fill={dark ? "currentColor" : `#${m.icon.hex}`}>
          <path d={m.icon.path} />
        </svg>
      </span>
    )
  }
  const l = m && "letters" in m ? m : { letters: "?", color: "64748B" }
  return (
    <span className={cn(box, "text-sm font-semibold text-white")} style={{ backgroundColor: `#${l.color}` }} aria-hidden>
      {l.letters}
    </span>
  )
}
