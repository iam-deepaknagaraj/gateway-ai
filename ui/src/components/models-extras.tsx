import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { X } from "lucide-react"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { copy, EmptyState } from "@/components/common"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { api } from "@/lib/api"
import type { RankedModel } from "@/lib/api-types"
import { niceName } from "@/lib/model-name"

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : "Could not save")

function ModelPick({ id, models, value, onChange, none }: { id: string; models: RankedModel[]; value: string | null; onChange: (v: string | null) => void; none: string }) {
  const items = [{ value: "", label: none }, ...models.map((m) => ({ value: m.name, label: `${niceName(m.model)} · ${m.providerName}` }))]
  return (
    <Select items={items} value={value ?? ""} onValueChange={(v) => onChange(v ? String(v) : null)}>
      <SelectTrigger id={id} className="w-full max-w-sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.slice(0, 301).map((i) => (
          <SelectItem key={i.value} value={i.value}>
            {i.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

const Box = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="mb-4 grid gap-4 border bg-card p-4 sm:p-5">
    <h2 className="font-semibold">{title}</h2>
    {children}
  </section>
)

/** Decision routing: a small model you pick chooses smartest / fastest / balanced / reliable for each new message. */
export function DecisionTab({ models }: { models: RankedModel[] }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ["decision"], queryFn: () => api<{ enabled: boolean; model: string | null; minConfidence: number; timeoutMs: number }>("/api/decision") })
  const engine = useQuery({ queryKey: ["routing-engine"], queryFn: () => api<{ engine: string }>("/api/routing-engine") })
  const save = useMutation({ mutationFn: (b: object) => api("/api/decision", { method: "PUT", json: b }), onSuccess: () => qc.invalidateQueries({ queryKey: ["decision"] }), onError: fail })
  const d = q.data
  const adaptive = engine.data?.engine === "bandit"
  return (
    <Box title="Decision routing">
      <p className="text-sm text-muted-foreground">
        For each new message that does not name a model, a small model reads it and answers one question: which preset serves it best. The answer is remembered for 30 minutes. If it is unsure, slow or unavailable the request goes as Balanced, so a decision never blocks one. It costs one extra small request per new message, so it is off until you switch it on.
      </p>
      {!adaptive && <p className="text-sm text-amber-600 dark:text-amber-400">This needs the Adaptive routing engine (Settings → Routing). Under Classic it does nothing.</p>}
      {d && (
        <>
          <Label className="gap-2">
            <Switch checked={d.enabled} onCheckedChange={(v) => save.mutate({ enabled: v })} /> Use a decision model
          </Label>
          <div className="grid gap-1.5">
            <Label htmlFor="dmodel">Decision model</Label>
            <ModelPick id="dmodel" models={models} value={d.model} onChange={(v) => save.mutate({ model: v })} none="Choose a fast, cheap model…" />
            <p className="text-xs text-muted-foreground">Any small chat model that follows instructions will do. Each answer is shown in the x-routing-strategy header.</p>
          </div>
        </>
      )}
    </Box>
  )
}

