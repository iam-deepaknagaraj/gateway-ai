import { useMutation, useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { FlaskConical, KeyRound, Search } from "lucide-react"
import { useState } from "react"
import { copy, EmptyState, PageHeader } from "@/components/common"
import { GetStarted } from "@/components/get-started"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Spinner } from "@/components/loader"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { api, onError } from "@/lib/api"
import type { RankedModel, Ranking, RankStrategy } from "@/lib/api-types"
import { useInvalidate } from "@/lib/queries"
import { cn } from "@/lib/utils"

const STRATEGIES: { id: RankStrategy; label: string; hint: string }[] = [
  { id: "balanced", label: "Balanced", hint: "Smart, quick and dependable, spread over your providers so one limit cannot stop you." },
  { id: "smartest", label: "Smartest", hint: "The strongest models first, even if they are slower." },
  { id: "fastest", label: "Fastest", hint: "The quickest answers first." },
  { id: "reliable", label: "Most reliable", hint: "The models that fail least, judged on your real requests." },
  { id: "manual", label: "Manual", hint: "Keep the order the “auto” route has now. Switching models on or off does not reorder it." },
]

function Meter({ value, label }: { value: number; label: string }) {
  return (
    <div className="w-16 max-sm:hidden" title={`${label}: ${value} out of 100`}>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary/70" style={{ width: `${value}%` }} />
      </div>
      <span className="sr-only">
        {label} {value}
      </span>
    </div>
  )
}

function Row({ m, onToggle }: { m: RankedModel; onToggle: (m: RankedModel, on: boolean) => void }) {
  return (
    <li className={cn("flex items-center gap-3 px-3 py-2.5", !m.enabled && "opacity-55")}>
      <span className="w-6 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{m.enabled ? m.rank : "–"}</span>
      <ProviderLogo name={m.providerName} className="size-8" />
      <div className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium" title={m.name}>
          {m.model}
        </span>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {m.providerName}
          {m.free && <Badge variant="secondary">Free</Badge>}
          {m.status === "untested" && <Badge variant="outline">Not tested yet</Badge>}
        </span>
      </div>
      <Meter value={m.intelligence} label="Intelligence" />
      <Meter value={m.speed} label="Speed" />
      <Meter value={m.reliability} label="Reliability" />
      <span className="w-9 shrink-0 text-right text-sm font-semibold tabular-nums" title="Overall score for the chosen order">
        {m.score}
      </span>
      <Switch checked={m.enabled} onCheckedChange={(v) => onToggle(m, v)} aria-label={`Use ${m.name}`} />
    </li>
  )
}

/** One ranked list of everything that works. The “auto” model uses it from the top down. */
export function ModelsPage() {
  const invalidate = useInvalidate()
  const [q, setQ] = useState("")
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

  const data = ranking.data
  const needle = q.trim().toLowerCase()
  const shown = (data?.models ?? []).filter((m) => !needle || m.name.toLowerCase().includes(needle))
  const on = (data?.models ?? []).filter((m) => m.enabled && m.status === "ok").length
  const testing = !!data?.testing || asked
  const current = STRATEGIES.find((s) => s.id === data?.strategy)

  return (
    <>
      <PageHeader title="Models" description="Everything your keys can run, best first. Send the model name auto and the gateway uses this list from the top, moving down when one is busy or fails." />
      <GetStarted ready={on} />
      {data && data.models.length === 0 ? (
        <EmptyState title="No models yet" hint="Add a key and the models it unlocks appear here, ranked.">
          <Link to="/keys" className={buttonVariants()}>
            <KeyRound /> Add a key
          </Link>
        </EmptyState>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <Tabs value={data?.strategy ?? "balanced"} onValueChange={(v) => setStrategy.mutate(v as RankStrategy)}>
              <TabsList>
                {STRATEGIES.map((s) => (
                  <TabsTrigger key={s.id} value={s.id} disabled={setStrategy.isPending}>
                    {s.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <Button variant="outline" size="sm" disabled={testing || testNow.isPending} onClick={() => testNow.mutate()} title="Test the models that have not been tested yet, then rank them again">
              {testing ? <Spinner className="animate-spin" /> : <FlaskConical />} {testing ? "Testing…" : "Test now"}
            </Button>
            <div className="relative ml-auto w-full sm:w-64">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search models" className="pl-9" aria-label="Search models" />
            </div>
          </div>
          <p className="mb-3 text-sm text-muted-foreground">
            {current?.hint} <span className="tabular-nums">{on}</span> {on === 1 ? "model is" : "models are"} ready to use.{" "}

          </p>
          <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">Model name for your apps:</span>
            <Badge variant="outline" className="cursor-pointer font-mono" onClick={() => void copy("auto", "Copied auto")}>
              auto
            </Badge>
          </div>
          <div className="flex items-center gap-3 px-3 pb-1 text-[11px] tracking-wide text-muted-foreground uppercase max-sm:hidden" aria-hidden>
            <span className="w-6" />
            <span className="size-8" />
            <span className="flex-1">Model</span>
            <span className="w-16">Smart</span>
            <span className="w-16">Speed</span>
            <span className="w-16">Reliable</span>
            <span className="w-9 text-right">Score</span>
            <span className="w-8" />
          </div>
          <ul className="divide-y overflow-hidden rounded-xl border bg-card/60">
            {shown.map((m) => (
              <Row key={m.name} m={m} onToggle={(model, v) => toggle.mutate({ m: model, on: v })} />
            ))}
            {ranking.isSuccess && shown.length === 0 && <li className="px-3 py-8 text-center text-sm text-muted-foreground">No model matches “{q}”.</li>}
          </ul>
        </>
      )}
    </>
  )
}
