import { Spinner } from "@/components/loader"
import { useState } from "react"
import { Link } from "@tanstack/react-router"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Plus, Sparkles, X } from "lucide-react"
import { toast } from "sonner"
import { api, onError } from "@/lib/api"
import { STRATEGY_INFO, type Strategy } from "@/lib/api-types"
import { useInvalidate, useRoutes } from "@/lib/queries"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { SearchPicker, type PickerOption } from "@/components/search-picker"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"

type Category = { id: string; alias: string; label: string; description: string }
type Judge = { providerId: number; providerName: string; model: string; tested: boolean }
type Meta = { categories: Category[]; poolSize: number; untested: number; judges: Judge[]; defaultJudge: Judge | null }
type Target = { providerId: number; providerName: string; model: string; free: boolean; tested: boolean }
type Suggestion = {
  mode: "ai" | "heuristic"
  judge: { model: string; providerName: string; accountLabel: string } | null
  note: string | null
  poolSize: number
  categories: (Category & { targets: Target[] })[]
}

type TierId = "all" | "high" | "medium" | "low"
const TIER_INFO: { id: TierId; label: string; hint: string }[] = [
  { id: "all", label: "Overall", hint: "route: name" },
  { id: "high", label: "High", hint: "name:high · strongest models" },
  { id: "medium", label: "Medium", hint: "name:medium · balanced" },
  { id: "low", label: "Low", hint: "name:low · light and cheap" },
]
const PER = ["3", "5", "8"]
const STRATEGIES = (Object.keys(STRATEGY_INFO) as Strategy[]).map((s) => ({ value: s, label: `${s}: ${STRATEGY_INFO[s]}` }))

