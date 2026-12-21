import { TokenPartsList } from "@/components/token-parts"
import { Rate } from "@/components/rate"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { toast } from "sonner"
import { explain, type Fix } from "@/lib/explain"
import { Replay } from "@/components/replay"
import { ChevronLeft, ChevronRight, CircleAlert, CircleCheck, Copy, CornerDownRight, Gauge, KeyRound, Layers, Timer, User, Wallet, ScrollText } from "lucide-react"
import { api, fmtNum, fmtTime, fmtUsd } from "@/lib/api"
import type { Account, LogRow } from "@/lib/api-types"
import { copy } from "@/components/common"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"

/** The buttons behind an explanation. */
function FixButton({ fix, log, account, onClose }: { fix: Fix; log: LogRow; account?: Account; onClose: () => void }) {
  const qc = useQueryClient()
  const run = useMutation({
    mutationFn: () =>
      fix === "clear-rest"
        ? api(`/api/accounts/${account!.id}`, { method: "PATCH", json: { clearCooldown: true } })
        : api(`/api/accounts/${account!.id}/models`, { method: "PATCH", json: { models: [log.upstreamModel], enabled: false } }),
    onSuccess: () => {
      void qc.invalidateQueries()
      toast.success(fix === "clear-rest" ? "Rest cleared: it can be tried again now" : "Model switched off")
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not do that"),
  })
  const link = cn(buttonVariants({ size: "sm", variant: "outline" }))
  if (fix === "open-routes") return <Link to="/models" className={link} onClick={onClose}>Open Models</Link>
  if (!account) return null
  if (fix === "open-account") return <Link to="/keys" className={link} onClick={onClose}>Open Keys</Link>
  if (fix === "model-off" && !log.upstreamModel) return null
  return (
    <Button size="sm" variant="outline" disabled={run.isPending || run.isSuccess} onClick={() => run.mutate()}>
      {run.isSuccess ? "Done" : fix === "clear-rest" ? "Clear the rest now" : "Switch this model off"}
    </Button>
  )
}

function Tile({ icon: Icon, label, value, hint }: { icon: React.ComponentType<{ className?: string }>; label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="rounded-lg border bg-muted/30 p-3">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className="size-3.5" /> {label}
      </div>
      <div className="mt-1 text-base font-semibold tabular-nums">{value}</div>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2 text-sm">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 text-right">{children}</span>
    </div>
  )
}

export function LogDetail({ log, accounts, onClose, onPrev, onNext }: { log: LogRow | null; accounts: Account[]; onClose: () => void; onPrev?: () => void; onNext?: () => void }) {
  const acc = log?.accountId != null ? accounts.find((a) => a.id === log.accountId) : undefined
  const ok = !!log && log.status < 300
  const totalTokens = (log?.tokensIn ?? 0) + (log?.tokensOut ?? 0)
  const tps = log && log.tokensOut && log.latencyMs > 0 ? Math.round((log.tokensOut / log.latencyMs) * 1000) : null
  return (
    <Dialog open={!!log} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        {log && (
          <>
            <DialogHeader icon={<ScrollText />}>
              <DialogTitle className="flex items-center gap-2">
                Request #{log.id}
                {log.fallbackCount > 0 && <Badge variant="outline">fallback #{log.fallbackCount}</Badge>}
              </DialogTitle>
              <DialogDescription>{fmtTime(log.ts)}</DialogDescription>
            </DialogHeader>

            <div className={cn("flex items-center gap-3 rounded-lg border p-3", ok ? "border-emerald-500/30 bg-emerald-500/5" : "border-destructive/30 bg-destructive/5")}>
              {ok ? <CircleCheck className="size-6 shrink-0 text-emerald-700 dark:text-emerald-400" /> : <CircleAlert className="size-6 shrink-0 text-destructive" />}
              <div className="min-w-0 flex-1">
                <div className="font-semibold">{ok ? "Succeeded" : "Failed"}</div>
                <div className="text-xs text-muted-foreground">{explain(log.status, log.error).why}</div>
              </div>
              <Badge variant={ok ? "secondary" : "destructive"} className="text-sm">{log.status}</Badge>
            </div>

            {!ok && (
              <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
                <div className="text-xs font-medium text-muted-foreground">What to do</div>
                <p className="text-sm">{explain(log.status, log.error).todo}</p>
                {explain(log.status, log.error).fix && <FixButton fix={explain(log.status, log.error).fix!} log={log} account={acc} onClose={onClose} />}
              </div>
            )}

            {!ok && <Replay key={log.id} logId={log.id} />}

            <div className="flex items-center gap-3 rounded-lg border p-3">
              <ProviderLogo name={acc?.providerName ?? "?"} className="size-9" />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium" title={log.upstreamModel ?? log.model}>{log.upstreamModel ?? log.model}</div>
                {log.upstreamModel && log.upstreamModel !== log.model && <div className="truncate text-xs text-muted-foreground">Asked for {log.model}</div>}
                <div className="truncate text-xs text-muted-foreground">
                  {acc ? `${acc.providerName} · ${acc.label}` : log.accountId != null ? `Account #${log.accountId} (deleted)` : "No account was reached"}
                </div>
              </div>
              <Button variant="ghost" size="icon-sm" aria-label="Copy model name" title="Copy model name" onClick={() => copy(log.upstreamModel ?? log.model, "Model name copied")}>
                <Copy />
              </Button>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Tile icon={Timer} label="Latency" value={log.latencyMs >= 1000 ? `${(log.latencyMs / 1000).toFixed(1)} s` : `${fmtNum(log.latencyMs)} ms`} />
              <Tile icon={CornerDownRight} label="Tokens in" value={fmtNum(log.tokensIn)} />
              <Tile icon={Layers} label="Tokens out" value={fmtNum(log.tokensOut)} hint={totalTokens ? `${fmtNum(totalTokens)} total` : undefined} />
              <Tile icon={Gauge} label="Speed" value={tps ? `${tps}/s` : "-"} hint={tps ? "tokens per second" : undefined} />
              <Tile icon={Wallet} label="Est. cost" value={fmtUsd(log.cost)} hint={log.cost == null ? "no price known" : undefined} />
            </div>

            <div className="divide-y rounded-lg border px-3">
              <Row label="Attempt">
                {log.fallbackCount === 0 ? "First choice" : `Fallback #${log.fallbackCount}`}
                {log.fallbackCount > 0 && <span className="block text-xs text-muted-foreground">{log.fallbackCount} earlier attempt{log.fallbackCount === 1 ? "" : "s"} failed before this one</span>}
              </Row>
              {log.picked && <Row label="Picked by auto">{log.picked}</Row>}
              {log.why && <Row label="Why this model">{log.why}</Row>}
              {!!log.cachedTokens && <Row label="Read from provider cache">{fmtNum(log.cachedTokens)} input tokens</Row>}
              {ok && log.requestId && (
                <Row label="Was the answer good?">
                  <Rate key={log.id} requestId={log.requestId} value={log.rating} />
                </Row>
              )}
              {log.notes && <Row label="Gateway helped">{log.notes}</Row>}
              <Row label="Client">
                <span className="inline-flex items-center gap-1.5">
                  {log.gatewayKeyId ? <KeyRound className="size-3.5 text-muted-foreground" /> : <User className="size-3.5 text-muted-foreground" />}
                  {log.gatewayKeyId ? `Gateway key #${log.gatewayKeyId}` : "Signed in (no key)"}
                </span>
              </Row>
            </div>

            {log.tokenParts && (
              <div className="space-y-2 rounded-lg border p-3">
                <div className="text-xs font-medium text-muted-foreground">What was sent (estimated tokens)</div>
                <TokenPartsList parts={log.tokenParts} />
                {!!log.savedTokens && <p className="text-xs text-muted-foreground">About {fmtNum(log.savedTokens)} more tokens of old tool output were left out.</p>}
              </div>
            )}

            {log.error && (
              <div className="rounded-lg border border-destructive/30 bg-destructive/5">
                <div className="flex items-center justify-between px-3 pt-2 text-xs font-medium text-destructive">
                  Error message
                  <Button variant="ghost" size="icon-sm" aria-label="Copy error" title="Copy error" onClick={() => copy(log.error ?? "", "Error copied")}>
                    <Copy />
                  </Button>
                </div>
                <pre className="max-h-40 overflow-auto px-3 pb-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{log.error}</pre>
              </div>
            )}

            {(onPrev || onNext) && (
              <div className="flex justify-between">
                <Button variant="outline" size="sm" disabled={!onPrev} onClick={onPrev}>
                  <ChevronLeft /> Newer
                </Button>
                <Button variant="outline" size="sm" disabled={!onNext} onClick={onNext}>
                  Older <ChevronRight />
                </Button>
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
