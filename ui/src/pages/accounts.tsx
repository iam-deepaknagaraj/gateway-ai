import { Spinner } from "@/components/loader"
import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { toast } from "sonner"
import { Link } from "@tanstack/react-router"
import { ListChecks, Pencil, PlugZap, Square, Trash2, KeyRound } from "lucide-react"
import { api, fmtTime, onError } from "@/lib/api"
import type { Account, Provider } from "@/lib/api-types"
import { ProviderLogo } from "@/components/provider-logo"
import { useAccounts, useInvalidate, useProviders } from "@/lib/queries"
import { ConfirmDialog, EmptyState } from "@/components/common"
import { SelectField, TextField } from "@/components/form-fields"
import { ProviderSelectField } from "@/components/provider-select-field"
import { FieldGroup } from "@/components/ui/field"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { Progress } from "@/components/ui/progress"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

const schema = z.object({
  providerId: z.string().min(1, "Pick a provider"),
  label: z.string().min(1, "Label is required"),
  apiKey: z.string(),
  planKind: z.enum(["free", "subscription", "paid"]),
  modelAccess: z.enum(["any", "free", "paid"]),
})
type Values = z.infer<typeof schema>

const ACCESS = [
  { value: "any", label: "Any model (free and paid)" },
  { value: "free", label: "Free models only" },
  { value: "paid", label: "Paid models only" },
]

const PLANS = [
  { value: "free", label: "Free tier" },
  { value: "subscription", label: "Subscription" },
  { value: "paid", label: "Paid API" },
]

function AccountDialog({ open, onOpenChange, editing }: { open: boolean; onOpenChange: (o: boolean) => void; editing: Account | null }) {
  const invalidate = useInvalidate()
  const providers = useProviders()
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    values: editing
      ? { providerId: String(editing.providerId), label: editing.label, apiKey: "", planKind: editing.planKind, modelAccess: editing.modelAccess ?? "any" }
      : { providerId: "", label: "", apiKey: "", planKind: "free", modelAccess: "any" },
  })
  const save = useMutation({
    mutationFn: (v: Values) =>
      editing
        ? api(`/api/accounts/${editing.id}`, { method: "PATCH", json: { label: v.label, planKind: v.planKind, modelAccess: v.modelAccess } })
        : api("/api/accounts", { method: "POST", json: { providerId: Number(v.providerId), label: v.label, apiKey: v.apiKey, planKind: v.planKind, modelAccess: v.modelAccess } }),
    onSuccess: () => {
      invalidate("accounts", "models")
      toast.success(editing ? "Account updated" : "Account added")
      onOpenChange(false)
    },
    onError,
  })
  const chosenProvider = form.watch("providerId")
  const submit = form.handleSubmit((v) => {
    const prov = providers.data?.find((p) => String(p.id) === v.providerId)
    if (!editing && prov && prov.requiresKey !== false && !v.apiKey.trim()) {
      form.setError("apiKey", { message: `${prov.name} needs an API key` })
      return
    }
    save.mutate(v)
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader icon={<KeyRound />}>
          <DialogTitle>{editing ? "Edit account" : "Add account"}</DialogTitle>
          <DialogDescription>{editing ? "Change the label, plan or which models it may serve. Keys can't be viewed or edited; delete and re-add to rotate." : "Keys are encrypted at rest and never shown again."}</DialogDescription>
        </DialogHeader>
        <FieldGroup>
          {!editing && (
            <ProviderSelectField control={form.control} name="providerId" label="Provider" required placeholder="Choose a provider" options={(providers.data ?? []).map((p) => ({ value: String(p.id), label: p.name }))} />
          )}
          <TextField control={form.control} name="label" label="Label" required placeholder="personal-free" />
          {!editing && <TextField control={form.control} name="apiKey" label="API key" required={providers.data?.find((p) => String(p.id) === chosenProvider)?.requiresKey !== false && !!chosenProvider} type="password" autoComplete="new-password" placeholder="sk-…" description="Leave empty for local providers that need no authentication." />}
          <SelectField control={form.control} name="planKind" label="Plan" options={PLANS} description="Used by the free-first strategy." />
          <SelectField control={form.control} name="modelAccess" label="Models to allow" options={ACCESS} description="Requests for other models skip this account." />
        </FieldGroup>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={save.isPending} onClick={submit}>
            {editing ? "Save changes" : "Add account"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type AccountProgress = { id: number; label: string; state: "queued" | "running" | "done"; total: number; done: number; ok: number; failed: number }
type Scope = "all" | "free" | "paid"
type CheckStatus = { running: boolean; phase: "idle" | "syncing" | "testing"; scope: Scope | null; accounts: AccountProgress[]; total: number; done: number; ok: number; failed: number; summary: { accounts: number; tested: number; ok: number; failed: number; disabled: number; enabled: number; stopped: boolean; synced: number; added: number } | null; stopRequested?: boolean }

const SCOPES: { id: Scope; label: string; hint: string }[] = [
  { id: "all", label: "All models", hint: "Every model your accounts list, free and paid. Paid models cost a few tokens each to test." },
  { id: "free", label: "Free only", hint: "Only models that cost nothing, so testing never spends money." },
  { id: "paid", label: "Paid only", hint: "Only models that cost money. Each test is one tiny request (about 16 tokens)." },
]

/** Tests the models of every account in the background; the ones that answer are switched on, the ones that fail are switched off. */
function useCheckStatus() {
  return useQuery({
    queryKey: ["check-status"],
    queryFn: () => api<CheckStatus>("/api/check-status"),
    refetchInterval: (q) => (q.state.data?.running ? 1000 : false),
  })
}

function useStopCheck() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => api("/api/check-stop", { method: "POST" }),
    onSuccess: () => {
      toast.message("Stopping… models already tested keep their result.")
      void qc.invalidateQueries({ queryKey: ["check-status"] })
    },
    onError,
  })
}

