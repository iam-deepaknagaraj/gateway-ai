import { useMutation, useQuery } from "@tanstack/react-query"
import { Link, useSearch } from "@tanstack/react-router"
import { ArrowLeft, TriangleAlert } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { EmptyState, PageHeader } from "@/components/common"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { api, onError } from "@/lib/api"
import type { RankedModel } from "@/lib/api-types"
import { ctxLabel, niceName } from "@/lib/model-name"
import { useInvalidate } from "@/lib/queries"
import { cn } from "@/lib/utils"

type Counts = { rpm: number; rpd: number; tpm: number; tpd: number }
type Limits = { rpm: number | null; rpd: number | null; tpm: number | null; tpd: number | null }
type Detail = {
  model: RankedModel
  limits: Limits
  limitsSource: string | null
  keys: { accountId: number; label: string; enabled: boolean; rpm: number | null; rpd: number | null; used: Counts; resting: { until: string; source: string; wholeKey: boolean } | null }[]
  week: { requests: number; successRate: number | null; avgLatencyMs: number; avgTtftMs: number; tokensIn: number; tokensOut: number }
}

const WINDOWS: { id: keyof Counts; label: string }[] = [
  { id: "rpm", label: "Requests / minute" },
  { id: "rpd", label: "Requests / day" },
  { id: "tpm", label: "Tokens / minute" },
  { id: "tpd", label: "Tokens / day" },
]
const REASON: Record<string, string> = { heuristic: "after an error", authoritative: "the provider said when", credit: "out of credit", tier: "needs a paid plan" }

/** Limits the owner sets for one key (all its models): a request count per minute and per day. Empty means no limit of your own. */
function KeyLimits({ id, rpm, rpd, onSaved }: { id: number; rpm: number | null; rpd: number | null; onSaved: () => void }) {
  const [a, setA] = useState(rpm?.toString() ?? "")
  const [b, setB] = useState(rpd?.toString() ?? "")
  const save = useMutation({
    mutationFn: () => api(`/api/accounts/${id}`, { method: "PATCH", json: { rpm: a.trim() ? Number(a) : null, rpd: b.trim() ? Number(b) : null } }),
    onSuccess: () => {
      toast.success("Key limits saved")
      onSaved()
    },
    onError,
  })
  const bad = [a, b].some((v) => v.trim() && !(Number.isInteger(Number(v)) && Number(v) > 0))
  return (
    <div className="mt-3 flex flex-wrap items-end gap-3 border-t pt-3">
      <div className="grid gap-1">
        <Label htmlFor={`rpm-${id}`} className="text-xs text-muted-foreground">
          Your limit: requests / minute
        </Label>
        <Input id={`rpm-${id}`} inputMode="numeric" className="h-8 w-32" placeholder="none" value={a} onChange={(e) => setA(e.target.value)} />
      </div>
      <div className="grid gap-1">
        <Label htmlFor={`rpd-${id}`} className="text-xs text-muted-foreground">
          Your limit: requests / day
        </Label>
        <Input id={`rpd-${id}`} inputMode="numeric" className="h-8 w-32" placeholder="none" value={b} onChange={(e) => setB(e.target.value)} />
      </div>
      <Button size="sm" variant="outline" disabled={bad || save.isPending || (a === (rpm?.toString() ?? "") && b === (rpd?.toString() ?? ""))} onClick={() => save.mutate()}>
        Save
      </Button>
      <span className="text-xs text-muted-foreground">Applies to every model on this key.</span>
    </div>
  )
}