/** Pick use cases, let a strong model of yours rank the enabled models for each, review, then create the routes. */
export function SuggestRoutesDialog({ onClose }: { onClose: () => void }) {
  const invalidate = useInvalidate()
  const existing = useRoutes()
  const meta = useQuery({ queryKey: ["routes-auto-meta"], queryFn: () => api<Meta>("/api/routes-auto/categories") })

  const [picked, setPicked] = useState<Set<string>>(new Set(["best", "coding", "reasoning", "chat", "fast"]))
  const [custom, setCustom] = useState<{ alias: string; description: string }[]>([])
  const [cAlias, setCAlias] = useState("")
  const [cDesc, setCDesc] = useState("")
  const [mode, setMode] = useState<"ai" | "heuristic">("ai")
  const [judgeKey, setJudgeKey] = useState("auto")
  const [per, setPer] = useState("5")
  const [tiers, setTiers] = useState<Set<TierId>>(new Set(["all"]))
  const [strategy, setStrategy] = useState<Strategy>("adaptive")
  const [replace, setReplace] = useState(false)
  const [result, setResult] = useState<Suggestion | null>(null)
  const [keep, setKeep] = useState<Set<string>>(new Set())

  const m = meta.data
  const judges = m?.judges ?? []
  const judgeOptions: PickerOption[] = [
    { value: "auto", label: "Automatic", hint: m?.defaultJudge ? `strongest tested model: ${m.defaultJudge.model} · ${m.defaultJudge.providerName}` : "strongest tested model", icon: <Sparkles className="size-4" /> },
    ...judges.map((j) => ({ value: `${j.providerId}|${j.model}`, label: j.model, hint: `${j.providerName}${j.tested ? " · tested" : " · untested"}`, logo: j.providerName })),
  ]

  const suggest = useMutation({
    mutationFn: () => {
      const j = judgeKey === "auto" ? undefined : judges.find((x) => `${x.providerId}|${x.model}` === judgeKey)
      return api<Suggestion>("/api/routes-auto/suggest", {
        method: "POST",
        json: { mode, categories: [...picked], custom, per: Number(per), tiers: [...tiers], ...(j ? { judge: { providerId: j.providerId, model: j.model } } : {}) },
      })
    },
    onSuccess: (r) => {
      setResult(r)
      setKeep(new Set(r.categories.filter((c) => c.targets.length).map((c) => c.alias)))
    },
    onError,
  })

  const create = useMutation({
    mutationFn: () =>
      api<{ created: string[]; replaced: string[]; skipped: string[] }>("/api/routes-auto/apply", {
        method: "POST",
        json: {
          replace,
          routes: (result?.categories ?? []).filter((c) => keep.has(c.alias) && c.targets.length).map((c) => ({ alias: c.alias, strategy, targets: c.targets.map((t) => ({ providerId: t.providerId, upstreamModel: t.model })) })),
        },
      }),
    onSuccess: (r) => {
      invalidate("routes", "models")
      const parts = [r.created.length && `${r.created.length} created`, r.replaced.length && `${r.replaced.length} replaced`, r.skipped.length && `${r.skipped.length} skipped (alias already exists: ${r.skipped.join(", ")})`].filter(Boolean)
      toast.success(parts.join(", ") || "Nothing to do")
      onClose()
    },
    onError,
  })

  const taken = new Set((existing.data ?? []).map((r) => r.alias))
  const clash = (result?.categories ?? []).filter((c) => keep.has(c.alias) && taken.has(c.alias)).map((c) => c.alias)
  const addCustom = () => {
    const alias = cAlias.trim()
    if (!/^[^/\s]+$/.test(alias) || cDesc.trim().length < 3) return toast.error("Give the use case a name without spaces and a short description")
    if (custom.some((c) => c.alias === alias)) return
    setCustom([...custom, { alias, description: cDesc.trim() }])
    setCAlias("")
    setCDesc("")
  }
  const removeTarget = (alias: string, i: number) =>
    setResult((r) => (r ? { ...r, categories: r.categories.map((c) => (c.alias === alias ? { ...c, targets: c.targets.filter((_, x) => x !== i) } : c)) } : r))
  const nothing = (picked.size === 0 && custom.length === 0) || tiers.size === 0

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader icon={<Sparkles />}>
          <DialogTitle>Suggest routes</DialogTitle>
          <DialogDescription>Choose what you use models for. A strong model from your own accounts ranks your models for each use, and you review the result before anything is created.</DialogDescription>
        </DialogHeader>
        {!result ? (
          <div className="flex flex-col gap-5">
            <p className="text-sm text-muted-foreground">
              {meta.isPending ? "Looking at your enabled models…" : `${m?.poolSize ?? 0} tested models are available (switched on, passed a test, within each account's free/paid setting). Routes are only built from these.`}
            </p>
            {!!m?.untested && (
              <p className="flex flex-wrap items-center gap-x-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
                {m.untested} more switched-on models have not passed a test, so they are left out.
                <Link to="/providers" className="underline underline-offset-4">
                  Open Providers and run "Sync &amp; check models"
                </Link>
                to include them.
              </p>
            )}

            <div className="flex flex-col gap-2">
              <Label required>Use cases</Label>
              <div className="grid gap-2 sm:grid-cols-2">
                {m?.categories.map((c) => (
                  <Label key={c.id} className="flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 text-sm font-normal">
                    <Checkbox
                      checked={picked.has(c.id)}
                      onCheckedChange={(on) =>
                        setPicked((s) => {
                          const n = new Set(s)
                          if (on) n.add(c.id)
                          else n.delete(c.id)
                          return n
                        })
                      }
                      aria-label={c.label}
                    />
                    <span>
                      <span className="font-medium">{c.label}</span> <span className="text-xs text-muted-foreground">route: {c.alias}</span>
                      <span className="block text-xs text-muted-foreground">{c.description}</span>
                    </span>
                  </Label>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <Label>Your own use cases (AI mode)</Label>
              {custom.map((c) => (
                <div key={c.alias} className="flex items-center gap-2 rounded-lg border p-2 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{c.alias}</span> <span className="text-muted-foreground">{c.description}</span>
                  </span>
                  <Button variant="ghost" size="icon-sm" aria-label={`Remove ${c.alias}`} onClick={() => setCustom(custom.filter((x) => x.alias !== c.alias))}>
                    <X />
                  </Button>
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                <Input aria-label="Route name" placeholder="route name, e.g. summarize" value={cAlias} onChange={(e) => setCAlias(e.target.value)} className="w-48" />
                <Input aria-label="What it is for" placeholder="what it is for, e.g. summarising long documents" value={cDesc} onChange={(e) => setCDesc(e.target.value)} className="min-w-48 flex-1" />
                <Button variant="outline" onClick={addCustom}>
                  <Plus /> Add
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <Label>How to decide</Label>
              <Tabs value={mode} onValueChange={(v) => setMode(v as "ai" | "heuristic")}>
                <TabsList>
                  <TabsTrigger value="ai">
                    <Sparkles className="size-3.5" /> Ask an AI
                  </TabsTrigger>
                  <TabsTrigger value="heuristic">Names and sizes only</TabsTrigger>
                </TabsList>
              </Tabs>
              {mode === "ai" ? (
                <>
                  <SearchPicker options={judgeOptions} value={judgeKey} onChange={setJudgeKey} title="Judge model" description={`${judges.length} models of yours can act as the judge`} />
                  <p className="text-xs text-muted-foreground">Only the list of model names is sent to the judge, never your prompts or keys. It uses a few tokens on that account. If it fails, the ranking falls back to names and sizes.</p>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">Free and instant, but it can only go by what the model names say (coder, r1, flash, 70b…).</p>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <Label>Quality levels</Label>
              <div className="grid gap-2 sm:grid-cols-4">
                {TIER_INFO.map((t) => (
                  <Label key={t.id} className="flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 text-sm font-normal">
                    <Checkbox
                      checked={tiers.has(t.id)}
                      onCheckedChange={(on) =>
                        setTiers((s) => {
                          const n = new Set(s)
                          if (on) n.add(t.id)
                          else n.delete(t.id)
                          return n
                        })
                      }
                      aria-label={`${t.label} tier`}
                    />
                    <span>
                      <span className="font-medium">{t.label}</span>
                      <span className="block text-xs text-muted-foreground">{t.hint}</span>
                    </span>
                  </Label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">Each use case becomes one route per level you tick, for example best:high, best:medium and best:low. The ranked models are split into thirds, so high holds the strongest and low the lightest.</p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <Label>Models per route</Label>
                <Select items={PER.map((p) => ({ value: p, label: `Up to ${p}` }))} value={per} onValueChange={(v) => setPer(v ?? "5")}>
                  <SelectTrigger className="w-full" aria-label="Models per route">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PER.map((p) => (
                      <SelectItem key={p} value={p}>
                        Up to {p}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-2">
                <Label>Strategy for the new routes</Label>
                <Select items={STRATEGIES} value={strategy} onValueChange={(v) => setStrategy((v ?? "adaptive") as Strategy)}>
                  <SelectTrigger className="w-full" aria-label="Strategy">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STRATEGIES.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {result.note && <p className="rounded-lg border bg-muted/40 p-3 text-sm">{result.note}</p>}
            {result.categories.map((c) => (
              <div key={c.alias} className="flex flex-col gap-2 rounded-lg border p-3">
                <div className="flex items-center gap-2">
                  <Checkbox checked={keep.has(c.alias)} disabled={!c.targets.length} aria-label={`Create ${c.alias}`} onCheckedChange={(on) => setKeep((s) => { const n = new Set(s); if (on) n.add(c.alias); else n.delete(c.alias); return n })} />
                  <span className="font-medium">{c.label}</span>
                  <code className="text-xs text-muted-foreground">{c.alias}</code>
                  {taken.has(c.alias) && <Badge variant="outline">exists</Badge>}
                </div>
                {c.targets.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No suitable model among your enabled ones.</p>
                ) : (
                  <ol className="flex flex-col gap-1">
                    {c.targets.map((t, i) => (
                      <li key={`${t.providerId}:${t.model}`} className="flex items-center gap-2 text-sm">
                        <span className="w-4 text-xs text-muted-foreground tabular-nums">{i + 1}</span>
                        <code className="min-w-0 flex-1 truncate text-xs" title={t.model}>
                          {t.model}
                        </code>
                        <Badge variant="outline">{t.providerName}</Badge>
                        <Badge variant={t.free ? "secondary" : "outline"}>{t.free ? "Free" : "Paid"}</Badge>
                        <Button variant="ghost" size="icon-sm" aria-label={`Remove ${t.model}`} onClick={() => removeTarget(c.alias, i)}>
                          <X />
                        </Button>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            ))}
            {clash.length > 0 && (
              <div className="flex items-center gap-2 text-sm">
                <Switch id="auto-replace" checked={replace} onCheckedChange={setReplace} aria-label="Replace existing routes" />
                <Label htmlFor="auto-replace">Replace the existing {clash.join(", ")} {clash.length > 1 ? "routes" : "route"} (otherwise they are skipped)</Label>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          {result ? (
            <>
              <Button variant="outline" onClick={() => setResult(null)}>
                Back
              </Button>
              <Button disabled={create.isPending || keep.size === 0} onClick={() => create.mutate()}>
                {create.isPending ? "Creating…" : `Create ${keep.size} route${keep.size === 1 ? "" : "s"}`}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button disabled={suggest.isPending || nothing || !m?.poolSize} onClick={() => suggest.mutate()}>
                {suggest.isPending ? <Spinner className="animate-spin" /> : <Sparkles />}
                {suggest.isPending ? (mode === "ai" ? "Asking the AI…" : "Ranking…") : "Suggest routes"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
