import { useMutation } from "@tanstack/react-query"
import { ChevronDown, Download, Gauge, KeyRound, ListChecks, MoreHorizontal, Plus, Search, Trash2, TriangleAlert, Upload, Server } from "lucide-react"
import { useState } from "react"
import { AddKeyDialog } from "@/components/add-key-dialog"
import { ConfirmDialog, EmptyState, PageHeader } from "@/components/common"
import { HashTabs } from "@/components/hash-tabs"
import { ImportKeysDialog } from "@/components/import-keys-dialog"
import { KeyModels } from "@/components/key-models"
import { KeySettings } from "@/components/key-settings"
import { KeysList } from "@/components/keys-list"
import { ProxyCard } from "@/components/proxy-card"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Switch } from "@/components/ui/switch"
import { api, fmtNum, onError } from "@/lib/api"
import { download, exportRows, toCsv, toEnvTemplate, toJson } from "@/lib/export-keys"
import type { Account, Provider } from "@/lib/api-types"
import { useAccounts, useInvalidate, useKeys, useProviders, usePresets } from "@/lib/queries"
import { cn } from "@/lib/utils"

/** A key that can serve right now: switched on and not resting after an error or a limit. */
export const isHealthy = (a: Pick<Account, "enabled" | "cooldownUntil">, now = Date.now()) => a.enabled && !(a.cooldownUntil && new Date(a.cooldownUntil).getTime() > now)

