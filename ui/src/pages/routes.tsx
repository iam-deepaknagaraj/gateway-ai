import { Spinner } from "@/components/loader"
import { t } from "@/i18n"
import { motion } from "framer-motion"
import { item } from "@/lib/motion"
import { SuggestRoutesDialog } from "@/components/suggest-routes"
import { AutoRoutesCard } from "@/components/auto-routes-card"
import { useState } from "react"
import { useMutation } from "@tanstack/react-query"
import { useFieldArray, useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { toast } from "sonner"
import { ArrowDown, ArrowUp, ChevronRight, Copy, CopyPlus, FlaskConical, Pencil, Plus, RefreshCw, Search, Sparkles, Trash2, X, GitFork } from "lucide-react"
import { API, api, authHeaders, errorMessage, fmtCompact, onError } from "@/lib/api"
import { STRATEGY_INFO, type Route, type Strategy } from "@/lib/api-types"
import { useAccounts, useInvalidate, useProviders, useRoutes } from "@/lib/queries"
import { ConfirmDialog, copy, EmptyState, PageHeader } from "@/components/common"
import { AgentTestButton } from "@/components/agent-test"
import { RouteHealth } from "@/components/route-health"
import { SelectField, TextField } from "@/components/form-fields"
import { ProviderLogo } from "@/components/provider-logo"
import { Input } from "@/components/ui/input"
import { ProviderSelectField } from "@/components/provider-select-field"
import { FieldGroup } from "@/components/ui/field"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"

const schema = z.object({
  alias: z
    .string()
    .min(1, "Alias is required")
    .regex(/^[^/\s]+$/, "No spaces or '/' allowed"),
  strategy: z.enum(["priority", "round-robin", "least-used", "free-first", "fastest", "cheapest", "adaptive", "quota"]),
  maxTokens: z.string().regex(/^\d*$/, "Whole numbers only"),
  concise: z.boolean(),
  targets: z
    .array(z.object({ providerId: z.string().min(1, "Pick a provider"), upstreamModel: z.string().min(1, "Model id required"), accountId: z.string() }))
    .min(1, "Add at least one target"),
})
type Values = z.infer<typeof schema>

const STRATEGIES = (Object.keys(STRATEGY_INFO) as Strategy[]).map((s) => ({ value: s, label: `${s}: ${t(STRATEGY_INFO[s])}` }))

function RouteDialog({ onClose, editing, template }: { onClose: () => void; editing: Route | null; template?: Route | null }) {
  const invalidate = useInvalidate()
  const providers = useProviders()
  const accounts = useAccounts()
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: editing || template
      ? {
          alias: editing ? editing.alias : `${template!.alias}-copy`,
          strategy: (editing ?? template)!.strategy,
          maxTokens: (editing ?? template)!.maxTokens ? String((editing ?? template)!.maxTokens) : "",
          concise: (editing ?? template)!.concise ?? false,
          targets: (editing ?? template)!.targets.map((t) => ({ providerId: String(t.providerId), upstreamModel: t.upstreamModel, accountId: t.accountId ? String(t.accountId) : "any" })),
        }
      : { alias: "", strategy: "priority", maxTokens: "", concise: false, targets: [{ providerId: "", upstreamModel: "", accountId: "any" }] },
  })
  const targets = useFieldArray({ control: form.control, name: "targets" })
  const watched = form.watch("targets")

  const save = useMutation({
    mutationFn: (v: Values) => {
      const payload = {
        strategy: v.strategy,
        maxTokens: v.maxTokens ? Number(v.maxTokens) : null,
        concise: v.concise,
        targets: v.targets.map((t) => ({ providerId: Number(t.providerId), upstreamModel: t.upstreamModel, accountId: t.accountId === "any" ? null : Number(t.accountId) })),
      }
      return editing ? api(`/api/routes/${editing.id}`, { method: "PATCH", json: payload }) : api("/api/routes", { method: "POST", json: { alias: v.alias, ...payload } })
    },
    onSuccess: () => {
      invalidate("routes", "models")
      toast.success(editing ? "Route updated" : "Route created")
      onClose()
    },
    onError,
  })

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader icon={<GitFork />}>
          <DialogTitle>{editing ? `Edit ${editing.alias}` : "New route"}</DialogTitle>
          <DialogDescription>A route is a model alias. Clients request the alias; the gateway picks a target by strategy and falls back down the list.</DialogDescription>
        </DialogHeader>
        <FieldGroup>
          {editing ? (
            <div className="text-sm">
              Alias: <span className="font-medium">{editing.alias}</span>
            </div>
          ) : (
            <TextField control={form.control} name="alias" label="Alias" required placeholder="smart" description="What clients send as `model`." />
          )}
          <SelectField control={form.control} name="strategy" label="Strategy" options={STRATEGIES} />
          <div className="grid gap-3 rounded-xl border bg-muted/30 p-3 sm:grid-cols-2">
            <TextField control={form.control} name="maxTokens" label="Answer length limit (tokens)" placeholder="no limit" description="Used when a request sets none. Stops runaway replies and saves output tokens." />
            <div className="space-y-1.5">
              <div className="flex items-center gap-3">
                <Switch id="route-concise" checked={form.watch("concise")} onCheckedChange={(on) => form.setValue("concise", on, { shouldDirty: true })} />
                <Label htmlFor="route-concise">Ask for short answers</Label>
              </div>
              <p className="text-sm text-muted-foreground">Adds a one-line note asking the model to skip preambles. Usually 10 to 30% fewer output tokens, but it changes the style.</p>
            </div>
          </div>

          <div className="space-y-3">
            <div className="text-sm font-medium">Targets (in priority order)</div>
            {targets.fields.map((f, i) => {
              const providerId = watched?.[i]?.providerId
              const accOptions = [{ value: "any", label: "Any account" }, ...(accounts.data ?? []).filter((a) => String(a.providerId) === providerId).map((a) => ({ value: String(a.id), label: a.label }))]
              return (
                <Card key={f.id} size="sm">
                  <CardContent className="space-y-3">
                    <div className="flex items-center justify-between">
                      <Badge variant="secondary">#{i + 1}</Badge>
                      <div className="flex gap-1">
                        <Button size="icon-xs" variant="ghost" aria-label="Move up" disabled={i === 0} onClick={() => targets.swap(i, i - 1)}>
                          <ArrowUp />
                        </Button>
                        <Button size="icon-xs" variant="ghost" aria-label="Move down" disabled={i === targets.fields.length - 1} onClick={() => targets.swap(i, i + 1)}>
                          <ArrowDown />
                        </Button>
                        <Button size="icon-xs" variant="ghost" aria-label="Remove target" disabled={targets.fields.length === 1} onClick={() => targets.remove(i)}>
                          <X />
                        </Button>
                      </div>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <ProviderSelectField control={form.control} name={`targets.${i}.providerId`} label="Provider" required options={(providers.data ?? []).map((p) => ({ value: String(p.id), label: p.name }))} />
                      <TextField control={form.control} name={`targets.${i}.upstreamModel`} label="Model id" required placeholder="llama-3.3-70b-versatile" />
                      <SelectField control={form.control} name={`targets.${i}.accountId`} label="Account" options={accOptions} />
                    </div>
                  </CardContent>
                </Card>
              )
            })}
            {form.formState.errors.targets?.message && <p className="text-sm text-destructive">{form.formState.errors.targets.message}</p>}
            <Button variant="outline" size="sm" onClick={() => targets.append({ providerId: "", upstreamModel: "", accountId: "any" })}>
              <Plus /> Add target
            </Button>
          </div>
        </FieldGroup>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={save.isPending} onClick={form.handleSubmit((v) => save.mutate(v))}>
            {editing ? "Save changes" : "Create route"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Stacked provider logos, e.g. for a route's targets. */
function LogoStack({ names, max = 5 }: { names: string[]; max?: number }) {
  const uniq = [...new Set(names)]
  return (
    <span className="flex items-center">
      {uniq.slice(0, max).map((n, i) => (
        <span key={n} title={n} className={i ? "-ml-2" : ""}>
          <ProviderLogo name={n} className="size-6 ring-2 ring-card" />
        </span>
      ))}
      {uniq.length > max && <span className="-ml-2 flex size-6 items-center justify-center rounded-full bg-muted text-[10px] ring-2 ring-card">+{uniq.length - max}</span>}
    </span>
  )
}

export function RoutesPage() {
  const invalidate = useInvalidate()
  const routes = useRoutes()
  const providers = useProviders()
  const accounts = useAccounts()
  const [suggesting, setSuggesting] = useState(false)
  const [dialog, setDialog] = useState<{ editing: Route | null; template?: Route } | null>(null)
  const [del, setDel] = useState<Route | null>(null)
  const [openId, setOpenId] = useState<number | null>(null)
  const [q, setQ] = useState("")
  const [show, setShow] = useState<"all" | "on" | "off">("all")

  const patch = useMutation({
    mutationFn: (v: { id: number; enabled: boolean }) => api(`/api/routes/${v.id}`, { method: "PATCH", json: { enabled: v.enabled } }),
    onSuccess: () => invalidate("routes", "models"),
    onError,
  })
  // Re-rank one route (or all) from today's tested models, and say what moved.
  type Rerouted = { alias: string; changed: boolean; added: string[]; removed: string[]; note: string }
  const say = (r: Rerouted) => {
    if (!r.changed) return toast.message(`${r.alias}: ${r.note}`)
    toast.success(`${r.alias} updated${r.added.length ? `. Added ${r.added.slice(0, 3).join(", ")}${r.added.length > 3 ? ` and ${r.added.length - 3} more` : ""}` : ""}${r.removed.length ? `. Removed ${r.removed.length}` : ""}`)
  }
  const rerouteOne = useMutation({
    mutationFn: (id: number) => api<Rerouted>(`/api/routes/${id}/reroute`, { method: "POST" }),
    onSuccess: (r) => {
      invalidate("routes", "models")
      say(r)
    },
    onError,
  })
  const rerouteAll = useMutation({
    mutationFn: () => api<{ routes: Rerouted[] }>("/api/routes/reroute-all", { method: "POST" }),
    onSuccess: (r) => {
      invalidate("routes", "models")
      const n = r.routes.filter((x) => x.changed).length
      toast.success(n ? `${n} of ${r.routes.length} routes updated` : "All routes are already in the best order")
    },
    onError,
  })
  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/routes/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      invalidate("routes", "models")
      toast.success("Route deleted")
      setDel(null)
      setOpenId(null)
    },
    onError,
  })

  // One tiny request through the route, to see which model answers right now.
  const [probe, setProbe] = useState<{ id: number; state: "running" | "ok" | "fail"; text: string } | null>(null)
  async function testRoute(r: Route) {
    setProbe({ id: r.id, state: "running", text: "" })
    const started = Date.now()
    try {
      const res = await fetch(`${API}/api/playground/chat`, {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders() },
        body: JSON.stringify({ model: r.alias, stream: false, max_tokens: 16, messages: [{ role: "user", content: "Reply with the single word: ok" }] }),
      })
      if (!res.ok) throw new Error(await errorMessage(res))
      const dec = (k: string) => decodeURIComponent(res.headers.get(k) ?? "")
      const fb = Number(res.headers.get("x-ai-routes-fallbacks") ?? 0)
      setProbe({ id: r.id, state: "ok", text: `Answered by ${dec("x-ai-routes-provider")} · ${dec("x-ai-routes-model")} in ${Date.now() - started} ms${fb ? ` (after ${fb} failed attempt${fb > 1 ? "s" : ""})` : ""}` })
    } catch (e) {
      setProbe({ id: r.id, state: "fail", text: e instanceof Error ? e.message : String(e) })
    }
  }

  const pName = (id: number) => providers.data?.find((p) => p.id === id)?.name ?? `#${id}`
  const aName = (id: number | null) => (id == null ? "any account" : (accounts.data?.find((a) => a.id === id)?.label ?? `#${id}`))

  const all = routes.data ?? []
  const needle = q.trim().toLowerCase()
  const list = all.filter((r) => (show === "all" || (show === "on") === r.enabled) && (!needle || r.alias.toLowerCase().includes(needle)))
  const open = all.find((r) => r.id === openId) ?? null
  const on = all.filter((r) => r.enabled).length

  return (
    <>
      <PageHeader title="Routes" description="A route is a model name you call, like best or fast. It tries its models in order, falls back automatically and keeps a conversation on one model. Open a route to see its models.">
        <AgentTestButton />
        <Button variant="outline" disabled={!all.length || rerouteAll.isPending} onClick={() => rerouteAll.mutate()} title="Re-rank every route with your currently tested models, so better models that were added since move up">
          {rerouteAll.isPending ? <Spinner /> : <RefreshCw />} Re-route all
        </Button>
        <Button variant="outline" disabled={!accounts.data?.length} onClick={() => setSuggesting(true)}>
          <Sparkles /> Suggest routes
        </Button>
        <Button disabled={!providers.data?.length} onClick={() => setDialog({ editing: null })}>
          <Plus /> New route
        </Button>
      </PageHeader>
      <RouteHealth />

      <AutoRoutesCard />
      {suggesting && <SuggestRoutesDialog onClose={() => setSuggesting(false)} />}

      {all.length === 0 ? (
        <EmptyState title="No routes yet" hint="Without a route you can still call any model as provider/model, e.g. Groq/llama-3.3-70b-versatile. Suggest routes can create a set for you." />
      ) : (
        <>
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input aria-label="Search routes" placeholder={`Search ${all.length} routes`} className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <div className="flex gap-1.5">
              {([["all", `All ${all.length}`], ["on", `On ${on}`], ["off", `Off ${all.length - on}`]] as const).map(([v, label]) => (
                <Button key={v} size="sm" variant={show === v ? "default" : "outline"} className="rounded-full" aria-pressed={show === v} onClick={() => setShow(v)}>
                  {label}
                </Button>
              ))}
            </div>
          </div>

          <Card>
            <CardContent className="px-0">
              {list.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">No routes match.</p>}
              <motion.ul className="divide-y" initial="hidden" animate="show" transition={{ staggerChildren: 0.05 }}>
                {list.map((r) => {
                  const names = r.targets.map((t) => pName(t.providerId))
                  const [base, tier] = r.alias.split(":")
                  return (
                    <motion.li variants={item} key={r.id} className="flex items-center gap-3 px-4 py-2.5 hover:bg-muted/40">
                      <Switch checked={r.enabled} onCheckedChange={(enabled) => patch.mutate({ id: r.id, enabled })} aria-label={`Enable ${r.alias}`} />
                      <Button variant="ghost" className="h-auto min-w-0 flex-1 justify-start gap-3 px-2 py-1 text-left font-normal" onClick={() => setOpenId(r.id)} aria-label={`Open route ${r.alias}`}>
                        <span className={r.enabled ? "min-w-0 flex-1" : "min-w-0 flex-1 opacity-50"}>
                          <span className="flex items-center gap-2">
                            <span className="truncate font-semibold">{base}</span>
                            {tier && <Badge variant="secondary">{tier}</Badge>}
                            {r.auto && <Badge variant="outline">Auto</Badge>}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">{STRATEGY_INFO[r.strategy]}</span>
                        </span>
                        <Badge variant="outline" className="hidden sm:inline-flex">{r.strategy}</Badge>
                        <span className="hidden items-center gap-2 sm:flex">
                          <LogoStack names={names} />
                          <span className="w-16 text-right text-xs text-muted-foreground tabular-nums">{r.targets.length} model{r.targets.length === 1 ? "" : "s"}</span>
                        </span>
                        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                      </Button>
                    </motion.li>
                  )
                })}
              </motion.ul>
            </CardContent>
          </Card>
        </>
      )}

      <Dialog open={!!open} onOpenChange={(o) => !o && setOpenId(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          {open && (
            <>
              <DialogHeader icon={<GitFork />}>
                <DialogTitle className="flex items-center gap-2">
                  {open.alias}
                  <Badge variant={open.enabled ? "secondary" : "outline"}>{open.enabled ? "On" : "Off"}</Badge>
                </DialogTitle>
                <DialogDescription>
                  Call it with <code className="rounded bg-muted px-1 py-0.5 text-xs">model: "{open.alias}"</code>. Strategy <b>{open.strategy}</b>: {t(STRATEGY_INFO[open.strategy]).toLowerCase()}.
                </DialogDescription>
              </DialogHeader>
              <p className="text-sm font-medium">{open.strategy === "adaptive" ? "Models, best first before their recent record" : "Models, in order"} ({open.targets.length})</p>
              <ol className="divide-y rounded-lg border">
                {open.targets.map((t, i) => (
                  <li key={t.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <Badge variant="outline" className="w-7 justify-center">{i + 1}</Badge>
                    <ProviderLogo name={pName(t.providerId)} className="size-6" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium" title={t.upstreamModel}>{t.upstreamModel}</span>
                      {t.agent && (
                        <span title={t.agent.note ?? undefined} className={`text-xs ${t.agent.status === "ok" ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}`}>
                          {t.agent.status === "ok" ? "Ready for coding agents" : `Not for agents: ${t.agent.note}`}
                        </span>
                      )}
                      <span className="block truncate text-xs text-muted-foreground">
                        {pName(t.providerId)} · {aName(t.accountId)}
                        {t.context != null && <span title="Largest prompt plus reply this model accepts, as the provider reports it"> · {fmtCompact(t.context)} context</span>}
                      </span>
                    </span>
                    <span className="shrink-0 text-right text-xs text-muted-foreground tabular-nums" title="Last 6 hours">
                      {t.record ? (
                        <>
                          {t.record.ok}/{t.record.total} ok
                          {t.record.avgMs != null && <span className="block">{(t.record.avgMs / 1000).toFixed(1)} s</span>}
                        </>
                      ) : (
                        "Not used lately"
                      )}
                    </span>
                  </li>
                ))}
                {open.targets.length === 0 && <li className="p-3 text-sm text-muted-foreground">No models yet.</li>}
              </ol>
              {probe?.id === open.id && (
                <p className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm break-words ${probe.state === "fail" ? "border-destructive/40 bg-destructive/5 text-destructive" : "bg-muted/40"}`}>
                  {probe.state === "running" ? <Spinner className="mt-0.5 size-4 shrink-0 animate-spin" /> : null}
                  {probe.state === "running" ? "Sending a test message through this route…" : probe.text}
                </p>
              )}
              <DialogFooter className="items-center sm:justify-between">
                <Button variant="ghost" size="icon" className="text-muted-foreground hover:text-destructive" onClick={() => setDel(open)} aria-label="Delete route" title="Delete route">
                  <Trash2 />
                </Button>
                <span className="flex flex-wrap items-center justify-end gap-2">
                  <span className="flex items-center rounded-lg border bg-muted/30 p-0.5">
                    <Button variant="ghost" size="icon-sm" onClick={() => copy(open.alias, `Copied "${open.alias}"`)} aria-label="Copy the route name" title="Copy the route name">
                      <Copy />
                    </Button>
                    <Button variant="ghost" size="icon-sm" onClick={() => { setDialog({ editing: null, template: open }); setOpenId(null) }} aria-label="Duplicate this route" title="Duplicate this route">
                      <CopyPlus />
                    </Button>
                  </span>
                  <Button variant="outline" disabled={rerouteOne.isPending} onClick={() => rerouteOne.mutate(open.id)} title="Put the best of your tested models first. Routes named best, coding, reasoning and so on are rebuilt; your own routes keep their models and are re-ordered.">
                    {rerouteOne.isPending ? <Spinner /> : <RefreshCw />} Re-route
                  </Button>
                  <Button variant="outline" disabled={probe?.state === "running" || !open.enabled || !open.targets.length} onClick={() => void testRoute(open)}>
                    <FlaskConical /> Test
                  </Button>
                  <Button onClick={() => { setDialog({ editing: open }); setOpenId(null) }}>
                    <Pencil /> Edit
                  </Button>
                </span>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {dialog && <RouteDialog editing={dialog.editing} template={dialog.template} onClose={() => setDialog(null)} />}
      <ConfirmDialog
        open={!!del}
        onOpenChange={(o) => !o && setDel(null)}
        title={`Delete route ${del?.alias}?`}
        description="Clients using this alias will get an error until it is recreated."
        pending={remove.isPending}
        onConfirm={() => del && remove.mutate(del.id)}
      />
    </>
  )
}
