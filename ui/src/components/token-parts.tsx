import { Progress } from "@/components/ui/progress"
import type { TokenParts } from "@/lib/api-types"
import { fmtNum } from "@/lib/api"

const PARTS: [keyof TokenParts, string, string][] = [
  ["history", "Earlier messages", "Start a new chat for each task."],
  ["toolResults", "Tool output", "File contents and command results the agent has read."],
  ["tools", "Tool list", "Switch off tools and MCP servers you don't use."],
  ["system", "Instructions", "Set by the app you're calling from."],
  ["latest", "Your newest message", "What you actually asked."],
]

/** Where the input tokens went, biggest first. Sizes are estimates (about 4 characters per token). */
export function TokenPartsList({ parts, tips }: { parts: TokenParts; tips?: boolean }) {
  const total = PARTS.reduce((n, [key]) => n + (parts[key] ?? 0), 0)
  if (!total) return null
  return (
    <ul className="space-y-2">
      {[...PARTS]
        .sort((a, b) => (parts[b[0]] ?? 0) - (parts[a[0]] ?? 0))
        .map(([key, label, tip]) => {
          const n = parts[key] ?? 0
          const share = Math.round((n / total) * 100)
          return (
            <li key={key} className="space-y-1">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span>{label}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {fmtNum(Math.round(n))} ({share}%)
                </span>
              </div>
              <Progress value={share} aria-label={label} />
              {tips && <p className="text-xs text-muted-foreground">{tip}</p>}
            </li>
          )
        })}
    </ul>
  )
}
