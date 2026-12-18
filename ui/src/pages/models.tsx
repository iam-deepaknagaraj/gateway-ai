import { useMutation, useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ChevronRight, Eye, FlaskConical, KeyRound, Search, TriangleAlert, Wrench } from "lucide-react"
import { useState } from "react"
import { copy, EmptyState, PageHeader } from "@/components/common"
import { GetStarted } from "@/components/get-started"
import { Spinner } from "@/components/loader"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { api, onError } from "@/lib/api"
import type { RankedModel, Ranking, RankStrategy, WorkingModel } from "@/lib/api-types"
import { modelKinds, type Kind } from "@/lib/model-kinds"
import { ctxLabel, niceName } from "@/lib/model-name"
import { useAccounts, useInvalidate } from "@/lib/queries"
import { cn } from "@/lib/utils"

const STRATEGIES: { id: RankStrategy; label: string; hint: string; weights: string }[] = [
  { id: "balanced", label: "Balanced", hint: "Smart, quick and dependable, spread over your providers so one limit cannot stop you.", weights: "intelligence 40% · speed 25% · reliability 35%" },
  { id: "smartest", label: "Smartest", hint: "The strongest models first, even if they are slower.", weights: "intelligence 75% · speed 5% · reliability 20%" },
  { id: "fastest", label: "Fastest", hint: "The quickest answers first.", weights: "intelligence 10% · speed 75% · reliability 15%" },
  { id: "reliable", label: "Most reliable", hint: "The models that fail least, judged on your real requests.", weights: "intelligence 10% · speed 10% · reliability 80%" },
  { id: "manual", label: "Manual", hint: "Keep the order the “auto” model has now. Switching models on or off does not reorder it.", weights: "order is yours" },
]

const CONTEXT = [
  { id: 0, label: "Any context" },
  { id: 32_000, label: "32K+" },
  { id: 128_000, label: "128K+" },
  { id: 1_000_000, label: "1M+" },
]

const COLUMNS = "grid-cols-[2rem_minmax(0,1fr)_3rem] md:grid-cols-[2rem_minmax(0,1fr)_7rem_7rem_7rem_3.5rem_3rem]"

function Meter({ value, label, tone }: { value: number; label: string; tone: string }) {
  return (
    <div className="flex items-center gap-2 max-md:hidden" title={`${label}: ${value} out of 100`}>
      <div className="h-1.5 w-14 overflow-hidden rounded-full bg-muted">
        <div className={cn("h-full rounded-full", tone)} style={{ width: `${value}%` }} />
      </div>
      <span className="w-6 text-xs text-muted-foreground tabular-nums">{value}</span>
    </div>
  )
}

function Row({ m, onToggle }: { m: RankedModel; onToggle: (m: RankedModel, on: boolean) => void }) {
  return (
    <li className={cn("grid items-center gap-3 px-4 py-3", COLUMNS, !m.enabled && "opacity-55")}>
      <span className="text-right text-xs text-muted-foreground tabular-nums">{m.enabled ? m.rank : "–"}</span>
      <div className="flex min-w-0 items-center gap-3">
        <ProviderLogo name={m.providerName} className="size-8 shrink-0" />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate text-sm font-semibold" title={m.name}>
              {niceName(m.model)}
            </span>
            <span className="text-xs text-muted-foreground">{m.providerName}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {m.free && <Badge variant="secondary">Free</Badge>}
            {m.rpm != null && <Badge variant="outline">{m.rpm} RPM</Badge>}
            {m.contextWindow ? <Badge variant="outline">{ctxLabel(m.contextWindow)}</Badge> : null}
            {m.tools && (
              <Badge variant="secondary" className="gap-1 text-violet-600 dark:text-violet-300">
                <Wrench className="size-3" /> Tools
              </Badge>
            )}
            {m.vision && (
              <Badge variant="secondary" className="gap-1 text-cyan-600 dark:text-cyan-300">
                <Eye className="size-3" /> Vision
              </Badge>
            )}
            {m.status === "untested" && <Badge variant="outline">Not tested yet</Badge>}
          </div>
        </div>
      </div>
      <Meter value={m.reliability} label="Reliability" tone="bg-emerald-500" />
      <Meter value={m.speed} label="Speed" tone="bg-blue-500" />
      <Meter value={m.intelligence} label="Intelligence" tone="bg-violet-500" />
      <span className="text-right font-mono text-sm font-semibold tabular-nums max-md:hidden" title="Overall score for the chosen order">
        {(m.score / 100).toFixed(3)}
      </span>
      <Switch checked={m.enabled} onCheckedChange={(v) => onToggle(m, v)} aria-label={`Use ${m.name}`} />
    </li>
  )
}

