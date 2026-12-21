import { useMutation, useQuery } from "@tanstack/react-query"
import { Link, useNavigate, useParams } from "@tanstack/react-router"
import { ChevronRight, Copy, FlaskConical, KeyRound, Search, TriangleAlert } from "lucide-react"
import { useEffect, useState } from "react"
import { copy, EmptyState, PageHeader } from "@/components/common"
import { ChainsCard } from "@/components/chains-card"
import { GroupsCard } from "@/components/groups-card"
import { DecisionTab, FusionTab, SearchTab } from "@/components/models-extras"
import { GetStarted } from "@/components/get-started"
import { Spinner } from "@/components/loader"
import { ModelTable } from "@/components/model-table"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { api, onError } from "@/lib/api"
import type { RankedModel, Ranking, RankStrategy, WorkingModel } from "@/lib/api-types"
import { modelKinds, type Kind } from "@/lib/model-kinds"
import { niceName } from "@/lib/model-name"
import { useAccounts, useInvalidate } from "@/lib/queries"
import { cn } from "@/lib/utils"

const STRATEGIES: { id: RankStrategy; label: string; hint: string; weights: string }[] = [
  { id: "balanced", label: "Balanced", hint: "Smart, quick and dependable, spread over your providers so one limit cannot stop you.", weights: "intelligence 40% · speed 25% · reliability 35%" },
  { id: "smartest", label: "Smartest", hint: "The strongest models first, even if they are slower.", weights: "intelligence 75% · speed 5% · reliability 20%" },
  { id: "fastest", label: "Fastest", hint: "The quickest answers first.", weights: "intelligence 10% · speed 75% · reliability 15%" },
  { id: "reliable", label: "Most reliable", hint: "The models that fail least, judged on your real requests.", weights: "intelligence 10% · speed 10% · reliability 80%" },
  { id: "custom", label: "Custom", hint: "Your own mix of reliability, speed and intelligence. Set the three numbers below.", weights: "your weights" },
  { id: "manual", label: "Manual", hint: "Keep the order the “auto” model has now. Switching models on or off does not reorder it.", weights: "order is yours" },
]

type Weights = { reliability: number; speed: number; intelligence: number }

/** Three numbers for the Custom strategy. They are used as shares of their total, so 2/1/1 and 50/25/25 mean the same. */
function CustomWeights({ onSaved }: { onSaved: () => void }) {
  const q = useQuery({ queryKey: ["routing-settings"], queryFn: () => api<{ settings: { customWeights: Weights } }>("/api/routing-settings") })
  const [w, setW] = useState<Record<keyof Weights, string>>({ reliability: "", speed: "", intelligence: "" })
  const saved = q.data?.settings.customWeights
  useEffect(() => {
    if (saved) setW({ reliability: String(Math.round(saved.reliability)), speed: String(Math.round(saved.speed)), intelligence: String(Math.round(saved.intelligence)) })
  }, [saved])
  const nums = [w.reliability, w.speed, w.intelligence].map(Number)
  const ok = nums.every((n) => Number.isFinite(n) && n >= 0) && nums.some((n) => n > 0) && w.reliability !== "" && w.speed !== "" && w.intelligence !== ""
  const total = nums.reduce((a, b) => a + b, 0)
  const save = useMutation({
    mutationFn: async () => {
      await api("/api/routing-settings", { method: "PUT", json: { customWeights: { reliability: nums[0], speed: nums[1], intelligence: nums[2] } } })
      await api("/api/ranking/strategy", { method: "PUT", json: { strategy: "custom" } }) // rank again with the new numbers
    },
    onSuccess: onSaved,
    onError,
  })
  return (
    <div className="mt-3 flex flex-wrap items-end gap-3">
      {(["reliability", "speed", "intelligence"] as const).map((k) => (
        <div key={k} className="grid gap-1">
          <Label htmlFor={`cw-${k}`} className="text-xs capitalize">
            {k}
            {ok && total > 0 ? ` · ${Math.round((Number(w[k]) / total) * 100)}%` : ""}
          </Label>
          <Input id={`cw-${k}`} type="number" min={0} max={100} value={w[k]} onChange={(e) => setW({ ...w, [k]: e.target.value })} className="w-24" />
        </div>
      ))}
      <Button size="sm" disabled={!ok || save.isPending} onClick={() => save.mutate()}>
        Save weights
      </Button>
    </div>
  )
}