/** Fusion: ask several models, then one judge writes the answer. */
export function FusionTab({ models }: { models: RankedModel[] }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ["fusion"], queryFn: () => api<{ panelSize: number; judge: string | null; judgeMs: number; panelModels: string[] }>("/api/fusion") })
  const save = useMutation({ mutationFn: (b: object) => api("/api/fusion", { method: "PUT", json: b }), onSuccess: () => qc.invalidateQueries({ queryKey: ["fusion"] }), onError: fail })
  const f = q.data
  const [secs, setSecs] = useState("")
  useEffect(() => setSecs(f ? String(Math.round(f.judgeMs / 1000)) : ""), [f])
  return (
    <Box title="Fusion">
      <p className="text-sm text-muted-foreground">
        Send <Badge variant="outline" className="cursor-pointer font-mono" onClick={() => void copy("fusion", "Copied fusion")}>fusion</Badge> as the model. Several models from different providers answer in parallel, then a judge writes one answer from their drafts. It uses one request per model, so it spends more free quota. Requests that use tools are not fused. If the judge fails or runs out of time, you get the best draft instead. <code>merge/&lt;route&gt;</code> keeps working.
      </p>
      {f && (
        <div className="flex flex-wrap items-end gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="fpanel">Models in the panel</Label>
            <Select items={[2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) }))} value={String(f.panelSize)} onValueChange={(v) => v && save.mutate({ panelSize: Number(v) })}>
              <SelectTrigger id="fpanel" className="w-24">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[2, 3, 4, 5].map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid w-full gap-1.5">
            <Label htmlFor="fpick">Choose the panel yourself</Label>
            <ModelPick id="fpick" models={models.filter((m) => !f.panelModels.includes(m.name))} value={null} onChange={(v) => v && f.panelModels.length < 5 && save.mutate({ panelModels: [...f.panelModels, v] })} none={f.panelModels.length >= 5 ? "Five is the most" : "Add a model…"} />
            <div className="flex flex-wrap gap-1.5">
              {f.panelModels.map((name) => (
                <Badge key={name} variant="secondary" className="gap-1 font-mono">
                  {name}
                  <Button variant="ghost" size="icon-xs" aria-label={`Remove ${name}`} onClick={() => save.mutate({ panelModels: f.panelModels.filter((x) => x !== name) })}>
                    <X />
                  </Button>
                </Badge>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{f.panelModels.length >= 2 ? "These models answer first." : "Pick two or more to use them. Until then, one model from each of your providers is used."}</p>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="fjudge">Judge</Label>
            <ModelPick id="fjudge" models={models} value={f.judge} onChange={(v) => save.mutate({ judge: v })} none="The usual best model" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="fsecs">Judge time limit (seconds)</Label>
            <div className="flex gap-2">
              <Input id="fsecs" type="number" min={2} max={300} value={secs} onChange={(e) => setSecs(e.target.value)} className="w-24" />
              <Button variant="outline" disabled={!(Number(secs) >= 2 && Number(secs) <= 300)} onClick={() => save.mutate({ judgeMs: Math.round(Number(secs)) * 1000 })}>
                Save
              </Button>
            </div>
          </div>
        </div>
      )}
    </Box>
  )
}

type SearchReply = { ready: boolean; models: { name: string; model: string; provider: string; free: boolean; tested: boolean }[]; endpoint: string }

/** Models that look like they can search the web. */
export function SearchTab() {
  const q = useQuery({ queryKey: ["search-models"], queryFn: () => api<SearchReply>("/api/models/search") })
  const r = q.data
  return (
    <Box title="Web search">
      <p className="text-sm text-muted-foreground">
        Send a search to <code>{r?.endpoint ?? "/v1/search"}</code> with a model that searches the web, for example <code>Provider/model</code>. Providers do not say which models can search, so this list is a guess from the model names.
      </p>
      {r && !r.models.length && <EmptyState title="No search models found" hint="None of your keys offers a model whose name suggests web search." />}
      {r && r.models.length > 0 && (
        <>
          <p className="text-sm">{r.ready ? "At least one of these has passed a test." : "None of these has been tested yet."}</p>
          <ul className="divide-y overflow-hidden rounded-xl border text-sm">
            {r.models.map((m) => (
              <li key={m.name} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <span className="min-w-0 flex-1 truncate font-medium">{m.model}</span>
                <span className="text-xs text-muted-foreground">{m.provider}</span>
                {m.free && <Badge variant="secondary">Free</Badge>}
                {!m.tested && <Badge variant="outline">Not tested yet</Badge>}
                <Badge variant="outline" className="cursor-pointer font-mono" onClick={() => void copy(m.name, `Copied ${m.name}`)}>
                  {m.name}
                </Badge>
              </li>
            ))}
          </ul>
        </>
      )}
    </Box>
  )
}
