import { GatewayLoader } from "@/components/loader"
import { SectionTabs } from "@/components/section-tabs"
import { Stagger } from "@/components/motion"
import { useMemo, useState } from "react"
import { Link } from "@tanstack/react-router"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CircleCheck, Copy, FlaskConical, Gauge, PowerOff, RefreshCw, Search, X } from "lucide-react"
import { toast } from "sonner"
import { api, fmtCompact, onError } from "@/lib/api"
import type { WorkingModel } from "@/lib/api-types"
import { useWorkingModels } from "@/lib/queries"
import { KIND_LABEL, KIND_ORDER, modelKinds, type Kind } from "@/lib/model-kinds"
import { copy, EmptyState, PageHeader } from "@/components/common"
import { KIND_ICON, KindBadges } from "@/components/kind-badges"
import { ProviderLogo } from "@/components/provider-logo"
import { SearchPicker, type PickerOption } from "@/components/search-picker"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

const PAGE = 100

/** "10 requests/min · 100/day · 8K tokens/min" from what the provider publishes. */
function limitText(l: NonNullable<WorkingModel["limits"]>) {
  return [l.rpm != null && `${l.rpm}/min`, l.rpd != null && `${l.rpd}/day`, l.tpm != null && `${fmtCompact(l.tpm)} tokens/min`, l.tpd != null && `${fmtCompact(l.tpd)} tokens/day`].filter(Boolean).join(" · ")
}
type CatalogInfo = { version: number; updated: string; providers: number }
type CatalogUpdate = { ok: boolean; changed: boolean; message: string; info: CatalogInfo }

/** What providers publish about their free tiers. Updating it fetches one small file, and only when pressed. */
function CatalogBar() {
  const qc = useQueryClient()
  const info = useQuery({ queryKey: ["free-limits"], queryFn: () => api<CatalogInfo>("/api/free-limits") })
  const update = useMutation({
    mutationFn: () => api<CatalogUpdate>("/api/free-limits/update", { method: "POST" }),
    onSuccess: (r) => {
      qc.setQueryData(["free-limits"], r.info)
      if (r.changed) void qc.invalidateQueries({ queryKey: ["working-models"] })
      if (r.ok) toast.success(r.message)
      else toast.error(r.message)
    },
    onError,
  })
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border bg-muted/30 px-3 py-2 text-sm">
      <Gauge className="size-4 text-primary" aria-hidden />
      <span className="min-w-0 flex-1 text-muted-foreground">
        Free-tier limits below are the ones providers publish, each linked to its source{info.data ? ` (catalog of ${info.data.updated}, ${info.data.providers} providers)` : ""}. Models without a limit shown are learned from their answers.
      </span>
      <Button size="sm" variant="outline" disabled={update.isPending} onClick={() => update.mutate()} title="Downloads the newest catalog from the project's repository. Nothing about you is sent.">
        <RefreshCw className={update.isPending ? "animate-spin" : ""} /> Update catalog
      </Button>
    </div>
  )
}

function Chip({ active, onClick, label, count, icon: Icon }: { active: boolean; onClick: () => void; label: string; count: number; icon?: React.ComponentType<{ className?: string }> }) {
  return (
    <Button type="button" size="sm" variant={active ? "default" : "outline"} aria-pressed={active} onClick={onClick} className={cn("rounded-full", !active && count === 0 && "opacity-50")}>
      {Icon && <Icon />}
      {label} <span className="tabular-nums opacity-90">{count}</span>
    </Button>
  )
}