export function CheckAllButton() {
  const stop = useStopCheck()
  const qc = useQueryClient()
  const status = useCheckStatus()
  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState<Scope>("all")
  const [sync, setSync] = useState(true)
  const start = useMutation({
    mutationFn: () => api("/api/check-all", { method: "POST", json: { apply: true, sync, scope } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["check-status"] }),
    onError,
  })
  const st = status.data
  const [announced, setAnnounced] = useState(false)
  if (st?.running && announced) setAnnounced(false)
  if (st && !st.running && st.summary && start.isSuccess && !announced) {
    setAnnounced(true)
    const x = st.summary
    toast.success(`${x.stopped ? "Stopped. " : ""}${x.synced ? `Refreshed ${x.synced} accounts${x.added ? ` (${x.added} new models)` : ""}. ` : ""}Tested ${x.tested} models: ${x.ok} working, ${x.failed} failed. Switched on ${x.enabled}, off ${x.disabled}.`, { duration: 9000 })
    void qc.invalidateQueries({ queryKey: ["account-models"] })
    void qc.invalidateQueries({ queryKey: ["accounts"] })
    setOpen(false)
  }
  const busy = !!st?.running
  const pct = st && st.total ? Math.round((st.done / st.total) * 100) : 0
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)} title="Refresh the model lists, test the models and switch on the ones that work">
        {busy ? <Spinner className="animate-spin" /> : <ListChecks />}
        {busy ? (st.phase === "syncing" ? "Refreshing model lists…" : `Checking ${st.done}/${st.total} models`) : "Sync & check models"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader icon={<ListChecks />}>
            <DialogTitle>Sync and check models</DialogTitle>
            <DialogDescription>Fetches each account's current model list, sends every chosen model one tiny test message, switches on the ones that answer and switches off the ones that fail.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Which models to test</Label>
              <Tabs value={scope} onValueChange={(v) => !busy && setScope(v as Scope)}>
                <TabsList className="w-full">
                  {SCOPES.map((o) => (
                    <TabsTrigger key={o.id} value={o.id} disabled={busy}>
                      {o.label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
              <p className="text-sm text-muted-foreground">{SCOPES.find((o) => o.id === scope)?.hint} An account set to free-only or paid-only is only tested on the kind it is allowed to use.</p>
            </div>
            <div className="flex items-start gap-2">
              <Checkbox id="chk-sync" checked={sync} disabled={busy} onCheckedChange={(v) => setSync(v === true)} />
              <Label htmlFor="chk-sync" className="font-normal leading-snug">
                Refresh the model lists first (finds new models and drops removed ones)
              </Label>
            </div>
            {busy && st && (
              <div className="space-y-2">
                <Progress value={st.phase === "syncing" ? 0 : pct} />
                <p className="text-sm text-muted-foreground">
                  {st.phase === "syncing" ? "Refreshing model lists…" : `Tested ${st.done} of ${st.total}: ${st.ok} working, ${st.failed} failed`}
                </p>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {busy ? "Hide (keeps running)" : "Cancel"}
            </Button>
            {busy && (
              <Button variant="destructive" disabled={stop.isPending || st?.stopRequested} onClick={() => stop.mutate()}>
                <Square /> {st?.stopRequested ? "Stopping…" : "Stop"}
              </Button>
            )}
            <Button disabled={busy || start.isPending} onClick={() => start.mutate()}>
              {busy || start.isPending ? <Spinner className="animate-spin" /> : <ListChecks />} Start
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** What you have connected: every account, plus providers that still need a key. */
export function ConnectedList({ onConnect, onBrowse }: { onConnect: (p: Provider) => void; onBrowse: () => void }) {
  const stopCheck = useStopCheck()
  const invalidate = useInvalidate()
  const accounts = useAccounts(5000)
  const providers = useProviders()
  const [dialog, setDialog] = useState<{ open: boolean; editing: Account | null }>({ open: false, editing: null }) // edit only: new accounts have their own page
  const [del, setDel] = useState<Account | null>(null)

  const patch = useMutation({
    mutationFn: (v: { id: number; body: object }) => api(`/api/accounts/${v.id}`, { method: "PATCH", json: v.body }),
    onSuccess: () => invalidate("accounts", "models"),
    onError,
  })
  const test = useMutation({
    mutationFn: (id: number) => api<{ ok: boolean; message: string; ms: number }>(`/api/accounts/${id}/test`, { method: "POST" }),
    onSuccess: (r) => (r.ok ? toast.success(`${r.message} (${r.ms} ms)`) : toast.error(r.message)),
    onError,
  })
  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/accounts/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      invalidate("accounts", "routes", "models")
      toast.success("Account deleted")
      setDel(null)
    },
    onError,
  })

  const check = useCheckStatus().data
  const progress = (a: Account) => {
    const p = check?.accounts?.find((x) => x.id === a.id)
    if (!p || !(check?.running || p.state === "done")) return null
    if (p.state === "queued") return <div className="mt-1 text-xs text-muted-foreground">Waiting: {p.total} models</div>
    if (p.state === "running")
      return (
        <div className="mt-1 flex items-center gap-1 text-xs">
          <Spinner className="size-3 animate-spin" /> Testing {p.done}/{p.total} models
        </div>
      )
    return (
      <div className="mt-1 text-xs text-muted-foreground">
        Checked {p.total}: {p.ok} working{p.failed ? `, ${p.failed} failed` : ""}
      </div>
    )
  }
  const running = check?.running ? check.accounts.find((x) => x.state === "running") : undefined
  const doneAccounts = check?.accounts.filter((x) => x.state === "done").length ?? 0

  const status = (a: Account) => {
    if (!a.enabled) return <Badge variant="outline">Disabled</Badge>
    if (a.cooldownUntil && new Date(a.cooldownUntil) > new Date()) return <Badge variant="destructive">Cooling until {fmtTime(a.cooldownUntil)}</Badge>
    if (a.resting?.length)
      return (
        <Badge variant="outline" title={a.resting.map((r) => `${r.model} until ${fmtTime(r.until)}`).join("\n")}>
          {a.resting.length === 1 ? "1 model resting" : `${a.resting.length} models resting`}
        </Badge>
      )
    return <Badge variant="secondary">Active</Badge>
  }

  const waiting = (providers.data ?? []).filter((p) => !(accounts.data ?? []).some((a) => a.providerId === p.id))

  return (
    <>
      {check?.running && (
        <p className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border bg-muted/40 p-3 text-sm">
          <Spinner className="size-4 animate-spin" />
          {running ? (
            <>
              Testing <strong>{running.label}</strong>: {running.done} of {running.total} models
            </>
          ) : (
            "Starting…"
          )}
          <span className="text-muted-foreground">
            · account {Math.min(doneAccounts + 1, check.accounts.length)} of {check.accounts.length} · {check.done} of {check.total} models in total ({check.ok} working, {check.failed} failed)
          </span>
          <Button size="xs" variant="destructive" className="ml-auto" disabled={stopCheck.isPending || check.stopRequested} onClick={() => stopCheck.mutate()}>
            <Square /> {check.stopRequested ? "Stopping…" : "Stop"}
          </Button>
        </p>
      )}


      {waiting.length > 0 && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {waiting.map((p) => (
            <Card key={p.id} size="sm">
              <CardContent className="flex items-center gap-3">
                <ProviderLogo name={p.name} className="size-8" />
                <Link to="/providers/$id" params={{ id: String(p.id) }} className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{p.name}</span>
                  <span className="block text-xs text-muted-foreground">{p.requiresKey === false ? "Works without a key" : "Needs a key"}</span>
                </Link>
                <Button size="sm" onClick={() => onConnect(p)}>
                  Connect
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {!accounts.data?.length ? (
        waiting.length === 0 && (
          <EmptyState title="Nothing connected yet" hint="Pick a provider and paste its key.">
            <Button onClick={onBrowse}>Add a provider</Button>
          </EmptyState>
        )
      ) : (
        <Card>
          <CardContent className="px-1 sm:px-4">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Account</TableHead>
                  <TableHead className="hidden md:table-cell">Plan</TableHead>
                  <TableHead className="hidden md:table-cell">Models</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>On</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {accounts.data?.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell className="max-w-48 whitespace-normal break-words sm:max-w-none">
                      <div className="flex items-center gap-3">
                        <ProviderLogo name={a.providerName} className="size-8" />
                        <div className="min-w-0">
                          <Link to="/providers/$id" params={{ id: String(a.providerId) }} className="font-medium underline-offset-4 hover:underline">
                            {a.label}
                          </Link>
                          <div className="text-xs text-muted-foreground">
                            {a.providerName}
                            {providers.data?.find((p) => p.id === a.providerId)?.enabled === false ? " · provider off" : ""}
                          </div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <Badge variant="secondary">{a.planKind}</Badge>
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <span className="text-sm text-muted-foreground">{a.modelAccess === "free" ? "Free only" : a.modelAccess === "paid" ? "Paid only" : "Any"}</span>
                    </TableCell>
                    <TableCell>
                      {status(a)}
                      {progress(a)}
                    </TableCell>
                    <TableCell>
                      <Switch checked={a.enabled} onCheckedChange={(enabled) => patch.mutate({ id: a.id, body: { enabled } })} aria-label={`Enable ${a.label}`} />
                    </TableCell>
                    <TableCell className="text-right whitespace-normal">
                      <div className="flex flex-wrap justify-end gap-1">
                        {((a.cooldownUntil && new Date(a.cooldownUntil) > new Date()) || !!a.resting?.length) && (
                          <Button size="sm" variant="outline" onClick={() => patch.mutate({ id: a.id, body: { clearCooldown: true } })}>
                            Clear cooldown
                          </Button>
                        )}
                        <Button size="sm" variant="outline" disabled={test.isPending} onClick={() => test.mutate(a.id)}>
                          <PlugZap /> <span className="max-sm:sr-only">Test</span>
                        </Button>
                        <Button size="icon" variant="ghost" aria-label={`Edit ${a.label}`} onClick={() => setDialog({ open: true, editing: a })}>
                          <Pencil />
                        </Button>
                        <Button size="icon" variant="ghost" aria-label={`Delete ${a.label}`} onClick={() => setDel(a)}>
                          <Trash2 />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {dialog.open && <AccountDialog key={dialog.editing?.id ?? "new"} open onOpenChange={(open) => setDialog((d) => ({ ...d, open }))} editing={dialog.editing} />}
      <ConfirmDialog
        open={!!del}
        onOpenChange={(o) => !o && setDel(null)}
        title={`Delete ${del?.label}?`}
        description="The stored key is removed. Route targets pinned to this account are removed too."
        pending={remove.isPending}
        onConfirm={() => del && remove.mutate(del.id)}
      />
    </>
  )
}