function Bar({ used, limit, label }: { used: number; limit: number | null; label: string }) {
  const pct = limit ? Math.min(100, (used / limit) * 100) : 0
  return (
    <div className="grid gap-1">
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>{label}</span>
        <span className="tabular-nums">{limit ? `${used.toLocaleString()} / ${limit.toLocaleString()}` : `${used.toLocaleString()} · no limit known`}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={label} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
        <div className={cn("h-full rounded-full", pct >= 100 ? "bg-red-500" : pct >= 80 ? "bg-amber-500" : "bg-violet-500")} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

/** One model in detail: its limits and use per key, what is resting, and the last 7 days. */
export function ModelDetailPage() {
  const { providerId, model } = useSearch({ strict: false }) as { providerId?: string; model?: string }
  const invalidate = useInvalidate()
  const q = useQuery({
    queryKey: ["model-detail", providerId, model],
    queryFn: () => api<Detail>(`/api/models/detail?providerId=${encodeURIComponent(providerId ?? "")}&model=${encodeURIComponent(model ?? "")}`),
    enabled: !!providerId && !!model,
    refetchInterval: 10_000,
  })
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api("/api/ranking/model", { method: "PUT", json: { providerId: Number(providerId), model, enabled } }),
    onSuccess: () => invalidate("model-detail", "ranking", "routes", "models", "working-models"),
    onError,
  })
  const back = (
    <Link to="/models/$kind" params={{ kind: "chat" }} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft className="size-4" /> All models
    </Link>
  )
  if (!providerId || !model || q.isError) return <>{back}<EmptyState title="No such model" hint="It may have been removed along with its key." /></>
  const d = q.data
  if (!d) return back
  const m = d.model
  return (
    <>
      {back}
      <PageHeader title={niceName(m.model)} description={`${m.providerName} · send as ${m.name}`}>
        <Label className="gap-2 text-sm">
          <Switch checked={m.enabled} onCheckedChange={(v) => toggle.mutate(v)} aria-label={`Use ${m.name}`} /> {m.enabled ? "In the chain" : "Off"}
        </Label>
      </PageHeader>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <ProviderLogo name={m.providerName} className="size-8" />
        {m.free && <Badge variant="secondary">Free</Badge>}
        {m.enabled && <Badge variant="outline">Rank {m.rank}</Badge>}
        {m.contextWindow ? <Badge variant="outline">{ctxLabel(m.contextWindow)} context</Badge> : null}
        {m.tools && <Badge variant="secondary">Tools</Badge>}
        {m.vision && <Badge variant="secondary">Vision</Badge>}
        {m.status === "untested" && <Badge variant="outline">Not tested yet</Badge>}
      </div>
      {m.notes?.length ? (
        <ul className="mb-4 grid gap-2 rounded-2xl border border-amber-500/40 bg-amber-500/5 p-4 text-sm">
          {m.notes.map((n) => (
            <li key={n} className="flex gap-2">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-500" /> {n}
            </li>
          ))}
        </ul>
      ) : null}
      <section className="mb-4 grid gap-4 border bg-card p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-4">
        {[
          ["Requests (7 days)", String(d.week.requests)],
          ["Success rate", d.week.successRate == null ? "no requests yet" : `${d.week.successRate}%`],
          ["Average latency", d.week.requests ? `${d.week.avgLatencyMs} ms` : "–"],
          ["Tokens in / out", `${d.week.tokensIn.toLocaleString()} / ${d.week.tokensOut.toLocaleString()}`],
        ].map(([k, v]) => (
          <div key={k}>
            <div className="text-xs text-muted-foreground">{k}</div>
            <div className="text-lg font-semibold tabular-nums">{v}</div>
          </div>
        ))}
      </section>
      <section className="border bg-card p-4 sm:p-5">
        <h2 className="font-semibold">Keys and limits</h2>
        <p className="mb-3 text-sm text-muted-foreground">
          {d.limitsSource ? (
            <>
              Limits from{" "}
              {/^https?:\/\//.test(d.limitsSource) ? (
                <a href={d.limitsSource} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                  {new URL(d.limitsSource).hostname}
                </a>
              ) : (
                d.limitsSource
              )}
              .
            </>
          ) : (
            "No published limit is known for this model."
          )}{" "}
          Use is counted from this gateway only.
        </p>
        {d.keys.length === 0 && <p className="text-sm text-muted-foreground">No key for this provider.</p>}
        <ul className="grid gap-4">
          {d.keys.map((k) => (
            <li key={k.accountId} className={cn("rounded-xl border p-3", !k.enabled && "opacity-60")}>
              <div className="mb-2 flex flex-wrap items-center gap-2 text-sm font-medium">
                {k.label}
                {!k.enabled && <Badge variant="outline">Off</Badge>}
                {k.resting && (
                  <Badge variant="outline" className="text-amber-600 dark:text-amber-400">
                    {k.resting.wholeKey ? "Whole key resting" : "Resting"} until {new Date(k.resting.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} ({REASON[k.resting.source] ?? k.resting.source})
                  </Badge>
                )}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {WINDOWS.map((w) => (
                  <Bar key={w.id} label={w.label} used={k.used[w.id]} limit={d.limits[w.id]} />
                ))}
              </div>
              <KeyLimits key={`${k.accountId}-${k.rpm}-${k.rpd}`} id={k.accountId} rpm={k.rpm} rpd={k.rpd} onSaved={() => invalidate("model-detail", "accounts")} />
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}
