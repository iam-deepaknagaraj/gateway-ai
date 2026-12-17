import { Spinner } from "@/components/loader"
import { useRef, useState } from "react"
import { useParams, Link } from "@tanstack/react-router"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, CircleCheck, CircleX, Copy, DollarSign, FlaskConical, ListChecks, PlugZap, RefreshCw, Square, CircleDollarSign } from "lucide-react"
import { toast } from "sonner"
import { api, fmtCompact, fmtTime, fmtUsd, onError } from "@/lib/api"
import { AccountLimits } from "@/components/account-limits"
import type { Account } from "@/lib/api-types"
import { copy, effectiveFree, PageHeader, type Access, Linkified } from "@/components/common"
import { KIND_ICON, KindBadges } from "@/components/kind-badges"
import { KIND_LABEL, KIND_ORDER, modelKinds, type Kind } from "@/lib/model-kinds"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"

type Detail = Account & { providerType: string; baseUrl: string; requiresKey: boolean; autoSync: boolean; autoCheck: boolean }
type ModelRow = { contextWindow?: number | null; id: string; free: boolean | null; priceIn: number | null; priceOut: number | null; priceManual: boolean; enabled: boolean; isNew: boolean; autoDisabled: boolean; testStatus: "ok" | "fail" | null; testedAt: string | null; testMs: number | null; testError: string | null }
type Models = { ok: boolean; message: string; syncError: string | null; provider: string; details: ModelRow[]; syncedAt: string | null; autoSync: boolean; autoCheck: boolean }
type TestOut = { ok: boolean; status: number; ms: number; message?: string; reply?: string; tokensIn?: number | null; tokensOut?: number | null }
type RowTest = { state: "queued" | "running" | "ok" | "fail"; ms?: number; message?: string }

const CONCURRENCY = 3

