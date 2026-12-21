import { useEffect, useState } from "react"
import { ArrowDown, ArrowUp, CircleAlert, CircleCheck, CornerDownRight, Search } from "lucide-react"
import { fmtNum } from "@/lib/api"
import type { LogRow } from "@/lib/api-types"
import { useAccounts, useLogs, useProviders } from "@/lib/queries"
import { Pager, usePaged } from "@/components/pager"
import { LogDetail } from "@/components/log-detail"
import { EmptyState, SubHeader } from "@/components/common"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { cn } from "@/lib/utils"

const OUTCOMES = [
  { value: "all", label: "All" },
  { value: "ok", label: "Successful" },
  { value: "error", label: "Errors" },
]

const ok = (l: LogRow) => l.status < 300
const duration = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`)
const compact = (n: number) => new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n)
const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" })

function dayLabel(iso: string) {
  const d = new Date(iso)
  const today = new Date()
  const yesterday = new Date(Date.now() - 86_400_000)
  if (d.toDateString() === today.toDateString()) return "Today"
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday"
  return d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })
}

/** The readable part of a stored upstream error, which is usually a JSON body. */
function errorText(raw: string) {
  try {
    const j = JSON.parse(raw)
    return String(j?.error?.message ?? j?.message ?? j?.error ?? raw)
  } catch {
    return raw.match(/"message"\s*:\s*"([^"]*)/)?.[1] ?? raw // stored errors are cut off, so the JSON may not parse
  }
}

function Stat({ label, value, hint, tone }: { label: string; value: string; hint: string; tone?: "bad" }) {
  return (
    <div className="p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={cn("mt-1 text-2xl font-semibold tabular-nums", tone === "bad" && "text-destructive")}>{value}</div>
      <div className="text-xs text-muted-foreground">{hint}</div>
    </div>
  )
}

function Summary({ rows }: { rows: LogRow[] }) {
  const good = rows.filter(ok)
  const times = good.map((l) => l.latencyMs).sort((a, b) => a - b)
  const tokensIn = rows.reduce((s, l) => s + (l.tokensIn ?? 0), 0)
  const tokensOut = rows.reduce((s, l) => s + (l.tokensOut ?? 0), 0)
  const rate = rows.length ? Math.round((good.length / rows.length) * 100) : 0
  const fallbacks = good.filter((l) => l.fallbackCount > 0).length
  return (
    <div className="mb-4 grid grid-cols-2 divide-x divide-y border bg-card lg:grid-cols-4 lg:divide-y-0">
      <Stat label="Success rate" value={rows.length ? `${rate}%` : "-"} hint={`${fmtNum(rows.length - good.length)} failed of ${fmtNum(rows.length)}`} tone={rows.length && rate < 80 ? "bad" : undefined} />
      <Stat label="Typical response time" value={times.length ? duration(times[Math.floor(times.length / 2)]) : "-"} hint={times.length ? `slowest ${duration(times[times.length - 1])}` : "no successful requests"} />
      <Stat label="Tokens" value={compact(tokensIn + tokensOut)} hint={`${compact(tokensIn)} in, ${compact(tokensOut)} out`} />
      <Stat label="Saved by fallback" value={fmtNum(fallbacks)} hint="answered by a later model" />
    </div>
  )
}

/** "0.8 s first · 42 tok/s": time to the first words (streamed answers) and the speed after that. */
function speedNote(l: LogRow): string | null {
  const parts: string[] = []
  if (l.ttftMs != null && l.ttftMs > 0) parts.push(`${duration(l.ttftMs)} first`)
  const span = l.ttftMs != null && l.latencyMs > l.ttftMs ? l.latencyMs - l.ttftMs : l.latencyMs
  if (l.tokensOut && l.tokensOut > 1 && span > 200) parts.push(`${Math.round((l.tokensOut / span) * 1000)} tok/s`)
  return parts.length ? parts.join(" · ") : null
}

export function RequestsView() {
  const [outcome, setOutcome] = useState("all")
  const [modelInput, setModelInput] = useState("")
  const [model, setModel] = useState("")
  const [live, setLive] = useState(true)
  const [open, setOpen] = useState<LogRow | null>(null)
  const logs = useLogs(outcome, model, live)
  const everything = useLogs("all", model, live) // the summary always counts every outcome, whichever tab is open
  const accounts = useAccounts()
  const providers = useProviders()

  useEffect(() => {
    const t = setTimeout(() => setModel(modelInput.trim()), 300)
    return () => clearTimeout(t)
  }, [modelInput])

  const rows = logs.data ?? []
  const idx = open ? rows.findIndex((r) => r.id === open.id) : -1
  // bar lengths compare with the slow end of what's on screen, so one stuck request doesn't flatten the rest
  const sorted = rows.map((r) => r.latencyMs).sort((a, b) => a - b)
  const scale = Math.max(sorted[Math.floor(sorted.length * 0.95)] ?? 0, 1)

  const paged = usePaged(rows, `${outcome}:${model}`)
  const days: { label: string; items: LogRow[] }[] = []
  for (const r of paged.rows) {
    const label = dayLabel(r.ts)
    if (days.at(-1)?.label === label) days.at(-1)!.items.push(r)
    else days.push({ label, items: [r] })
  }

  const who = (id: number | null) => {
    const a = accounts.data?.find((x) => x.id === id)
    const p = providers.data?.find((x) => x.id === a?.providerId)
    const provider = p?.name ?? a?.label
    const account = a?.label ?? (id == null ? null : `account #${id}`)
    // the account is only worth repeating when it is named differently from its provider
    const from = provider && account && provider.toLowerCase() !== account.toLowerCase() ? `${provider} (${account})` : (provider ?? account)
    return { from, provider }
  }

  return (
    <>
      <SubHeader description="Every upstream attempt, including failed ones that triggered a fallback.">
        <div className="flex items-center gap-2 border px-3 py-1.5">
          <span className={cn("size-2 rounded-full", live ? "animate-pulse bg-emerald-500" : "bg-muted-foreground/40")} aria-hidden />
          <Label htmlFor="live">Live</Label>
          <Switch id="live" checked={live} onCheckedChange={setLive} />
        </div>
      </SubHeader>

      <Summary rows={everything.data ?? []} />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Tabs value={outcome} onValueChange={(v) => setOutcome(String(v))}>
          <TabsList>
            {OUTCOMES.map((o) => (
              <TabsTrigger key={o.value} value={o.value}>
                {o.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Filter by model" className="pl-9" value={modelInput} onChange={(e) => setModelInput(e.target.value)} placeholder="Filter by model, e.g. auto" />
        </div>
        <span className="text-xs text-muted-foreground">Latest {fmtNum(rows.length)} requests</span>
      </div>

      {logs.data?.length === 0 ? (
        <EmptyState title="No matching requests" hint="Send a request through the gateway or the Playground and it will show up here." />
      ) : (
        <div className="space-y-4">
          {days.map((day) => (
            <section key={day.label}>
              <h2 className="mb-2 text-xs font-medium text-muted-foreground">{day.label}</h2>
              <Card className="gap-0 py-0">
                <ul className="divide-y">
                  {day.items.map((l) => {
                    const w = who(l.accountId)
                    const good = ok(l)
                    return (
                      <li key={l.id}>
                        <Button variant="ghost" className="h-auto w-full justify-start gap-3 rounded-none px-4 py-3 text-left font-normal whitespace-normal" onClick={() => setOpen(l)} aria-label={`Request ${l.id}: ${l.model}, ${good ? "successful" : `failed with ${l.status}`}`}>
                          {good ? <CircleCheck className="size-4 shrink-0 text-emerald-500" /> : <CircleAlert className="size-4 shrink-0 text-destructive" />}
                          {w.provider ? <ProviderLogo name={w.provider} className="size-8" /> : <span className="size-8 shrink-0 rounded-lg border border-dashed" />}
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-2">
                              <span className="truncate font-medium">{l.model}</span>
                              {l.upstreamModel && l.upstreamModel !== l.model && (
                                <span className="truncate font-mono text-xs text-muted-foreground" title={l.upstreamModel}>
                                  → {l.upstreamModel}
                                </span>
                              )}
                              {!good && <Badge variant="destructive">{l.status}</Badge>}
                              {l.fallbackCount > 0 && (
                                <Badge variant="outline">
                                  <CornerDownRight /> fallback {l.fallbackCount}
                                </Badge>
                              )}
                            </span>
                            <span className={cn("block truncate text-xs", good || !l.error ? "text-muted-foreground" : "text-destructive")}>
                              {w.from ?? "No account available"}
                              {!good && l.error ? `: ${errorText(l.error)}` : ""}
                            </span>
                          </span>
                          <span className="hidden w-32 shrink-0 text-xs text-muted-foreground tabular-nums md:flex md:items-center md:gap-3">
                            {l.tokensIn != null || l.tokensOut != null ? (
                              <>
                                <span className="flex items-center gap-0.5" title={`${fmtNum(l.tokensIn)} tokens in`}>
                                  <ArrowUp className="size-3" />
                                  {compact(l.tokensIn ?? 0)}
                                </span>
                                <span className="flex items-center gap-0.5" title={`${fmtNum(l.tokensOut)} tokens out`}>
                                  <ArrowDown className="size-3" />
                                  {compact(l.tokensOut ?? 0)}
                                </span>
                              </>
                            ) : null}
                          </span>
                          <span className="w-20 shrink-0 sm:w-28">
                            <span className="block text-right text-sm tabular-nums">{duration(l.latencyMs)}</span>
                            {good && speedNote(l) && <span className="hidden text-right text-[11px] text-muted-foreground tabular-nums sm:block">{speedNote(l)}</span>}
                            <span className="mt-1 block h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
                              <span className={cn("block h-full rounded-full", !good ? "bg-destructive" : l.latencyMs > 15_000 ? "bg-amber-500" : "bg-emerald-500")} style={{ width: `${Math.min(100, Math.max(3, (l.latencyMs / scale) * 100))}%` }} />
                            </span>
                          </span>
                          <span className="hidden w-24 shrink-0 text-right text-xs text-muted-foreground tabular-nums sm:block">{clock(l.ts)}</span>
                        </Button>
                      </li>
                    )
                  })}
                </ul>
              </Card>
            </section>
          ))}
        </div>
      )}

      <Pager {...paged.pager} />

      <LogDetail
        log={open}
        accounts={accounts.data ?? []}
        onClose={() => setOpen(null)}
        onPrev={idx > 0 ? () => setOpen(rows[idx - 1]) : undefined}
        onNext={idx >= 0 && idx < rows.length - 1 ? () => setOpen(rows[idx + 1]) : undefined}
      />
    </>
  )
}
