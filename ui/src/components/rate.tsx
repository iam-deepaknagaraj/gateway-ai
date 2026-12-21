import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { ThumbsDown, ThumbsUp } from "lucide-react"
import { Button } from "@/components/ui/button"
import { api, onError } from "@/lib/api"
import { cn } from "@/lib/utils"

/** Thumbs for one answer. Pressing the lit one again takes the rating back. */
export function Rate({ requestId, value = null, onRated }: { requestId: string; value?: number | null; onRated?: (v: number | null) => void }) {
  const qc = useQueryClient()
  const [now, setNow] = useState(value)
  const rate = async (v: 1 | -1) => {
    const next = now === v ? null : v
    try {
      await api("/api/playground/feedback", { method: "POST", json: { requestId, rating: next === 1 ? "up" : next === -1 ? "down" : "none" } })
      setNow(next)
      onRated?.(next)
      void qc.invalidateQueries({ queryKey: ["logs"] })
      void qc.invalidateQueries({ queryKey: ["feedback-summary"] })
    } catch (e) {
      onError(e)
    }
  }
  return (
    <span className="inline-flex items-center">
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Good answer" aria-pressed={now === 1} className={cn(now === 1 && "text-emerald-600 dark:text-emerald-400")} onClick={() => void rate(1)}>
        <ThumbsUp />
      </Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Bad answer" aria-pressed={now === -1} className={cn(now === -1 && "text-destructive")} onClick={() => void rate(-1)}>
        <ThumbsDown />
      </Button>
    </span>
  )
}
