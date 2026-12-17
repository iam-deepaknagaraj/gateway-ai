import { RouteHealth } from "@/components/route-health"
import { useState } from "react"
import { Link } from "@tanstack/react-router"
import { Activity, ArrowRight, Boxes, CircleAlert, CircleCheck, Copy, Gauge, Info, Layers, Network, Rocket, Timer, TriangleAlert, Wallet } from "lucide-react"
import { BASE_ORIGIN, fmtCompact, fmtNum, fmtTime, fmtUsd } from "@/lib/api"
import { useAccounts, useAlerts, useLogs, useProviders, useRoutes, useStats, useWorkingModels } from "@/lib/queries"
import { motion } from "framer-motion"
import { CountUp, Stagger, StaggerItem } from "@/components/motion"
import { EASE } from "@/lib/motion"
import { copy, PageHeader } from "@/components/common"
import { LogDetail } from "@/components/log-detail"
import { ProviderLogo } from "@/components/provider-logo"
import { Logo } from "@/components/logo"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Progress } from "@/components/ui/progress"
import type { LogRow } from "@/lib/api-types"
import { cn } from "@/lib/utils"

/** 24 hourly buckets ending at the current hour, filled from the sparse api result. */
function buckets(hourly: { hour: string; total: number; errors: number }[]) {
  const byHour = new Map(hourly.map((h) => [new Date(h.hour).getTime(), h]))
  const end = new Date()
  end.setUTCMinutes(0, 0, 0)
  return Array.from({ length: 24 }, (_, i) => {
    const t = end.getTime() - (23 - i) * 3_600_000
    const h = byHour.get(t)
    return { t, total: h?.total ?? 0, errors: h?.errors ?? 0 }
  })
}

type Icon = React.ComponentType<{ className?: string }>

function Kpi({ icon: Icon, label, value, hint, tone, to }: { icon: Icon; label: string; value: React.ReactNode; hint?: string; tone?: "good" | "bad"; to?: string }) {
  const body = (
    <Card size="sm" className={cn("h-full", to && "hover:ring-primary/40")}>
      <CardContent>
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          {label}
          <span className={cn("flex size-8 items-center justify-center rounded-xl bg-accent text-primary ring-1 ring-primary/25", tone === "good" && "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400", tone === "bad" && "bg-destructive/12 text-destructive")}>
            <Icon className="size-4" />
          </span>
        </div>
        <div className="mt-1 text-[1.7rem] leading-tight font-semibold tracking-tight tabular-nums">{value}</div>
        {hint && <div className="mt-0.5 truncate text-xs text-muted-foreground">{hint}</div>}
      </CardContent>
    </Card>
  )
  return (
    <StaggerItem lift={!!to}>
      {to ? (
        <Link to={to} className="block h-full rounded-2xl">
          {body}
        </Link>
      ) : (
        body
      )}
    </StaggerItem>
  )
}