type BudgetItem = { name: string; provider: string; limit: number; used: number }
type Monthly = { unit: "requests" | "tokens"; items: BudgetItem[]; limit: number; used: number }
type Budget = { windowHours: number; items: BudgetItem[]; unknown: number; limit: number; used: number; monthly?: Monthly[] }
const compact = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}K` : String(n))

/** One budget: a bar for what is left, then each model or provider with its own used / limit. */
function BudgetPanel({ title, unit, items, limit, used, note }: { title: string; unit: string; items: BudgetItem[]; limit: number; used: number; note: string }) {
  const left = Math.max(0, limit - used)
  const pct = limit ? Math.min(100, (left / limit) * 100) : 0
  const shown = items.slice(0, 12)
  return (
    <section className="mb-4 rounded-2xl border bg-card/60 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{title}</h2>
        <span className="text-sm text-muted-foreground tabular-nums">
          <strong className="text-foreground">{compact(left)}</strong> remaining · {Math.round(pct)}% of {compact(limit)} · {compact(used)} used
        </span>
      </div>
      <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={`${title}: ${unit} remaining`}>
        <div className="h-full rounded-full bg-violet-500 transition-[width]" style={{ width: `${pct}%` }} />
      </div>
      <ul className="mt-4 grid gap-x-8 gap-y-1.5 text-sm sm:grid-cols-2 lg:grid-cols-3">
        {shown.map((i) => (
          <li key={`${i.provider}:${i.name}`} className="flex items-center gap-2" title={`${i.provider} · ${i.name}`}>
            <span className={cn("size-2 shrink-0 rounded-full", i.used >= i.limit ? "bg-red-500" : i.used > i.limit * 0.8 ? "bg-amber-500" : "bg-violet-500")} />
            <span className="min-w-0 flex-1 truncate">{i.name.includes("/") ? niceName(i.name) : i.name}</span>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {compact(i.used)} / {compact(i.limit)}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-muted-foreground">
        {note}
        {items.length > shown.length ? ` ${items.length - shown.length} more not shown.` : ""}
      </p>
    </section>
  )
}

/** What the free plans allow, against what has been used: per month where a provider counts that way, and per day. Only known limits are counted. */
function BudgetCard() {
  const budget = useQuery({ queryKey: ["ranking-budget"], queryFn: () => api<Budget>("/api/ranking/budget"), refetchInterval: 30_000 })
  const b = budget.data
  if (budget.isError) return null
  if (!b) return null
  if ((b.monthly ?? []).length === 0 && b.items.length === 0)
    return (
      <section className="mb-4 rounded-2xl border bg-card/60 p-4 sm:p-5">
        <h2 className="font-semibold">Token budget</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          None of the models that are switched on has a published free-plan limit yet{b.unknown > 0 ? ` (${b.unknown} models checked)` : ""}. When one does, its daily or monthly budget appears here.
        </p>
      </section>
    )
  return (
    <>
      {(b.monthly ?? []).map((m) => (
        <BudgetPanel
          key={m.unit}
          title={m.unit === "tokens" ? "Monthly token budget" : "Monthly request budget"}
          unit={m.unit}
          items={m.items}
          limit={m.limit}
          used={m.used}
          note={`What each provider's free plan allows per calendar month, in ${m.unit}. Counted from the 1st.`}
        />
      ))}
      {b.items.length > 0 && (
        <BudgetPanel
          title="Daily token budget"
          unit="tokens"
          items={b.items}
          limit={b.limit}
          used={b.used}
          note={`Limits are what each provider publishes for its free plan (or what you set on a key), over the last ${b.windowHours} hours.${b.unknown > 0 ? ` ${b.unknown} models have no published quota.` : ""}`}
        />
      )}
    </>
  )
}

const OTHER_KINDS: { id: Kind; label: string }[] = [
  { id: "image", label: "Image" },
  { id: "video", label: "Video" },
  { id: "audio", label: "Audio" },
  { id: "embedding", label: "Embeddings" },
]

/** Models that are not chat models: listed by kind, not ranked (a request names the model it wants). */
function OtherModels({ kind }: { kind: Kind }) {
  const all = useQuery({ queryKey: ["working-models"], queryFn: () => api<WorkingModel[]>("/api/models/working") })
  const list = (all.data ?? []).filter((m) => modelKinds(m.model).includes(kind))
  return list.length === 0 ? (
    <EmptyState title={`No ${kind} models`} hint="None of your keys offers a model of this kind yet." />
  ) : (
    <ul className="divide-y overflow-hidden rounded-2xl border bg-card/60">
      {list.map((m) => (
        <li key={m.name} className="flex items-center gap-3 px-4 py-3">
          <ProviderLogo name={m.providerName} className="size-8 shrink-0" />
          <div className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold" title={m.name}>
              {m.model}
            </span>
            <span className="text-xs text-muted-foreground">{m.providerName}</span>
          </div>
          {m.free && <Badge variant="secondary">Free</Badge>}
          {m.status === "untested" && <Badge variant="outline">Not tested yet</Badge>}
          <code className="hidden text-xs text-muted-foreground sm:block">{m.name}</code>
        </li>
      ))}
    </ul>
  )
}