/** Every model the gateway can serve right now, across all providers: switched on and not failing. */
export function ModelsPage() {
  const qc = useQueryClient()
  const list = useWorkingModels()
  const [q, setQ] = useState("")
  const [status, setStatus] = useState<"all" | "ok" | "untested">("all")
  const [price, setPrice] = useState<"all" | "free" | "paid">("all")
  const [kind, setKind] = useState<Kind | "all">("all")
  const [provider, setProvider] = useState("all")
  const [limit, setLimit] = useState(PAGE)

  const all = list.data ?? []
  const needle = q.trim().toLowerCase()
  const base = useMemo(() => all.filter((m) => (provider === "all" || String(m.providerId) === provider) && (!needle || m.name.toLowerCase().includes(needle))), [all, provider, needle])
  const pass = (m: WorkingModel, skip?: "status" | "price" | "kind") =>
    (skip === "status" || status === "all" || m.status === status) && (skip === "price" || price === "all" || (price === "free") === m.free) && (skip === "kind" || kind === "all" || modelKinds(m.model).includes(kind))
  const shown = base.filter((m) => pass(m))
  const count = (f: (m: WorkingModel) => boolean, skip: "status" | "price" | "kind") => base.filter((m) => pass(m, skip) && f(m)).length

  const providers = useMemo(() => {
    const seen = new Map<number, { name: string; n: number }>()
    for (const m of all) seen.set(m.providerId, { name: m.providerName, n: (seen.get(m.providerId)?.n ?? 0) + 1 })
    return [...seen.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name))
  }, [all])
  const providerOptions: PickerOption[] = [{ value: "all", label: "All providers", hint: `${all.length} models` }, ...providers.map(([id, p]) => ({ value: String(id), label: p.name, hint: `${p.n} model${p.n === 1 ? "" : "s"}`, logo: p.name }))]

  const off = useMutation({
    mutationFn: async (m: WorkingModel) => {
      for (const id of m.accountIds) await api(`/api/accounts/${id}/models`, { method: "PATCH", json: { models: [m.model], enabled: false } })
    },
    onSuccess: (_, m) => {
      toast.success(`${m.name} switched off`)
      void qc.invalidateQueries({ queryKey: ["working-models"] })
      void qc.invalidateQueries({ queryKey: ["models"] })
      void qc.invalidateQueries({ queryKey: ["account-models"] })
    },
    onError,
  })

  const tested = all.filter((m) => m.status === "ok").length
  const filtered = status !== "all" || price !== "all" || kind !== "all" || provider !== "all" || !!q
  const reset = () => {
    setStatus("all")
    setPrice("all")
    setKind("all")
    setProvider("all")
    setQ("")
    setLimit(PAGE)
  }

  return (
    <>
      <SectionTabs section="providers" />
      <PageHeader title="Models" description="Every model the gateway can serve right now: switched on, not failing, and allowed by its account's free/paid setting. Call one as Provider/model.">
        <Button variant="outline" disabled={list.isFetching} onClick={() => void list.refetch()}>
          <RefreshCw className={list.isFetching ? "animate-spin" : ""} /> Refresh
        </Button>
      </PageHeader>

      {list.isPending ? (
        <GatewayLoader />
      ) : all.length === 0 ? (
        <EmptyState title="No working models yet" hint="Connect a provider and switch some models on. Models that fail a test are left out.">
          <Link to="/providers" className={buttonVariants({ variant: "outline" })}>
            Browse providers
          </Link>
        </EmptyState>
      ) : (
        <>
          <CatalogBar />
          <Stagger each className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { label: "Working models", value: all.length },
              { label: "Tested OK", value: tested },
              { label: "Not tested yet", value: all.length - tested },
              { label: "Free models", value: all.filter((m) => m.free).length },
            ].map((s) => (
              <Card key={s.label} size="sm">
                <CardContent>
                  <div className="text-2xl font-semibold tabular-nums">{s.value}</div>
                  <div className="text-xs text-muted-foreground">{s.label}</div>
                </CardContent>
              </Card>
            ))}
          </Stagger>

          <div className="mb-4 flex flex-col gap-3 border-b bg-background/90 pb-4 backdrop-blur lg:sticky lg:top-0 lg:z-20">
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input aria-label="Search models" placeholder={`Search ${all.length} models`} className="h-9 pl-9" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE) }} />
              </div>
              <div className="sm:w-64">
                <SearchPicker options={providerOptions} value={provider} onChange={(v) => { setProvider(v); setLimit(PAGE) }} title="Provider" description="Show models from one provider" />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Chip active={status === "all"} onClick={() => setStatus("all")} label="Any status" count={count(() => true, "status")} />
              <Chip active={status === "ok"} onClick={() => setStatus("ok")} icon={CircleCheck} label="Tested OK" count={count((m) => m.status === "ok", "status")} />
              <Chip active={status === "untested"} onClick={() => setStatus("untested")} icon={FlaskConical} label="Not tested" count={count((m) => m.status === "untested", "status")} />
              <span className="mx-1 h-5 w-px bg-border" />
              <Chip active={price === "all"} onClick={() => setPrice("all")} label="Free + paid" count={count(() => true, "price")} />
              <Chip active={price === "free"} onClick={() => setPrice("free")} label="Free" count={count((m) => m.free, "price")} />
              <Chip active={price === "paid"} onClick={() => setPrice("paid")} label="Paid" count={count((m) => !m.free, "price")} />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Chip active={kind === "all"} onClick={() => setKind("all")} label="All kinds" count={count(() => true, "kind")} />
              {KIND_ORDER.map((k) => ({ k, n: count((m) => modelKinds(m.model).includes(k), "kind") }))
                .filter(({ k, n }) => n > 0 || kind === k)
                .map(({ k, n }) => (
                  <Chip key={k} active={kind === k} onClick={() => setKind(k)} icon={KIND_ICON[k]} label={KIND_LABEL[k]} count={n} />
                ))}
              <span className="ml-auto flex items-center gap-3 text-sm text-muted-foreground">
                <span className="tabular-nums">{shown.length} shown</span>
                {filtered && (
                  <Button variant="ghost" size="sm" onClick={reset}>
                    <X /> Clear filters
                  </Button>
                )}
              </span>
            </div>
          </div>

          {shown.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">No models match these filters.</p>
          ) : (
            <Card>
              <CardContent className="px-0">
                <ul className="divide-y">
                  {shown.slice(0, limit).map((m) => (
                    <li key={`${m.providerId}:${m.model}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
                      <Link to="/providers/$id" params={{ id: String(m.providerId) }} className="flex w-40 shrink-0 items-center gap-2 text-sm font-medium hover:underline" title={`Open ${m.providerName}`}>
                        <ProviderLogo name={m.providerName} className="size-6" />
                        <span className="truncate">{m.providerName}</span>
                      </Link>
                      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <code className="min-w-0 truncate text-xs" title={m.name}>
                          {m.model}
                        </code>
                        <Badge variant={m.free ? "secondary" : "outline"}>{m.free ? "Free" : "Paid"}</Badge>
                        <KindBadges id={m.model} className="hidden md:flex" />
                        {m.contextWindow != null && m.contextWindow > 0 && <Badge variant="outline">{fmtCompact(m.contextWindow)} context</Badge>}
                        {m.limits && (
                          <a href={m.limits.source} target="_blank" rel="noreferrer" title={`${m.limits.scope === "account" ? "Limit for the whole account. " : ""}Published by the provider, checked ${m.limits.checked}. Open the source.`}>
                            <Badge variant="secondary" className="gap-1">
                              <Gauge className="size-3" /> {limitText(m.limits)}
                            </Badge>
                          </a>
                        )}
                      </span>
                      {m.accounts > 1 && <span className="text-xs text-muted-foreground">{m.accounts} accounts</span>}
                      <span className={cn("flex w-24 items-center gap-1 text-xs", m.status === "ok" ? "text-muted-foreground" : "text-amber-700 dark:text-amber-400")} title={m.testedAt ? `Tested ${new Date(m.testedAt).toLocaleString()}` : "Switched on, but not tested yet"}>
                        {m.status === "ok" ? <CircleCheck className="size-3.5" /> : <FlaskConical className="size-3.5" />}
                        {m.status === "ok" ? `OK${m.testMs ? ` · ${m.testMs} ms` : ""}` : "Untested"}
                      </span>
                      <Button variant="ghost" size="icon-sm" aria-label={`Copy ${m.name}`} title={`Copy ${m.name}`} onClick={() => copy(m.name, "Model name copied")}>
                        <Copy />
                      </Button>
                      <Button variant="ghost" size="icon-sm" aria-label={`Switch off ${m.name}`} title="Switch this model off" disabled={off.isPending} onClick={() => off.mutate(m)}>
                        <PowerOff />
                      </Button>
                    </li>
                  ))}
                </ul>
                {shown.length > limit && (
                  <div className="flex justify-center border-t p-3">
                    <Button variant="outline" onClick={() => setLimit((l) => l + PAGE)}>
                      Show {Math.min(PAGE, shown.length - limit)} more ({shown.length - limit} left)
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </>
      )}
    </>
  )
}