export function DashboardPage() {
  const stats = useStats()
  const accounts = useAccounts(5000)
  const providers = useProviders()
  const routes = useRoutes()
  const working = useWorkingModels()
  const logs = useLogs("all", "", true)
  const alerts = useAlerts()
  const [open, setOpen] = useState<LogRow | null>(null)
  const s = stats.data
  const bars = s ? buckets(s.hourly) : []
  const max = Math.max(1, ...bars.map((b) => b.total))
  const rate = s && s.total ? Math.round((s.ok / s.total) * 100) : null
  const accs = accounts.data ?? []
  const now = Date.now()
  const cooling = accs.filter((a) => a.enabled && a.cooldownUntil && new Date(a.cooldownUntil).getTime() > now)
  const providerCount = providers.data?.filter((p) => p.enabled).length ?? 0
  const recent = (logs.data ?? []).slice(0, 8)
  const baseUrl = `${BASE_ORIGIN}/v1`
  const topMax = Math.max(1, ...(s?.topModels.map((m) => m.count) ?? [1]))
  const fresh = providers.data && providers.data.length === 0
  // only a model that passed a test is known to work; the others are merely switched on
  const tested = working.data?.filter((m) => m.status === "ok").length
  const untested = working.data ? working.data.length - (tested ?? 0) : 0

  // what to say about the gateway right now, and where to go about it
  const failed = s ? s.total - s.ok : 0
  const health: { ok: boolean; text: string; sub: string; action?: { label: string; to: "/logs" | "/providers" } } | null =
    accs.length === 0
      ? null
      : cooling.length
        ? { ok: false, text: `${cooling.length} account${cooling.length === 1 ? " is" : "s are"} resting after errors`, sub: "Other accounts are used until they recover.", action: { label: "View accounts", to: "/providers" } }
        : rate != null && rate < 80
          ? { ok: false, text: `${rate}% of requests succeeded`, sub: `${failed.toLocaleString()} of ${s!.total.toLocaleString()} failed in the last 24 hours.`, action: { label: "See what failed", to: "/logs" } }
          : { ok: true, text: "Gateway is healthy", sub: tested ? `${tested} tested models are ready to serve requests.` : "Ready to serve requests." }

  return (
    <>
      <PageHeader title="Dashboard" description="What your gateway is doing right now. Refreshes every few seconds." />
      <RouteHealth link />

      {fresh && (
        <Card className="mb-4 border-primary/40 bg-primary/5">
          <CardContent className="flex flex-wrap items-center gap-4">
            <Rocket className="size-8 text-primary" />
            <div className="min-w-52 flex-1">
              <div className="font-semibold">Get started in a few minutes</div>
              <p className="text-sm text-muted-foreground">The setup guide walks you through connecting a provider, creating routes and getting a key for your apps.</p>
            </div>
            <Link to="/setup" className={buttonVariants()}>
              Start the setup guide <ArrowRight />
            </Link>
            <Link to="/providers" className={buttonVariants({ variant: "outline" })}>
              Browse providers
            </Link>
          </CardContent>
        </Card>
      )}

      {alerts.data && alerts.data.length > 0 && (
        <Card size="sm" className="mb-4">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <TriangleAlert className="size-4 text-amber-500" /> Needs attention ({alerts.data.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="px-0">
            <ul className="divide-y">
              {alerts.data.slice(0, 6).map((a, i) => (
                <li key={i}>
                  <Link to={a.link} className="flex items-start gap-3 px-4 py-2 hover:bg-muted/40">
                    {a.level === "error" ? <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" /> : a.level === "warn" ? <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-500" /> : <Info className="mt-0.5 size-4 shrink-0 text-sky-500" />}
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{a.title}</span>
                      <span className="block text-xs text-muted-foreground">{a.detail}</span>
                    </span>
                    <ArrowRight className="mt-1 size-4 shrink-0 text-muted-foreground" />
                  </Link>
                </li>
              ))}
            </ul>
            {alerts.data.length > 6 && <p className="px-4 pt-2 text-xs text-muted-foreground">and {alerts.data.length - 6} more</p>}
          </CardContent>
        </Card>
      )}

      {/* the command deck: how the gateway is doing, then the address to point apps at */}
      <Card className={cn("mb-4 isolate", health && !health.ok && "ring-destructive/40")}>
        <div aria-hidden className="pointer-events-none absolute -top-24 -right-16 -z-10 size-72 rounded-full bg-primary/20 blur-3xl" />
        <CardContent className="flex flex-wrap items-center gap-3 sm:gap-4">
          <span className="relative grid size-12 shrink-0 place-items-center">
            {health?.ok && <span aria-hidden className="animate-beat absolute inset-2 rounded-full bg-emerald-500/40" />}
            <span className={cn("relative grid size-12 place-items-center rounded-2xl ring-1", !health ? "bg-muted text-muted-foreground ring-border" : health.ok ? "bg-emerald-500/12 text-emerald-700 ring-emerald-500/30 dark:text-emerald-400" : "bg-destructive/12 text-destructive ring-destructive/30")}>
              {health && !health.ok ? <CircleAlert className="size-6" /> : <CircleCheck className="size-6" />}
            </span>
          </span>
          <div className="min-w-48 flex-1">
            <div className="text-base leading-snug font-semibold sm:text-lg">{health?.text ?? "No accounts connected yet"}</div>
            <div className="text-sm text-muted-foreground">{health?.sub ?? "Connect a provider to start serving requests."}</div>
          </div>
          {health?.action && (
            <Link to={health.action.to} className={cn(buttonVariants({ size: "sm" }), "max-sm:h-9 max-sm:w-full")}>
              {health.action.label} <ArrowRight />
            </Link>
          )}
          <Logo busy={!!health?.ok} className="h-14 max-lg:hidden" />
        </CardContent>
        <CardContent>
          <div className="flex flex-col gap-2 rounded-xl border bg-background/60 p-2.5 sm:flex-row sm:items-center sm:py-2 sm:pl-3">
            <div className="flex items-center gap-2">
              <Network aria-hidden className="size-4 shrink-0 text-tech" />
              <span className="text-xs font-medium tracking-[0.08em] text-muted-foreground uppercase">OpenAI-compatible endpoint</span>
            </div>
            <div className="flex min-w-0 items-center gap-1 rounded-lg bg-muted/70 py-1 pr-1 pl-2.5 sm:bg-transparent sm:p-0">
              <code className="min-w-0 flex-1 truncate font-mono text-sm font-medium">{baseUrl}</code>
              <Button variant="ghost" size="icon-sm" aria-label="Copy endpoint" title="Copy endpoint" onClick={() => copy(baseUrl, "Endpoint copied")}>
                <Copy />
              </Button>
            </div>
            <Link to="/connect" hash="keys" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "max-sm:h-9 max-sm:w-full sm:ml-auto")}>
              Gateway keys
            </Link>
          </div>
        </CardContent>
      </Card>

      <Stagger className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={Boxes} label="Providers on" value={<CountUp value={providerCount} />} hint={`${accs.length} account${accs.length === 1 ? "" : "s"}`} to="/providers" />
        <Kpi icon={Layers} label="Tested models" value={tested == null ? "-" : <CountUp value={tested} />} hint={working.data ? `${untested} more not tested yet` : undefined} to="/models" />
        <Kpi icon={Network} label="Routes" value={routes.data?.filter((r) => r.enabled).length ?? "-"} hint={`${routes.data?.length ?? 0} total`} to="/routes" />
        <Kpi icon={Wallet} label="Spend (24h)" value={s ? fmtUsd(s.cost) : "-"} hint={s ? `${fmtUsd(s.costMonth)} this month${s.unpriced ? ` · ${s.unpriced} unpriced` : ""}` : undefined} to="/providers" />
      </Stagger>

      <Stagger className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={Activity} label="Requests (24h)" value={<CountUp value={s?.total ?? 0} format={(n) => fmtNum(Math.round(n))} />} hint={`${fmtNum(s?.ok ?? 0)} succeeded`} />
        <Kpi icon={Gauge} label="Success rate" value={rate == null ? "-" : `${rate}%`} tone={rate == null ? undefined : rate >= 95 ? "good" : rate < 80 ? "bad" : undefined} hint={rate == null ? "no traffic yet" : `${fmtNum((s?.total ?? 0) - (s?.ok ?? 0))} failed${s?.fallbacks ? ` · ${s.fallbacks} saved by fallback` : ""}`} />
        <Kpi icon={Layers} label="Tokens (24h)" value={<CountUp value={(s?.tokensIn ?? 0) + (s?.tokensOut ?? 0)} format={(n) => fmtCompact(Math.round(n))} />} hint={`${fmtCompact(s?.tokensIn ?? 0)} in · ${fmtCompact(s?.tokensOut ?? 0)} out`} />
        <Kpi icon={Timer} label="Avg latency" value={s ? (s.avgLatencyMs >= 1000 ? `${(s.avgLatencyMs / 1000).toFixed(1)} s` : `${fmtNum(s.avgLatencyMs)} ms`) : "-"} />
      </Stagger>

      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Requests per hour</CardTitle>
            <CardDescription>Last 24 hours, errors in red. Hover a bar for details.</CardDescription>
          </CardHeader>
          <CardContent>
            {s && s.total === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">No traffic yet. Try the Playground or send a request to {baseUrl}/chat/completions.</p>
            ) : (
              <>
                <div className="relative flex h-44 items-end gap-1 border-b" role="img" aria-label="Requests per hour for the last 24 hours">
                  {[0.5, 1].map((f) => (
                    <div key={f} className="pointer-events-none absolute inset-x-0 border-t border-dashed border-border/60" style={{ bottom: `${f * 100}%` }}>
                      <span className="absolute -top-4 right-0 text-[10px] text-muted-foreground tabular-nums">{Math.round(max * f)}</span>
                    </div>
                  ))}
                  {bars.map((b) => (
                    <div key={b.t} className="flex h-full flex-1 flex-col justify-end" title={`${fmtTime(new Date(b.t).toISOString())}: ${b.total} requests, ${b.errors} errors`}>
                      <motion.div className="flex w-full flex-col justify-end overflow-hidden rounded-t-md transition-opacity hover:opacity-80" initial={{ height: 0 }} animate={{ height: `${(b.total / max) * 100}%` }} transition={{ duration: 0.6, ease: EASE }} style={{ minHeight: b.total ? 3 : 0 }}>
                        <div className="bg-destructive" style={{ height: b.total ? `${(b.errors / b.total) * 100}%` : 0 }} />
                        <div className="flex-1 bg-linear-to-t from-primary to-brand-2" />
                      </motion.div>
                    </div>
                  ))}
                </div>
                <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
                  <span>24h ago</span>
                  <span>12h ago</span>
                  <span>now</span>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Top models</CardTitle>
            <CardDescription>Most requested in 24 hours</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {s?.topModels.length ? (
              s.topModels.map((m) => (
                <div key={m.model} className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium" title={m.model}>{m.model}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">{fmtNum(m.count)}{m.cost > 0 ? ` · ${fmtUsd(m.cost)}` : ""}</span>
                  </div>
                  <Progress value={(m.count / topMax) * 100} />
                </div>
              ))
            ) : (
              <p className="text-muted-foreground">Nothing yet</p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              Recent requests
              <Link to="/logs" className={buttonVariants({ variant: "ghost", size: "sm" })}>
                All logs <ArrowRight />
              </Link>
            </CardTitle>
          </CardHeader>
          <CardContent className="px-0">
            {recent.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">No requests yet.</p>
            ) : (
              <ul className="divide-y">
                {recent.map((l) => {
                  const a = accs.find((x) => x.id === l.accountId)
                  return (
                    <li key={l.id}>
                      <Button variant="ghost" className="h-auto w-full justify-start gap-3 rounded-none px-4 py-2 text-left font-normal" onClick={() => setOpen(l)}>
                        {l.status < 300 ? <CircleCheck className="size-4 shrink-0 text-emerald-500" /> : <CircleAlert className="size-4 shrink-0 text-destructive" />}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{l.model}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {a?.providerName ?? "-"} · {fmtTime(l.ts)}
                          </span>
                        </span>
                        <span className="text-xs text-muted-foreground tabular-nums">{l.latencyMs >= 1000 ? `${(l.latencyMs / 1000).toFixed(1)} s` : `${l.latencyMs} ms`}</span>
                        <Badge variant={l.status < 300 ? "secondary" : "destructive"}>{l.status}</Badge>
                      </Button>
                    </li>
                  )
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              Accounts
              <Link to="/providers" className={buttonVariants({ variant: "ghost", size: "sm" })}>
                Manage <ArrowRight />
              </Link>
            </CardTitle>
            <CardDescription>Status and usage against the limits you set</CardDescription>
          </CardHeader>
          <CardContent>
            {accs.length === 0 ? (
              <div className="flex items-center justify-between text-sm text-muted-foreground">
                No accounts yet.
                <Link to="/providers" className={buttonVariants({ variant: "outline", size: "sm" })}>
                  Add a provider
                </Link>
              </div>
            ) : (
              <ul className="max-h-96 space-y-3 overflow-y-auto">
                {accs.map((a) => {
                  const cool = a.cooldownUntil && new Date(a.cooldownUntil).getTime() > now
                  const day = a.rpd ? Math.min(100, (a.usedRpd / a.rpd) * 100) : null
                  return (
                    <li key={a.id} className="space-y-1.5">
                      <div className="flex items-center gap-2">
                        <ProviderLogo name={a.providerName} className="size-6" />
                        <span className="min-w-0 flex-1 truncate text-sm">
                          <span className="font-medium">{a.label}</span> <span className="text-xs text-muted-foreground">{a.providerName}</span>
                        </span>
                        {!a.enabled ? <Badge variant="outline">Off</Badge> : cool ? <Badge variant="destructive">Cooling</Badge> : <Badge variant="secondary">Active</Badge>}
                      </div>
                      {a.rlUpdatedAt && Date.now() - new Date(a.rlUpdatedAt).getTime() < 3600_000 && a.rlReqLimit != null && a.rlReqRemaining != null && (
                        <div className="pl-8">
                          <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
                            <span>provider says left</span>
                            <span>
                              {fmtNum(a.rlReqRemaining)} / {fmtNum(a.rlReqLimit)}
                            </span>
                          </div>
                          <Progress value={(a.rlReqRemaining / a.rlReqLimit) * 100} />
                        </div>
                      )}
                      {a.monthlyBudgetUsd && (
                        <div className="pl-8">
                          <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
                            <span>budget this month</span>
                            <span>
                              {fmtUsd(a.monthSpendUsd)} / {fmtUsd(a.monthlyBudgetUsd)}
                            </span>
                          </div>
                          <Progress value={Math.min(100, (a.monthSpendUsd / a.monthlyBudgetUsd) * 100)} />
                        </div>
                      )}
                      {(a.rpm || a.rpd) && (
                        <div className="pl-8">
                          <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
                            <span>{a.rpd ? "per day" : "per minute"}</span>
                            <span>
                              {a.rpd ? `${a.usedRpd} / ${a.rpd}` : `${a.usedRpm} / ${a.rpm}`}
                            </span>
                          </div>
                          <Progress value={day ?? (a.rpm ? Math.min(100, (a.usedRpm / a.rpm) * 100) : 0)} />
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <LogDetail log={open} accounts={accs} onClose={() => setOpen(null)} />
    </>
  )
}
