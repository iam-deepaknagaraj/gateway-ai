import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { ChevronRight, CircleAlert, CircleCheck } from "lucide-react"
import { api, fmtNum, fmtTime } from "@/lib/api"
import type { LogRow } from "@/lib/api-types"
import { explain } from "@/lib/explain"
import { EmptyState, PageHeader } from "@/components/common"
import { SectionTabs } from "@/components/section-tabs"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"

type Session = { conversation: string; first: number; last: number; start: string; end: string; asked: string; calls: number; failed: number; tokensIn: number; tokensOut: number; models: string[] }

const span = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`)
const lasted = (s: Session) => span(new Date(s.end).getTime() - new Date(s.start).getTime())
const plural = (n: number, word: string) => `${fmtNum(n)} ${word}${n === 1 ? "" : "s"}`

/** Everything one conversation did, oldest first. */
function Timeline({ session, onClose }: { session: Session; onClose: () => void }) {
  const rows = useQuery({
    queryKey: ["session", session.conversation, session.first, session.last],
    queryFn: () => api<LogRow[]>(`/api/sessions/rows?conversation=${session.conversation}&first=${session.first}&last=${session.last}`),
  })
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {session.asked} · {fmtTime(session.start)}
          </DialogTitle>
          <DialogDescription>
            {plural(session.calls, "call")} over {lasted(session)}, {fmtNum(session.tokensIn + session.tokensOut)} tokens
          </DialogDescription>
        </DialogHeader>
        <ol className="space-y-0">
          {(rows.data ?? []).map((r, i, all) => {
            const ok = r.status < 400
            const gap = i ? new Date(r.ts).getTime() - new Date(all[i - 1].ts).getTime() : 0
            return (
              <li key={r.id} className="relative flex gap-3 pb-4 last:pb-0">
                {i < all.length - 1 && <span aria-hidden className="absolute top-6 bottom-0 left-2.5 w-px bg-border" />}
                {ok ? <CircleCheck className="mt-0.5 size-5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-label="Answered" /> : <CircleAlert className="mt-0.5 size-5 shrink-0 text-destructive" aria-label="Failed" />}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="truncate text-sm font-medium">{r.upstreamModel ?? r.model}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {new Date(r.ts).toLocaleTimeString()}
                      {gap > 60_000 && ` · after ${span(gap)}`}
                    </span>
                  </div>
                  <div className="text-xs text-muted-foreground tabular-nums">
                    {ok ? `${(r.latencyMs / 1000).toFixed(1)} s${r.tokensIn != null ? ` · ${fmtNum(r.tokensIn)} in, ${fmtNum(r.tokensOut ?? 0)} out` : ""}` : `${r.status}: ${explain(r.status, r.error).why}`}
                  </div>
                </div>
              </li>
            )
          })}
        </ol>
      </DialogContent>
    </Dialog>
  )
}

export function SessionsPage() {
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: () => api<Session[]>("/api/sessions"), refetchInterval: 10_000 })
  const [open, setOpen] = useState<Session | null>(null)
  const rows = sessions.data ?? []
  return (
    <>
      <SectionTabs section="activity" />
      <PageHeader title="Sessions" description="Each conversation from your editors and apps over the last 7 days, with every call it made. A pause of 30 minutes starts a new one." />
      {sessions.data && !rows.length ? (
        <EmptyState title="No sessions yet" hint="Requests sent from now on are grouped here." />
      ) : (
        <Card>
          <CardContent className="px-0">
            <ul className="divide-y">
              {rows.map((s) => (
                <li key={s.first}>
                  <Button variant="ghost" className="h-auto w-full justify-start gap-3 rounded-none px-4 py-3 text-left font-normal" onClick={() => setOpen(s)}>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium">{s.asked}</span>
                        <span className="text-xs text-muted-foreground">{fmtTime(s.start)}</span>
                        {s.failed > 0 && <Badge variant="destructive">{s.failed} failed</Badge>}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">{s.models.length ? s.models.join(", ") : "No model answered"}</span>
                    </span>
                    <span className={cn("shrink-0 text-right text-xs text-muted-foreground tabular-nums max-sm:hidden")}>
                      <span className="block">
                        {plural(s.calls, "call")} · {lasted(s)}
                      </span>
                      <span className="block">{fmtNum(s.tokensIn + s.tokensOut)} tokens</span>
                    </span>
                    <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  </Button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
      {open && <Timeline session={open} onClose={() => setOpen(null)} />}
    </>
  )
}