const CONTEXT = [
  { id: 0, label: "Any context" },
  { id: 32_000, label: "32K+" },
  { id: 128_000, label: "128K+" },
  { id: 1_000_000, label: "1M+" },
]

type BudgetItem = { name: string; provider: string; limit: number; used: number }
type MonthlyRow = { providerId: number; provider: string; name: string; intelligence: number; enabled: boolean; budget: number; used: number }
type Budget = { windowHours: number; items: BudgetItem[]; unknown: number; limit: number; used: number; monthly?: { rows: MonthlyRow[]; unpublished: number; noQuota: MonthlyRow[] } }
/** One colour per provider, in the order the providers first appear, so a provider keeps its colour in the bar and in the list. */
const PALETTE = ["bg-violet-500", "bg-sky-500", "bg-emerald-500", "bg-amber-500", "bg-rose-500", "bg-teal-500", "bg-fuchsia-500", "bg-lime-500", "bg-orange-500", "bg-indigo-500"]
const compact = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}K` : String(n))

/** One budget: a bar for what is left, then each model or provider with its own used / limit. */
function BudgetPanel({ title, unit, items, limit, used, note }: { title: string; unit: string; items: BudgetItem[]; limit: number; used: number; note: string }) {
  const left = Math.max(0, limit - used)
  const pct = limit ? Math.min(100, (left / limit) * 100) : 0
  const shown = items.slice(0, 12)
  return (
    <section className="mb-4 border bg-card p-4 sm:p-5">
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

/** The monthly token budget, as freellmapi shows it: one bar for what is left of every model's allowance this month,
 *  then one flat legend, smartest first, with remaining / budget per model. Models with no published allowance are summarised below. */
function MonthlyTokenBar({ rows, noQuota }: { rows: MonthlyRow[]; noQuota: MonthlyRow[] }) {
  const [showAll, setShowAll] = useState(false)
  const [more, setMore] = useState(false)
  const colour = (providerId: number) => PALETTE[[...new Set(rows.map((r) => r.providerId))].indexOf(providerId) % PALETTE.length]
  const withLeft = rows.map((r) => ({ ...r, left: Math.max(0, r.budget - r.used) }))
  const listed = more ? withLeft : withLeft.slice(0, 9) // three rows of three
  const total = rows.reduce((n, r) => n + r.budget, 0)
  const remaining = withLeft.reduce((n, r) => n + r.left, 0)
  const used = total - remaining
  const pct = total > 0 ? (remaining / total) * 100 : 0
  return (
    <section className="mb-4 border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Monthly token budget</h2>
        <span className="text-sm text-muted-foreground tabular-nums">
          {total === 0 ? (
            "No published monthly token quota for these models yet"
          ) : (
            <>
              <strong className="text-foreground">{compact(remaining)}</strong> remaining · {Math.round(pct)}% of {compact(total)}
            </>
          )}
          {used > 0 && (
            <>
              {" · "}
              <span className="cursor-help underline decoration-dotted underline-offset-2" title="Tokens used this calendar month on the models counted above">
                {compact(used)} used
              </span>
            </>
          )}
        </span>
      </div>
      <div className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="Monthly token budget: tokens remaining">
        {withLeft.map((r) => (
          <div
            key={`${r.providerId}:${r.name}`}
            title={`${r.name} (${r.provider}): ${compact(r.left)} remaining, ${compact(r.used)} used`}
            className={cn("h-full first:rounded-l-full last:rounded-r-full", colour(r.providerId))}
            style={{ width: total > 0 ? `${(r.left / total) * 100}%` : "0%" }}
          />
        ))}
        {used > 0 && <div className="h-full bg-muted-foreground/30" title={`${compact(used)} used`} style={{ width: `${(used / total) * 100}%` }} />}
      </div>
      <ul className="mt-4 grid gap-x-8 gap-y-1.5 text-sm sm:grid-cols-2 lg:grid-cols-3">
        {listed.map((r) => (
          <li key={`${r.providerId}:${r.name}`} className={cn("flex items-center gap-2", !r.enabled && "opacity-60")} title={`${r.provider} · ${r.name}${r.enabled ? "" : " (off)"}`}>
            <span className={cn("size-2 shrink-0 rounded-sm", r.used >= r.budget ? "bg-red-500" : colour(r.providerId))} />
            <span className="min-w-0 flex-1 truncate">{r.name.includes("/") ? niceName(r.name) : r.name}</span>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {compact(r.left)} / {compact(r.budget)}
            </span>
          </li>
        ))}
      </ul>
      {withLeft.length > 9 && (
        <Button variant="ghost" size="sm" className="-ml-2 mt-1 h-7 text-xs text-muted-foreground" onClick={() => setMore((v) => !v)} aria-expanded={more}>
          {more ? "Show fewer" : `Show all ${withLeft.length}`}
        </Button>
      )}
      {noQuota.length > 0 && (
        <div className="mt-3">
          <Button variant="ghost" size="sm" className="-ml-2 h-7 text-xs text-muted-foreground" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
            {showAll ? "Hide" : "Show"} {noQuota.length} models with no published quota
          </Button>
          {showAll && (
            <ul className="mt-2 grid max-h-72 gap-x-8 gap-y-1.5 overflow-y-auto text-sm sm:grid-cols-2 lg:grid-cols-3">
              {noQuota.map((r) => (
                <li key={`${r.providerId}:${r.name}`} className={cn("flex items-center gap-2", !r.enabled && "opacity-60")} title={`${r.provider} · ${r.name}${r.enabled ? "" : " (off)"}`}>
                  <span className="size-2 shrink-0 rounded-sm bg-muted-foreground/40" />
                  <span className="min-w-0 flex-1 truncate">{r.name.includes("/") ? niceName(r.name) : r.name}</span>
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">{r.used > 0 ? `${compact(r.used)} used` : "no limit known"}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}

/** What the free plans allow, against what has been used: per month in tokens, and per day. Only known limits are counted. */
function BudgetCard() {
  const budget = useQuery({ queryKey: ["ranking-budget"], queryFn: () => api<Budget>("/api/ranking/budget"), refetchInterval: 30_000 })
  const b = budget.data
  if (budget.isError) return null
  if (!b) return null
  const monthlyRows = b.monthly?.rows ?? []
  if (monthlyRows.length === 0 && (b.monthly?.noQuota.length ?? 0) === 0 && b.items.length === 0)
    return (
      <section className="mb-4 border bg-card p-4 sm:p-5">
        <h2 className="font-semibold">Token budget</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          None of the models that are switched on has a published free-plan limit yet{b.unknown > 0 ? ` (${b.unknown} models checked)` : ""}. When one does, its daily or monthly budget appears here.
        </p>
      </section>
    )
  return (
    <>
      {b.monthly && (monthlyRows.length > 0 || b.monthly.noQuota.length > 0) && <MonthlyTokenBar rows={monthlyRows} noQuota={b.monthly.noQuota} />}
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

const TABS = [
  { id: "chat", label: "Chat" },
  { id: "image", label: "Image" },
  { id: "video", label: "Video" },
  { id: "audio", label: "Audio" },
  { id: "embedding", label: "Embeddings" },
  { id: "decision", label: "Decision" },
  { id: "search", label: "Search" },
  { id: "fusion", label: "Fusion" },
]

/** Models that are not chat models: listed by kind, not ranked (a request names the model it wants). */
function OtherModels({ kind }: { kind: Kind }) {
  const all = useQuery({ queryKey: ["working-models"], queryFn: () => api<WorkingModel[]>("/api/models/working") })
  const list = (all.data ?? []).filter((m) => modelKinds(m.model).includes(kind))
  return list.length === 0 ? (
    <EmptyState title={`No ${kind} models`} hint="None of your keys offers a model of this kind yet." />
  ) : (
    <ul className="divide-y overflow-hidden border bg-card">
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
    <div className="mb-4 border bg-card">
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
  const navigate = useNavigate()
  const param = useParams({ strict: false }) as { kind?: string }
  const tab = TABS.some((t) => t.id === param.kind) ? (param.kind as string) : "chat"
  const kind = tab as "chat" | Kind
  const [view, setView] = useState<"ranking" | "capacity" | "routing">("ranking")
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
  // Manual order: move one model to where another sits, in the full list (not only the filtered rows), then save the whole order
  const reorder = useMutation({
    mutationFn: (list: RankedModel[]) => api("/api/ranking/order", { method: "PUT", json: { models: list.map((m) => ({ providerId: m.providerId, model: m.model })) } }),
    onSuccess: done,
    onError,
  })
  const moveModel = (from: RankedModel, to: RankedModel) => {
    const next = [...(ranking.data?.models ?? [])]
    const i = next.findIndex((m) => m.name === from.name)
    const j = next.findIndex((m) => m.name === to.name)
    if (i < 0 || j < 0) return
    const [item] = next.splice(i, 1)
    next.splice(j, 0, item!)
    reorder.mutate(next)
  }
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
      <PageHeader title="Models" description="Every model your keys unlock, ranked. Choose how requests are routed, watch capacity, and build your own chains and groups. Send the model name auto to use the ranking." />
      <GetStarted ready={on} />
      <Tabs value={tab} onValueChange={(v) => void navigate({ to: "/models/$kind", params: { kind: String(v) } })} className="mb-4">
        <TabsList>
          {TABS.map((t) => (
            <TabsTrigger key={t.id} value={t.id}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {tab === "decision" ? (
        <DecisionTab models={data?.models ?? []} />
      ) : tab === "fusion" ? (
        <FusionTab models={data?.models ?? []} />
      ) : tab === "search" ? (
        <SearchTab />
      ) : kind !== "chat" ? (
        <OtherModels kind={kind} />
      ) : data && data.models.length === 0 ? (
        <EmptyState title="No models yet" hint="Add a key and the models it unlocks appear here, ranked.">
          <Link to="/keys" className={buttonVariants()}>
            <KeyRound /> Add a key
          </Link>
        </EmptyState>
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 divide-x divide-y border bg-card sm:grid-cols-4 sm:divide-y-0">
            <div className="p-4">
              <div className="text-xs text-muted-foreground">Ready to serve</div>
              <div className="mt-1 text-2xl font-semibold tabular-nums">{on}</div>
              <div className="text-xs text-muted-foreground">tested and switched on</div>
            </div>
            <div className="p-4">
              <div className="text-xs text-muted-foreground">All models</div>
              <div className="mt-1 text-2xl font-semibold tabular-nums">{data?.models.length ?? 0}</div>
              <div className="text-xs text-muted-foreground">from your keys</div>
            </div>
            <div className="p-4">
              <div className="text-xs text-muted-foreground">Routing</div>
              <div className="mt-1 text-2xl font-semibold">{current?.label ?? "Balanced"}</div>
              <div className="text-xs text-muted-foreground">{current?.weights}</div>
            </div>
            <div className="p-4">
              <div className="text-xs text-muted-foreground">Name for your apps</div>
              <Badge variant="outline" className="mt-1.5 cursor-pointer font-mono text-base" onClick={() => void copy("auto", "Copied auto")}>
                auto <Copy className="size-3" />
              </Badge>
              <div className="mt-1 text-xs text-muted-foreground">click to copy</div>
            </div>
          </div>
          <Tabs value={view} onValueChange={(v) => setView(v as typeof view)} className="mb-4">
            <TabsList>
              <TabsTrigger value="ranking">Ranking</TabsTrigger>
              <TabsTrigger value="capacity">Capacity</TabsTrigger>
              <TabsTrigger value="routing">Chains and groups</TabsTrigger>
            </TabsList>
          </Tabs>
          {view === "capacity" && (
            <>
              <BudgetCard />
              <RouterPressure />
            </>
          )}
          {view === "routing" && (
            <>
              <ChainsCard ranked={data?.models ?? []} />
              <GroupsCard ranked={data?.models ?? []} />
            </>
          )}
          {view === "ranking" && (
            <>
          <section className="mb-4 border bg-card p-4 sm:p-5">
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
            {data?.strategy === "custom" && <CustomWeights onSaved={done} />}
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">Model name for your apps:</span>
              <Badge variant="outline" className="cursor-pointer font-mono" onClick={() => void copy("auto", "Copied auto")}>
                auto
              </Badge>
            </div>
          </section>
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
              <div className="flex items-center border">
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

          <ModelTable models={shown} loaded={ranking.isSuccess} onToggle={(model, v) => toggle.mutate({ m: model, on: v })} onMove={data?.strategy === "manual" && !reorder.isPending ? moveModel : undefined} />
            </>
          )}
        </>
      )}
    </>
  )
}