function ProviderRow({ provider, keys, presetId, onAdd }: { provider: Provider; keys: Account[]; presetId?: string; onAdd: (presetId: string) => void }) {
  const invalidate = useInvalidate()
  const [open, setOpen] = useState(false)
  const [pick, setPick] = useState<{ id: number; name: string } | null>(null)
  const [settingsFor, setSettingsFor] = useState<Account | null>(null)
  const [del, setDel] = useState<{ kind: "provider" | "key"; id: number; name: string } | null>(null)
  const healthy = keys.filter((k) => isHealthy(k)).length

  const setProvider = useMutation({
    mutationFn: (enabled: boolean) => api(`/api/providers/${provider.id}`, { method: "PATCH", json: { enabled } }),
    onSuccess: () => invalidate("providers", "models", "routes"),
    onError,
  })
  const setKey = useMutation({
    mutationFn: (v: { id: number; enabled: boolean }) => api(`/api/accounts/${v.id}`, { method: "PATCH", json: { enabled: v.enabled } }),
    onSuccess: () => invalidate("accounts", "models", "routes"),
    onError,
  })
  const remove = useMutation({
    mutationFn: (d: NonNullable<typeof del>) => api(d.kind === "provider" ? `/api/providers/${d.id}` : `/api/accounts/${d.id}`, { method: "DELETE" }),
    onSuccess: () => {
      invalidate("providers", "accounts", "models", "routes")
      setDel(null)
    },
    onError,
  })

  return (
    <li>
      <div className="flex items-center gap-3 px-4 py-2.5">
        <ProviderLogo id={presetId} name={provider.name} />
        <Button type="button" variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open} className="h-auto min-w-0 flex-1 justify-start gap-2 px-1 py-1 text-left font-normal">
          <span className="min-w-0">
            <span className="block truncate font-medium">{provider.name}</span>
            <span className="block text-xs text-muted-foreground">
              {provider.requiresKey === false ? "No key needed" : keys.length === 0 ? "No key yet" : `${keys.length} ${keys.length === 1 ? "key" : "keys"}`}
            </span>
          </span>
          {keys.length > 0 && (
            <Badge variant={healthy === keys.length ? "secondary" : "outline"} className={cn(healthy === keys.length ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400")}>
              {healthy === keys.length ? `${healthy} healthy` : keys.some((k) => k.enabled) ? `${healthy} healthy · ${keys.filter((k) => k.enabled).length - healthy} paused` : "off"}
            </Badge>
          )}
          {keys.length > 0 && <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden />}
        </Button>
        {provider.requiresKey === false ? (
          <Button variant="outline" size="sm" onClick={() => keys[0] && setPick({ id: keys[0].id, name: provider.name })} disabled={!keys[0]}>
            <ListChecks /> Models
          </Button>
        ) : (
          <Button variant="outline" size="sm" onClick={() => onAdd(presetId ?? `custom:${provider.id}`)}>
            <Plus /> Add key
          </Button>
        )}
        <Switch checked={provider.enabled} onCheckedChange={(v) => setProvider.mutate(v)} aria-label={`${provider.name} on or off`} />
      </div>
      {open && (
        <div className="border-t bg-muted/20">
          <ul className="divide-y">
            {keys.map((k) => {
              const resting = !!k.cooldownUntil && new Date(k.cooldownUntil).getTime() > Date.now()
              const state = !k.enabled ? "off" : resting ? "paused" : "healthy"
              const until = k.cooldownUntil ? new Date(k.cooldownUntil).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : ""
              return (
                <li key={k.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-sm sm:pl-16">
                  <Switch size="sm" checked={k.enabled} onCheckedChange={(v) => setKey.mutate({ id: k.id, enabled: v })} aria-label={`${k.label} on or off`} />
                  <span className={cn("size-2 shrink-0 rounded-full", state === "healthy" ? "bg-emerald-500" : state === "paused" ? "bg-amber-500" : "bg-muted-foreground/40")} aria-hidden />
                  <span className="font-mono text-xs">{k.keyHint || (provider.requiresKey === false ? "no key needed" : "no key")}</span>
                  <span className="min-w-0 truncate text-muted-foreground">{k.label}</span>
                  <Badge variant="outline" className={cn(state === "healthy" && "text-emerald-700 dark:text-emerald-400", state === "paused" && "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400")}>
                    {state === "off" ? "Off" : state === "paused" ? `Paused until ${until}` : "Healthy"}
                  </Badge>
                  <Badge variant="secondary" className="tabular-nums" title="Requests in the last 24 hours">
                    {k.usedRpd} {k.usedRpd === 1 ? "request" : "requests"} today
                  </Badge>
                  <span className="ml-auto text-xs text-muted-foreground">added {new Date(k.createdAt).toLocaleDateString([], { month: "short", day: "numeric" })}</span>
                  <DropdownMenu>
                    <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Options for ${k.label}`} />}>
                      <MoreHorizontal />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => setPick({ id: k.id, name: provider.name })}>
                        <ListChecks /> Models and tests
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => setSettingsFor(k)}>
                        <Gauge /> Budget and proxy
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem className="text-destructive" onClick={() => setDel({ kind: "key", id: k.id, name: k.label })}>
                        <Trash2 /> Remove key
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              )
            })}
          </ul>
          <div className="flex items-center justify-between gap-2 border-t px-4 py-2 sm:pl-16">
            {provider.requiresKey === false ? <span /> : (
              <Button variant="ghost" size="sm" onClick={() => onAdd(presetId ?? `custom:${provider.id}`)}>
                <Plus /> Add another key
              </Button>
            )}
            <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" onClick={() => setDel({ kind: "provider", id: provider.id, name: provider.name })}>
              Remove {provider.name} and all its keys
            </Button>
          </div>
        </div>
      )}
      {settingsFor && <KeySettings account={settingsFor} onClose={() => setSettingsFor(null)} />}
      {pick && <KeyModels accountId={pick.id} name={pick.name} onClose={() => setPick(null)} />}
      <ConfirmDialog
        open={!!del}
        onOpenChange={(o) => !o && setDel(null)}
        title={`Remove ${del?.name}?`}
        description={del?.kind === "provider" ? "The provider and every key stored for it are deleted. Models from it stop being used." : "The stored key is deleted. Models that only this key could reach stop being used."}
        confirmLabel="Remove"
        pending={remove.isPending}
        onConfirm={() => del && remove.mutate(del)}
      />
    </li>
  )
}

function useKeyRows() {
  const providers = useProviders()
  const accounts = useAccounts(10_000)
  const presets = usePresets()
  const rows = (providers.data ?? []).map((p) => ({ provider: p, keys: (accounts.data ?? []).filter((a) => a.providerId === p.id), presetId: presets.data?.find((x) => x.name.toLowerCase() === p.name.toLowerCase())?.id }))
  const have = new Set((providers.data ?? []).map((p) => p.name.toLowerCase()))
  const todo = (presets.data ?? []).filter((x) => x.freeTier && x.requiresKey && !have.has(x.name.toLowerCase()))
  return { providers, accounts, presets, rows, todo }
}

const SHOW = [
  { id: "all", label: "All" },
  { id: "yours", label: "Your keys" },
  { id: "free", label: "No key needed" },
  { id: "attention", label: "Needs attention" },
] as const

/** A provider with a resting key, or switched off, or with no key although it needs one. */
const needsAttention = (provider: Provider, keys: Account[]) => !provider.enabled || (provider.requiresKey !== false && !keys.some((k) => isHealthy(k))) || keys.some((k) => k.enabled && !isHealthy(k))

function ProviderKeys({ onAdd }: { onAdd: (presetId: string) => void }) {
  const { providers, accounts, rows } = useKeyRows()
  const [q, setQ] = useState("")
  const [show, setShow] = useState<(typeof SHOW)[number]["id"]>("all")
  const resting = (accounts.data ?? []).filter((a) => a.enabled && !isHealthy(a))
  const needle = q.trim().toLowerCase()
  const shown = rows.filter(
    (r) =>
      (!needle || r.provider.name.toLowerCase().includes(needle) || r.keys.some((k) => k.label.toLowerCase().includes(needle))) &&
      (show === "all" || (show === "yours" && r.provider.requiresKey !== false) || (show === "free" && r.provider.requiresKey === false) || (show === "attention" && needsAttention(r.provider, r.keys))),
  )

  if (providers.isSuccess && rows.length === 0)
    return (
      <EmptyState title="No keys yet" hint="Add a key from any provider. Free ones work too. The gateway finds every model it can run and uses the best one that works.">
        <Button onClick={() => onAdd("")}>
          <KeyRound /> Add your first key
        </Button>
      </EmptyState>
    )

  return (
    <>
      {resting.length > 0 && (
        <div role="status" className="mb-3 flex gap-3 border border-l-4 border-amber-500/40 border-l-amber-500 bg-amber-500/5 p-3 text-sm">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-500" />
          <p>
            {resting.length === 1 ? "1 key is" : `${resting.length} keys are`} resting after an error or a used-up limit and will be tried again on their own:{" "}
            {resting.map((a) => `${a.providerName} · ${a.label}`).join(", ")}.
          </p>
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search providers or keys…" className="pl-9" aria-label="Search providers" />
        </div>
        <Tabs value={show} onValueChange={(v) => setShow(v as typeof show)} className="ml-auto">
          <TabsList>
            {SHOW.map((x) => (
              <TabsTrigger key={x.id} value={x.id}>
                {x.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
      {shown.length === 0 ? (
        <p className="border bg-card p-6 text-center text-sm text-muted-foreground">No provider matches.</p>
      ) : (
        <ul className="divide-y border bg-card">
          {shown.map((r) => (
            <ProviderRow key={r.provider.id} {...r} onAdd={onAdd} />
          ))}
        </ul>
      )}
    </>
  )
}

/** Free providers you have not added yet, with where to get each key. */
function AddProviders({ onAdd }: { onAdd: (presetId: string) => void }) {
  const { todo } = useKeyRows()
  if (todo.length === 0) return <p className="border bg-card p-6 text-center text-sm text-muted-foreground">You have added every free provider in the list.</p>
  return (
    <>
      <p className="mb-3 text-sm text-muted-foreground">These have a free tier. Get a key from the provider, then add it here.</p>
      <ul className="grid border-t border-l bg-card sm:grid-cols-2 lg:grid-cols-3">
        {todo.map((x) => (
          <li key={x.id} className="flex items-center gap-2 border-r border-b px-3 py-2.5 text-sm">
            <ProviderLogo id={x.id} name={x.name} />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{x.name}</span>
              {x.keyUrl && (
                <a href={x.keyUrl} target="_blank" rel="noreferrer" className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">
                  Get a key
                </a>
              )}
            </span>
            <Button variant="outline" size="sm" onClick={() => onAdd(x.id)}>
              <Plus /> Add
            </Button>
          </li>
        ))}
      </ul>
    </>
  )
}

/** The outbound proxy, and what providers say about their own limits. */
function Connection() {
  const accounts = useAccounts(10_000)
  const signals = (accounts.data ?? []).filter((a) => a.rlReqLimit != null || a.rlTokLimit != null)
  return (
    <>
      <ProxyCard />
      <section className="border bg-card p-4 text-sm">
        <h2 className="font-semibold">Quota signals from providers</h2>
        <p className="mt-1 text-xs text-muted-foreground">What each provider itself reported in its rate-limit headers on the last request. Only providers that send these appear here.</p>
        {signals.length === 0 ? (
          <p className="mt-3 text-muted-foreground">No provider has reported a limit yet.</p>
        ) : (
          <ul className="mt-3 divide-y border-t">
            {signals.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 truncate">
                  {a.providerName} · {a.label}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {a.rlReqLimit != null && `${fmtNum(a.rlReqRemaining)} of ${fmtNum(a.rlReqLimit)} requests`}
                  {a.rlReqLimit != null && a.rlTokLimit != null && " · "}
                  {a.rlTokLimit != null && `${fmtNum(a.rlTokRemaining)} of ${fmtNum(a.rlTokLimit)} tokens`}
                  {a.rlResetAt && ` · resets ${new Date(a.rlResetAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}

function Figure({ label, value, hint }: { label: string; value: number; hint: string }) {
  return (
    <div className="p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      <div className="text-xs text-muted-foreground">{hint}</div>
    </div>
  )
}

/** Keys, in one place: the provider keys the gateway uses, and the gateway keys your apps use. */
export function KeysPage() {
  const gateway = useKeys()
  const { providers, accounts, presets, rows, todo } = useKeyRows()
  const [adding, setAdding] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const active = gateway.data?.filter((k) => !k.revokedAt).length
  const all = accounts.data ?? []
  const healthy = all.filter((a) => isHealthy(a)).length
  const resting = all.filter((a) => a.enabled && !isHealthy(a)).length
  const count = (n: number | undefined) => n != null && <span className="text-xs text-muted-foreground tabular-nums">{n}</span>

  return (
    <>
      <PageHeader title="Keys" description="Add the keys you have. The gateway works out which models they unlock and picks the best one for each request.">
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="outline" disabled={!all.length} />}>
            <Download /> Export
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => download("gateway-keys.json", toJson(exportRows(providers.data ?? [], all)), "application/json")}>JSON (no secrets)</DropdownMenuItem>
            <DropdownMenuItem onClick={() => download("gateway-keys.csv", toCsv(exportRows(providers.data ?? [], all)), "text/csv")}>CSV (no secrets)</DropdownMenuItem>
            <DropdownMenuItem onClick={() => download("gateway.env", toEnvTemplate(exportRows(providers.data ?? [], all), presets.data ?? []), "text/plain")}>.env template (blank values)</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant="outline" onClick={() => setImporting(true)}>
          <Upload /> Import .env
        </Button>
        <Button variant="outline" onClick={() => setAdding("custom")}>
          <Server /> Own provider
        </Button>
        <Button onClick={() => setAdding("")}>
          <Plus /> Add key
        </Button>
      </PageHeader>
      <div className="mb-4 grid grid-cols-2 divide-x divide-y border bg-card sm:grid-cols-4 sm:divide-y-0">
        <Figure label="Providers" value={rows.length} hint={`${rows.filter((r) => r.provider.requiresKey === false).length} need no key`} />
        <Figure label="Healthy keys" value={healthy} hint={`of ${all.length} stored`} />
        <Figure label="Resting" value={resting} hint="retried on their own" />
        <Figure label="Gateway keys" value={active ?? 0} hint="used by your apps" />
      </div>
      <HashTabs
        tabs={[
          { id: "providers", label: <>Provider keys {count(rows.length)}</>, content: <ProviderKeys onAdd={setAdding} /> },
          { id: "add", label: <>Free providers {count(todo.length)}</>, content: <AddProviders onAdd={setAdding} /> },
          { id: "gateway", label: <>Gateway keys {count(active)}</>, content: <KeysList /> },
          { id: "connection", label: "Proxy and limits", content: <Connection /> },
        ]}
      />
      {importing && <ImportKeysDialog onClose={() => setImporting(false)} />}
      {adding != null && <AddKeyDialog presetId={adding || undefined} onClose={() => setAdding(null)} />}
    </>
  )
}