/** Keys and models the gateway is resting right now, after errors or limits. */
function RouterPressure() {
  const accounts = useAccounts(10_000)
  const [open, setOpen] = useState(false)
  const now = Date.now()
  const items = (accounts.data ?? []).flatMap((a) => {
    const rows = (a.resting ?? []).map((r) => ({ key: `${a.id}:${r.model}`, who: `${a.providerName} · ${niceName(r.model)}`, until: r.until, status: r.status }))
    if (a.cooldownUntil && new Date(a.cooldownUntil).getTime() > now) rows.unshift({ key: `${a.id}:*`, who: `${a.providerName} · ${a.label} (whole key)`, until: a.cooldownUntil, status: null })
    return rows
  })
  return (
    <div className="mb-4 rounded-2xl border bg-card/60">
      <Button type="button" variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open} className="h-auto w-full justify-start gap-3 rounded-2xl px-4 py-3 text-left font-normal">
        <TriangleAlert className="size-5 shrink-0 text-amber-500" />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">Router pressure</span>
          <span className="block text-sm text-muted-foreground">Models and keys resting after errors or rate limits</span>
        </span>
        <Badge variant="secondary">{items.length} active</Badge>
        <ChevronRight className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-90")} />
      </Button>
      {open && (
        <ul className="divide-y border-t text-sm">
          {items.length === 0 && <li className="px-4 py-3 text-muted-foreground">Nothing is resting. Every model can take requests.</li>}
          {items.map((i) => (
            <li key={i.key} className="flex items-center justify-between gap-3 px-4 py-2">
              <span className="min-w-0 truncate">{i.who}</span>
              <span className="shrink-0 text-xs text-amber-600 dark:text-amber-400">
                {i.status ? `${i.status} · ` : ""}back at {new Date(i.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** One ranked list of everything that works. The “auto” model uses it from the top down. */
export function ModelsPage() {
  const invalidate = useInvalidate()
  const [q, setQ] = useState("")
  const [kind, setKind] = useState<"chat" | Kind>("chat")
  const [vision, setVision] = useState(false)
  const [tools, setTools] = useState(false)
  const [ctx, setCtx] = useState(0)
  const ranking = useQuery({ queryKey: ["ranking"], queryFn: () => api<Ranking>("/api/ranking"), refetchInterval: (q) => (q.state.data?.testing ? 3_000 : 10_000) })
  const done = () => {
    invalidate("ranking", "routes", "models", "working-models")
  }
  const setStrategy = useMutation({ mutationFn: (strategy: RankStrategy) => api("/api/ranking/strategy", { method: "PUT", json: { strategy } }), onSuccess: done, onError })
  const [asked, setAsked] = useState(false) // keeps "Testing" on until the first status answer arrives
  const testNow = useMutation({
    mutationFn: () => api("/api/ranking/test", { method: "POST" }),
    onSuccess: () => {
      setAsked(true)
      void ranking.refetch()
      setTimeout(() => setAsked(false), 4000)
    },
    onError,
  })
  const toggle = useMutation({
    mutationFn: (v: { m: RankedModel; on: boolean }) => api("/api/ranking/model", { method: "PUT", json: { providerId: v.m.providerId, model: v.m.model, enabled: v.on } }),
    onSuccess: done,
    onError,
  })
  const bulk = useMutation({
    mutationFn: (v: { list: RankedModel[]; on: boolean }) => api("/api/ranking/models", { method: "PUT", json: { models: v.list.map((m) => ({ providerId: m.providerId, model: m.model })), enabled: v.on } }),
    onSuccess: done,
    onError,
  })

  const data = ranking.data
  const needle = q.trim().toLowerCase()
  const shown = (data?.models ?? []).filter(
    (m) =>
      (!needle || m.name.toLowerCase().includes(needle) || niceName(m.model).toLowerCase().includes(needle)) &&
      (!vision || m.vision) &&
      (!tools || m.tools) &&
      (!ctx || (m.contextWindow ?? 0) >= ctx),
  )
  const on = (data?.models ?? []).filter((m) => m.enabled && m.status === "ok").length
  const shownOn = shown.filter((m) => m.enabled).length
  const testing = !!data?.testing || asked
  const current = STRATEGIES.find((s) => s.id === data?.strategy)

  return (
    <>
      <PageHeader title="Models" description="Pick a routing strategy. In Manual mode the order stays as it is; the other strategies route by live score across reliability, speed and intelligence. Send the model name auto to use this list." />
      <GetStarted ready={on} />
      <Tabs value={kind} onValueChange={(v) => setKind(v as "chat" | Kind)} className="mb-4">
        <TabsList>
          <TabsTrigger value="chat">Chat models</TabsTrigger>
          {OTHER_KINDS.map((k) => (
            <TabsTrigger key={k.id} value={k.id}>
              {k.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {kind !== "chat" ? (
        <OtherModels kind={kind} />
      ) : data && data.models.length === 0 ? (
        <EmptyState title="No models yet" hint="Add a key and the models it unlocks appear here, ranked.">
          <Link to="/keys" className={buttonVariants()}>
            <KeyRound /> Add a key
          </Link>
        </EmptyState>
      ) : (
        <>
          <BudgetCard />

          <section className="mb-4 rounded-2xl border bg-card/60 p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">Routing strategy</h2>
              <span className="text-xs text-muted-foreground">{current?.weights}</span>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Tabs value={data?.strategy ?? "balanced"} onValueChange={(v) => setStrategy.mutate(v as RankStrategy)}>
                <TabsList>
                  {STRATEGIES.map((s) => (
                    <TabsTrigger key={s.id} value={s.id} disabled={setStrategy.isPending}>
                      {s.label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
              <Button className="ml-auto" variant="outline" size="sm" disabled={testing || testNow.isPending} onClick={() => testNow.mutate()} title="Test the models that have not been tested yet, then rank them again">
                {testing ? <Spinner className="animate-spin" /> : <FlaskConical />} {testing ? "Testing…" : "Test now"}
              </Button>
            </div>
            <p className="mt-3 text-sm text-muted-foreground">
              {current?.hint} <span className="tabular-nums">{on}</span> {on === 1 ? "model is" : "models are"} tested and ready.{testing && data?.step ? ` ${data.step}.` : ""} The order below is how requests are routed right now.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">Model name for your apps:</span>
              <Badge variant="outline" className="cursor-pointer font-mono" onClick={() => void copy("auto", "Copied auto")}>
                auto
              </Badge>
            </div>
          </section>

          <RouterPressure />

          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-72">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search models or providers…" className="pl-9" aria-label="Search models" />
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <Button variant={vision ? "default" : "outline"} size="sm" aria-pressed={vision} onClick={() => setVision(!vision)}>
                Vision
              </Button>
              <Button variant={tools ? "default" : "outline"} size="sm" aria-pressed={tools} onClick={() => setTools(!tools)}>
                Tools
              </Button>
              <Tabs value={String(ctx)} onValueChange={(v) => setCtx(Number(v))}>
                <TabsList>
                  {CONTEXT.map((c) => (
                    <TabsTrigger key={c.id} value={String(c.id)}>
                      {c.label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
              <div className="flex items-center rounded-lg border">
                <Button variant="ghost" size="sm" disabled={bulk.isPending || shown.length === shownOn} onClick={() => bulk.mutate({ list: shown.filter((m) => !m.enabled), on: true })}>
                  Enable all
                </Button>
                <Button variant="ghost" size="sm" disabled={bulk.isPending || shownOn === 0} onClick={() => bulk.mutate({ list: shown.filter((m) => m.enabled), on: false })}>
                  Disable all
                </Button>
              </div>
            </div>
          </div>
          <p className="mb-2 text-sm text-muted-foreground tabular-nums">
            {shownOn} of {shown.length} shown models are in the chain
          </p>

          <div className="overflow-hidden rounded-2xl border bg-card/60">
            <div className={cn("grid items-center gap-3 border-b px-4 py-3 text-xs font-medium text-muted-foreground", COLUMNS)} aria-hidden>
              <span className="text-right">#</span>
              <span>Model</span>
              <span className="flex items-center gap-1.5 max-md:hidden">
                <span className="size-2 rounded-full bg-emerald-500" /> Reliability
              </span>
              <span className="flex items-center gap-1.5 max-md:hidden">
                <span className="size-2 rounded-full bg-blue-500" /> Speed
              </span>
              <span className="flex items-center gap-1.5 max-md:hidden">
                <span className="size-2 rounded-full bg-violet-500" /> Intelligence
              </span>
              <span className="text-right max-md:hidden">Score</span>
              <span className="text-right">On</span>
            </div>
            <ul className="divide-y">
              {shown.map((m) => (
                <Row key={m.name} m={m} onToggle={(model, v) => toggle.mutate({ m: model, on: v })} />
              ))}
              {ranking.isSuccess && shown.length === 0 && <li className="px-4 py-10 text-center text-sm text-muted-foreground">No model matches these filters.</li>}
            </ul>
          </div>
        </>
      )}
    </>
  )
}