/** Send one small message to one model and show what came back: the per-model "playground". */
function ModelTestDialog({ accountId, provider, model, onClose }: { accountId: string; provider: string; model: string; onClose: () => void }) {
  const [prompt, setPrompt] = useState("Say hello in one sentence.")
  const run = useMutation({
    mutationFn: () => api<TestOut>(`/api/accounts/${accountId}/test-model`, { method: "POST", json: { model, prompt } }),
    onError,
  })
  const r = run.data
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader icon={<FlaskConical />}>
          <DialogTitle>Test {model}</DialogTitle>
          <DialogDescription>
            Sends your message straight to {provider} with this account's key. No routing or fallback, and nothing is added to the logs.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor="test-message" required>Message</Label>
          <Textarea id="test-message" aria-required rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        </div>
        {r && (
          <div className={cn("flex flex-col gap-2 rounded-lg border p-3 text-sm", r.ok ? "" : "border-destructive/50")}>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={r.ok ? "secondary" : "destructive"} className="gap-1">
                {r.ok ? <CircleCheck className="size-3" /> : <CircleX className="size-3" />}
                {r.ok ? "Works" : `Failed${r.status ? ` (HTTP ${r.status})` : ""}`}
              </Badge>
              <span className="text-xs text-muted-foreground tabular-nums">
                {r.ms} ms{r.tokensIn != null ? ` · ${r.tokensIn} in / ${r.tokensOut ?? "?"} out` : ""}
              </span>
            </div>
            <p className={cn("max-h-56 overflow-y-auto break-words whitespace-pre-wrap", r.ok ? "" : "text-destructive")}>{r.ok ? r.reply || "(empty reply)" : <Linkified text={r.message ?? "Failed"} />}</p>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button disabled={run.isPending || !prompt.trim()} onClick={() => run.mutate()}>
            {run.isPending ? "Sending…" : "Send"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Set (or clear) what a model costs per 1M tokens, so spend estimates and budgets work for it. */
function PriceDialog({ accountId, row, onClose, onSaved }: { accountId: string; row: ModelRow; onClose: () => void; onSaved: () => void }) {
  const [pin, setPin] = useState(row.priceIn?.toString() ?? "")
  const [pout, setPout] = useState(row.priceOut?.toString() ?? "")
  const save = useMutation({
    mutationFn: (v: { priceIn: number | null; priceOut: number | null }) => api(`/api/accounts/${accountId}/models/price`, { method: "PATCH", json: { model: row.id, ...v } }),
    onSuccess: () => {
      toast.success("Price saved")
      onSaved()
      onClose()
    },
    onError,
  })
  const a = Number(pin)
  const b = Number(pout)
  const valid = pin.trim() !== "" && pout.trim() !== "" && Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b >= 0
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader icon={<CircleDollarSign />}>
          <DialogTitle>Price of {row.id}</DialogTitle>
          <DialogDescription>US dollars per 1 million tokens, as on the provider's pricing page. Used for spend estimates, budgets and the dashboard. {row.priceManual ? "This price was set by hand." : row.priceIn != null ? "This price came from the provider." : "The provider doesn't publish a price."}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="price-in" required>Input, per 1M tokens</Label>
            <Input id="price-in" inputMode="decimal" placeholder="0.50" value={pin} onChange={(e) => setPin(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="price-out" required>Output, per 1M tokens</Label>
            <Input id="price-out" inputMode="decimal" placeholder="1.50" value={pout} onChange={(e) => setPout(e.target.value)} />
          </div>
        </div>
        <DialogFooter className="sm:justify-between">
          <Button variant="ghost" disabled={save.isPending || (!row.priceManual && row.priceIn == null)} onClick={() => save.mutate({ priceIn: null, priceOut: null })}>
            Clear price
          </Button>
          <span className="flex gap-2">
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={!valid || save.isPending} onClick={() => save.mutate({ priceIn: a, priceOut: b })}>
              Save
            </Button>
          </span>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function AccountDetailPage() {
  const { id } = useParams({ strict: false }) as { id: string }
  return <AccountManager id={id} />
}

/** Everything about one account: connection test, model sync, per-model switches and tests. `embedded` drops the page chrome so it can sit inside the provider page. */
export function AccountManager({ id, embedded = false }: { id: string; embedded?: boolean }) {
  const qc = useQueryClient()
  const account = useQuery({ queryKey: ["account", id], queryFn: () => api<Detail>(`/api/accounts/${id}`), refetchInterval: 5000 })
  const models = useQuery({ queryKey: ["account-models", id], queryFn: () => api<Models>(`/api/accounts/${id}/models`), staleTime: 30_000 })
  const a = account.data
  const m = models.data
  const refreshAll = () => {
    void qc.invalidateQueries({ queryKey: ["account-models", id] })
    void qc.invalidateQueries({ queryKey: ["account", id] })
  }

  const [view, setView] = useState<Access | null>(null) // starts on what this account is set to serve
  const [q, setQ] = useState("")
  const [kind, setKind] = useState<Kind | "all">("all")
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [results, setResults] = useState<Record<string, RowTest>>({})
  const [running, setRunning] = useState(false)
  const cancel = useRef(false)
  const [playModel, setPlayModel] = useState<string | null>(null)
  const [priceRow, setPriceRow] = useState<ModelRow | null>(null)

  const plan = a?.planKind ?? "free"
  const mode: Access = a?.modelAccess ?? "any"
  // An account set to free-only or paid-only only ever shows (and tests, and enables) that kind. Only "any" shows everything and offers the tabs.
  const rows = (m?.details ?? []).filter((r) => mode === "any" || (mode === "free") === effectiveFree(r, plan))
  const filter: Access = mode === "any" ? (view ?? "any") : mode
  const counts = { any: rows.length, free: rows.filter((r) => effectiveFree(r, plan)).length, paid: rows.filter((r) => !effectiveFree(r, plan)).length }
  const byAccess = rows.filter((r) => (filter === "any" || (filter === "free") === effectiveFree(r, plan)) && r.id.toLowerCase().includes(q.trim().toLowerCase()))
  const kindCount = (k: Kind) => byAccess.filter((r) => modelKinds(r.id).includes(k)).length
  const shown = kind === "all" ? byAccess : byAccess.filter((r) => modelKinds(r.id).includes(kind))
  const allShownSelected = shown.length > 0 && shown.every((r) => selected.has(r.id))
  const targets = selected.size ? shown.filter((r) => selected.has(r.id)).map((r) => r.id) : shown.map((r) => r.id)

  const testConn = useMutation({
    mutationFn: () => api<{ ok: boolean; ms: number; message: string }>(`/api/accounts/${id}/test`, { method: "POST" }),
    onError,
  })
  const sync = useMutation({
    mutationFn: () => api<{ ok: boolean; added: number; removed: number; total: number; message?: string }>(`/api/accounts/${id}/sync`, { method: "POST" }),
    onSuccess: (r) => {
      if (r.ok) toast.success(r.added || r.removed ? `Synced: ${r.added} new, ${r.removed} removed (${r.total} total)` : `Already up to date (${r.total} models)`)
      else toast.error(r.message ?? "Sync failed")
      refreshAll()
    },
    onError,
  })
  const toggle = useMutation({
    mutationFn: (v: { models: string[]; enabled: boolean }) => api(`/api/accounts/${id}/models`, { method: "PATCH", json: v }),
    onSuccess: refreshAll,
    onError,
  })
  const setAuto = useMutation({
    mutationFn: (autoSync: boolean) => api(`/api/accounts/${id}`, { method: "PATCH", json: { autoSync } }),
    onSuccess: (_, v) => {
      toast.success(v ? "Auto-sync on: the list refreshes every 30 minutes" : "Auto-sync off")
      refreshAll()
    },
    onError,
  })

  const applyResults = useMutation({
    mutationFn: () => api<{ disabled: number; enabled: number }>(`/api/accounts/${id}/apply-results`, { method: "POST" }),
    onSuccess: (r) => {
      toast.success(r.disabled || r.enabled ? `Switched off ${r.disabled} failing, back on ${r.enabled} that now pass` : "Nothing to change: no failing models are switched on")
      refreshAll()
    },
    onError,
  })
  const wake = useMutation({
    mutationFn: () => api(`/api/accounts/${id}`, { method: "PATCH", json: { clearCooldown: true } }),
    onSuccess: () => {
      toast.success("Those models will be tried again")
      refreshAll()
    },
    onError,
  })
  const setAutoCheck = useMutation({
    mutationFn: (autoCheck: boolean) => api(`/api/accounts/${id}`, { method: "PATCH", json: { autoCheck } }),
    onSuccess: (_, v) => {
      toast.success(v ? "Auto-check on: models are tested every hour and failing ones are switched off" : "Auto-check off")
      refreshAll()
    },
    onError,
  })

  async function runTests(ids: string[]) {
    if (!ids.length || running) return
    cancel.current = false
    setRunning(true)
    setResults((r) => ({ ...r, ...Object.fromEntries(ids.map((i) => [i, { state: "queued" } as RowTest])) }))
    let next = 0
    const worker = async () => {
      while (!cancel.current) {
        const i = next++
        if (i >= ids.length) return
        const model = ids[i]
        setResults((r) => ({ ...r, [model]: { state: "running" } }))
        try {
          const out = await api<TestOut>(`/api/accounts/${id}/test-model`, { method: "POST", json: { model } })
          setResults((r) => ({ ...r, [model]: { state: out.ok ? "ok" : "fail", ms: out.ms, message: out.message } }))
        } catch (e) {
          setResults((r) => ({ ...r, [model]: { state: "fail", message: e instanceof Error ? e.message : String(e) } }))
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, worker))
    setResults((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v.state !== "queued"))) // stopped early: drop the untested
    setRunning(false)
    void qc.invalidateQueries({ queryKey: ["account-models", id] }) // results are saved on the server
  }

  const tested = Object.values(results).filter((r) => r.state === "ok" || r.state === "fail")
  const okCount = tested.filter((r) => r.state === "ok").length
  // When nothing passes and the failures are about money or a plan, say so once instead of on every line.
  const outcomes = (m?.details ?? []).map((r) => results[r.id] ?? (r.testStatus ? { state: r.testStatus, message: r.testError ?? undefined } : undefined))
  const failures = outcomes.filter((r) => r?.state === "fail")
  const billing = failures.filter((r) => /subscri|credit|balance|billing|insufficient|payment|upgrade|no api key set for provider/i.test(r?.message ?? ""))
  const blocked = !outcomes.some((r) => r?.state === "ok") && billing.length >= 3 && billing.length * 2 >= failures.length ? billing[0]?.message : undefined
  const cooling = a?.cooldownUntil && new Date(a.cooldownUntil) > new Date()
  const toggleSel = (mid: string, on: boolean) =>
    setSelected((s) => {
      const n = new Set(s)
      if (on) n.add(mid)
      else n.delete(mid)
      return n
    })

  return (
    <div className="flex flex-col gap-6">
      {!embedded && (
        <Link to="/providers" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "self-start")}>
          <ArrowLeft /> Providers
        </Link>
      )}
      {embedded ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={testConn.isPending} onClick={() => testConn.mutate()}>
            <PlugZap /> {testConn.isPending ? "Testing…" : "Test connection"}
          </Button>
          <Button variant="outline" disabled={sync.isPending} onClick={() => sync.mutate()}>
            <RefreshCw className={sync.isPending ? "animate-spin" : ""} /> Sync models
          </Button>
        </div>
      ) : (
        <PageHeader title={a?.label ?? "Account"} description={a ? `${a.providerName} · ${a.baseUrl}` : undefined}>
          <Button variant="outline" disabled={testConn.isPending} onClick={() => testConn.mutate()}>
            <PlugZap /> {testConn.isPending ? "Testing…" : "Test connection"}
          </Button>
          <Button variant="outline" disabled={sync.isPending} onClick={() => sync.mutate()}>
            <RefreshCw className={sync.isPending ? "animate-spin" : ""} /> Sync models
          </Button>
        </PageHeader>
      )}

      {account.isError && <p className="text-sm text-destructive">Account not found. It may have been deleted.</p>}

      {testConn.data && (
        <p className={cn("flex items-center gap-2 text-sm", testConn.data.ok ? "text-muted-foreground" : "text-destructive")}>
          {testConn.data.ok ? <CircleCheck className="size-4" /> : <CircleX className="size-4" />}
          {testConn.data.message} ({testConn.data.ms} ms)
        </p>
      )}

      {a && (
        <Card>
          <CardContent className="flex flex-wrap items-center gap-x-6 gap-y-3 text-sm">
            {!embedded && <ProviderLogo name={a.providerName} />}
            <div className="flex flex-wrap gap-1.5">
              <Badge variant="secondary">{a.planKind}</Badge>
              {!a.enabled ? <Badge variant="outline">Disabled</Badge> : cooling ? <Badge variant="destructive">Cooling until {fmtTime(a.cooldownUntil)}</Badge> : <Badge variant="secondary">Active</Badge>}
              {!a.requiresKey && <Badge variant="outline">No auth</Badge>}
              <Badge variant="outline">{a.modelAccess === "any" ? "Any model" : a.modelAccess === "free" ? "Free models only" : "Paid models only"}</Badge>
            </div>
            <span className="text-muted-foreground">Added {fmtTime(a.createdAt)}</span>
            <span className="ml-auto flex flex-wrap items-center gap-x-5 gap-y-2">
              <span className="flex items-center gap-2" title="Every hour, test the switched-on models and switch off the ones that fail">
                <Switch id="auto-check" checked={m?.autoCheck ?? a.autoCheck} onCheckedChange={(v) => setAutoCheck.mutate(v)} aria-label="Auto-check models" />
                <Label htmlFor="auto-check">Auto-check models</Label>
              </span>
              <span className="flex items-center gap-2">
              <Switch id="auto-sync" checked={m?.autoSync ?? a.autoSync} onCheckedChange={(v) => setAuto.mutate(v)} aria-label="Auto-sync models" />
              <Label htmlFor="auto-sync">Auto-sync models</Label>
              </span>
            </span>
          </CardContent>
        </Card>
      )}

      {!!a?.resting?.length && (
        <div role="status" className="flex flex-wrap items-start gap-3 rounded-lg border p-3 text-sm">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-medium">Resting models: skipped for now, the rest of the account still works</p>
            <ul className="space-y-0.5 text-muted-foreground">
              {a.resting.map((r) => (
                <li key={r.model} className="break-all">
                  <code>{r.model}</code> until {fmtTime(r.until)}
                  {r.status === 429 ? " (rate limited)" : r.status ? ` (error ${r.status})` : ""}
                </li>
              ))}
            </ul>
          </div>
          <Button size="sm" variant="outline" onClick={() => wake.mutate()} disabled={wake.isPending}>
            Try them again now
          </Button>
        </div>
      )}

      {a && <AccountLimits account={a} onSaved={refreshAll} />}

      <Card>
        <CardHeader>
          <CardTitle>Models</CardTitle>
          <CardDescription>
            Fetched from {a?.providerName ?? "the provider"} for this account's key and kept in sync{m?.syncedAt ? ` (last sync ${fmtTime(m.syncedAt)})` : ""}. Switch a model off and the gateway will skip this account for it. Call models as{" "}
            <code>{a?.providerName ?? "Provider"}/model-name</code>.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {models.isPending ? (
            <p className="text-sm text-muted-foreground">Asking {a?.providerName ?? "the provider"} for its models…</p>
          ) : models.isError ? (
            <p className="text-sm text-destructive">Could not load models.</p>
          ) : !m?.ok ? (
            <p className="text-sm text-destructive">{m?.message}</p>
          ) : (
            <>
              {m.syncError && <p className="text-sm text-destructive">Last sync failed: {m.syncError}. Showing the previous list.</p>}
              <div className="flex flex-wrap items-center justify-between gap-2">
                {mode === "any" ? (
                  <Tabs value={filter} onValueChange={(v) => setView(v as Access)}>
                    <TabsList>
                      <TabsTrigger value="any">All ({counts.any})</TabsTrigger>
                      <TabsTrigger value="free">Free ({counts.free})</TabsTrigger>
                      <TabsTrigger value="paid">Paid ({counts.paid})</TabsTrigger>
                    </TabsList>
                  </Tabs>
                ) : (
                  <Badge variant="secondary" title="Change this under the account's settings (Models: any, free only, paid only)">
                    {mode === "free" ? "Free models only" : "Paid models only"} ({rows.length})
                  </Badge>
                )}
                <Input aria-label="Search models" placeholder="Search models" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-xs" />
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <Button size="sm" variant={kind === "all" ? "default" : "outline"} className="rounded-full" aria-pressed={kind === "all"} onClick={() => setKind("all")}>
                  All kinds <span className="tabular-nums opacity-70">{byAccess.length}</span>
                </Button>
                {KIND_ORDER.filter((k) => kindCount(k) > 0 || kind === k).map((k) => {
                  const Icon = KIND_ICON[k]
                  return (
                    <Button key={k} size="sm" variant={kind === k ? "default" : "outline"} className="rounded-full" aria-pressed={kind === k} onClick={() => setKind(k)}>
                      <Icon /> {KIND_LABEL[k]} <span className="tabular-nums opacity-70">{kindCount(k)}</span>
                    </Button>
                  )
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="flex items-center gap-2 text-sm">
                  <Checkbox
                    id="sel-all"
                    checked={allShownSelected}
                    onCheckedChange={(on) => setSelected(on ? new Set([...selected, ...shown.map((r) => r.id)]) : new Set([...selected].filter((s) => !shown.some((r) => r.id === s))))}
                    aria-label="Select all shown models"
                  />
                  <Label htmlFor="sel-all">{selected.size ? `${selected.size} selected` : "Select all"}</Label>
                </span>
                {running ? (
                  <Button size="sm" variant="outline" onClick={() => (cancel.current = true)}>
                    <Square /> Stop
                  </Button>
                ) : (
                  <Button size="sm" variant="secondary" disabled={!targets.length} onClick={() => void runTests(targets)}>
                    <FlaskConical /> {selected.size ? `Test selected (${targets.length})` : `Test all shown (${targets.length})`}
                  </Button>
                )}
                <Button size="sm" variant="outline" disabled={!selected.size || toggle.isPending} onClick={() => toggle.mutate({ models: [...selected], enabled: true })}>
                  Enable
                </Button>
                <Button size="sm" variant="outline" disabled={!selected.size || toggle.isPending} onClick={() => toggle.mutate({ models: [...selected], enabled: false })}>
                  Disable
                </Button>
                <Button size="sm" variant="outline" disabled={applyResults.isPending || running} onClick={() => applyResults.mutate()} title="Switch off every model whose last test failed, and switch back on the ones a check had switched off that now pass">
                  <ListChecks /> Keep only working
                </Button>
                {selected.size > 0 && (
                  <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                    Clear
                  </Button>
                )}
                {tested.length > 0 && (
                  <span className="ml-auto text-sm text-muted-foreground tabular-nums">
                    Tested {tested.length}: {okCount} ok{tested.length - okCount ? `, ${tested.length - okCount} failed` : ""}
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground">Testing sends a tiny message to each model (3 at a time). Paid models may cost a little, and non-chat models (image, video, audio, embeddings) are expected to fail. Kinds are guessed from the model name.</p>

              {blocked && (
                <div role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
                  <p className="font-medium">This account can't run these models yet</p>
                  <p className="mt-1 break-words">
                    The provider answered: "<Linkified text={blocked} />"
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">The key is accepted, but the provider wants a plan or credit on the account. Set that up on the provider's website, then test again. Listing models works without it, which is why syncing succeeded.</p>
                </div>
              )}

              <ul className="max-h-[32rem] divide-y overflow-y-auto rounded-lg border">
                {shown.length === 0 && <li className="p-3 text-center text-sm text-muted-foreground">No models match</li>}
                {shown.map((r) => {
                  const saved: RowTest | undefined = r.testStatus ? { state: r.testStatus, ms: r.testMs ?? undefined, message: r.testError ?? undefined } : undefined
                  const t = results[r.id] ?? saved
                  const free = effectiveFree(r, plan)
                  return (
                    <li key={r.id} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2", !r.enabled && "bg-muted/30")}>
                      <Checkbox checked={selected.has(r.id)} onCheckedChange={(on) => toggleSel(r.id, !!on)} aria-label={`Select ${r.id}`} />
                      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <code className={cn("min-w-0 truncate text-xs", !r.enabled && "text-muted-foreground line-through")} title={r.id}>
                          {r.id}
                        </code>
                        <Badge variant={free ? "secondary" : "outline"} title={r.free === null ? "The provider doesn't publish pricing; assumed from the account's plan" : undefined}>
                          {free ? "Free" : "Paid"}
                          {r.free === null ? "*" : ""}
                        </Badge>
                        <KindBadges id={r.id} />
                        {r.priceIn != null && r.priceOut != null && !free && (
                          <span className="text-[11px] text-muted-foreground tabular-nums" title="Dollars per 1M input / output tokens">
                            {fmtUsd(r.priceIn)} / {fmtUsd(r.priceOut)} per 1M
                          </span>
                        )}
                        {r.contextWindow != null && (
                          <span className="text-[11px] text-muted-foreground tabular-nums" title="Largest prompt plus reply this model accepts, as the provider reports it">
                            {fmtCompact(r.contextWindow)} context
                          </span>
                        )}
                        {r.isNew && <Badge>New</Badge>}
                        {r.autoDisabled && <Badge variant="outline" title="Switched off because its last check failed">Auto-off</Badge>}
                      </span>
                      {t && (
                        <span className="flex items-center gap-1 text-xs" title={t.message}>
                          {t.state === "queued" && <span className="text-muted-foreground">Queued</span>}
                          {t.state === "running" && <Spinner className="size-3.5 animate-spin" />}
                          {t.state === "ok" && (
                            <span className="flex items-center gap-1 text-muted-foreground">
                              <CircleCheck className="size-3.5" /> OK · {t.ms} ms
                            </span>
                          )}
                          {t.state === "fail" && (
                            <span className="flex max-w-56 items-center gap-1 text-destructive">
                              <CircleX className="size-3.5 shrink-0" /> <span className="truncate">{t.message ?? "Failed"}</span>
                            </span>
                          )}
                        </span>
                      )}
                      <Switch checked={r.enabled} onCheckedChange={(on) => toggle.mutate({ models: [r.id], enabled: on })} aria-label={`${r.enabled ? "Disable" : "Enable"} ${r.id}`} />
                      <Button variant="ghost" size="icon-sm" aria-label={`Set price of ${r.id}`} title={r.priceIn != null ? "Edit price" : "Set price"} onClick={() => setPriceRow(r)}>
                        <DollarSign className={r.priceIn != null ? "" : "opacity-50"} />
                      </Button>
                      <Button variant="ghost" size="icon-sm" aria-label={`Test ${r.id}`} title="Test this model" onClick={() => setPlayModel(r.id)}>
                        <FlaskConical />
                      </Button>
                      <Button variant="ghost" size="icon-sm" aria-label={`Copy ${m.provider}/${r.id}`} title={`Copy ${m.provider}/${r.id}`} onClick={() => copy(`${m.provider}/${r.id}`, "Model name copied")}>
                        <Copy />
                      </Button>
                    </li>
                  )
                })}
              </ul>
              {rows.some((r) => r.free === null) && <p className="text-xs text-muted-foreground">* This provider doesn't publish pricing, so free/paid is assumed from the account's plan.</p>}
            </>
          )}
        </CardContent>
      </Card>

      {priceRow && <PriceDialog accountId={id} row={priceRow} onClose={() => setPriceRow(null)} onSaved={refreshAll} />}
      {playModel && <ModelTestDialog accountId={id} provider={a?.providerName ?? "the provider"} model={playModel} onClose={() => setPlayModel(null)} />}
    </div>
  )
}
