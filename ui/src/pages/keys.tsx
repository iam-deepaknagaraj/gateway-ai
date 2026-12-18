import { useMutation } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ChevronDown, KeyRound, Plus, Trash2 } from "lucide-react"
import { useState } from "react"
import { AddKeyDialog } from "@/components/add-key-dialog"
import { ConfirmDialog, EmptyState, PageHeader } from "@/components/common"
import { HashTabs } from "@/components/hash-tabs"
import { KeysList } from "@/components/keys-list"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { api, onError } from "@/lib/api"
import type { Account, Provider } from "@/lib/api-types"
import { useAccounts, useInvalidate, useKeys, useProviders, usePresets } from "@/lib/queries"
import { cn } from "@/lib/utils"

/** A key that can serve right now: switched on and not resting after an error or a limit. */
export const isHealthy = (a: Pick<Account, "enabled" | "cooldownUntil">, now = Date.now()) => a.enabled && !(a.cooldownUntil && new Date(a.cooldownUntil).getTime() > now)

function ProviderRow({ provider, keys, presetId, onAdd }: { provider: Provider; keys: Account[]; presetId?: string; onAdd: (presetId: string) => void }) {
  const invalidate = useInvalidate()
  const [open, setOpen] = useState(false)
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
    <li className="rounded-xl border bg-card/60">
      <div className="flex items-center gap-3 p-3">
        <ProviderLogo id={presetId} name={provider.name} />
        <Button type="button" variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open} className="h-auto min-w-0 flex-1 justify-start gap-2 px-1 py-1 text-left font-normal">
          <span className="min-w-0">
            <span className="block truncate font-medium">{provider.name}</span>
            <span className="block text-xs text-muted-foreground">
              {keys.length === 0 ? (provider.requiresKey === false ? "No key needed" : "No key yet") : `${keys.length} ${keys.length === 1 ? "key" : "keys"}`}
            </span>
          </span>
          {keys.length > 0 && (
            <Badge variant={healthy === keys.length ? "secondary" : "outline"} className={cn(healthy === keys.length ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400")}>
              {healthy} healthy
            </Badge>
          )}
          {keys.length > 0 && <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden />}
        </Button>
        <Button variant="outline" size="sm" onClick={() => onAdd(presetId ?? "")} disabled={!presetId}>
          <Plus /> Add key
        </Button>
        <Switch checked={provider.enabled} onCheckedChange={(v) => setProvider.mutate(v)} aria-label={`${provider.name} on or off`} />
      </div>
      {open && (
        <ul className="divide-y border-t">
          {keys.map((k) => (
            <li key={k.id} className="flex items-center gap-3 px-3 py-2 pl-15 text-sm">
              <Link to="/accounts/$id" params={{ id: String(k.id) }} className="min-w-0 flex-1 truncate underline-offset-4 hover:underline" title="Choose models, limits and prices for this key">
                {k.label}
              </Link>
              <span className={cn("text-xs", isHealthy(k) ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400")}>{!k.enabled ? "Off" : isHealthy(k) ? "Healthy" : "Resting"}</span>
              <Switch size="sm" checked={k.enabled} onCheckedChange={(v) => setKey.mutate({ id: k.id, enabled: v })} aria-label={`${k.label} on or off`} />
              <Button variant="ghost" size="icon-sm" className="text-muted-foreground hover:text-destructive" aria-label={`Remove ${k.label}`} onClick={() => setDel({ kind: "key", id: k.id, name: k.label })}>
                <Trash2 />
              </Button>
            </li>
          ))}
          <li className="flex justify-end px-3 py-2">
            <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" onClick={() => setDel({ kind: "provider", id: provider.id, name: provider.name })}>
              Remove {provider.name} and all its keys
            </Button>
          </li>
        </ul>
      )}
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

function ProviderKeys() {
  const providers = useProviders()
  const accounts = useAccounts(10_000)
  const presets = usePresets()
  const [adding, setAdding] = useState<string | null>(null)
  const rows = (providers.data ?? []).map((p) => ({ provider: p, keys: (accounts.data ?? []).filter((a) => a.providerId === p.id), presetId: presets.data?.find((x) => x.name.toLowerCase() === p.name.toLowerCase())?.id }))

  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button onClick={() => setAdding("")}>
          <Plus /> Add key
        </Button>
      </div>
      {providers.isSuccess && rows.length === 0 ? (
        <EmptyState title="No keys yet" hint="Add a key from any provider. Free ones work too. The gateway finds every model it can run and uses the best one that works.">
          <Button onClick={() => setAdding("")}>
            <KeyRound /> Add your first key
          </Button>
        </EmptyState>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <ProviderRow key={r.provider.id} {...r} onAdd={(id) => setAdding(id)} />
          ))}
        </ul>
      )}
      {adding != null && <AddKeyDialog presetId={adding || undefined} onClose={() => setAdding(null)} />}
    </>
  )
}

/** Keys, in one place: the provider keys the gateway uses, and the gateway keys your apps use. */
export function KeysPage() {
  const gateway = useKeys()
  const active = gateway.data?.filter((k) => !k.revokedAt).length
  return (
    <>
      <PageHeader title="Keys" description="Add the keys you have. The gateway works out which models they unlock and picks the best one for each request." />
      <HashTabs
        tabs={[
          { id: "providers", label: "Provider keys", content: <ProviderKeys /> },
          { id: "gateway", label: <>Gateway keys {active != null && <span className="text-xs text-muted-foreground tabular-nums">{active}</span>}</>, content: <KeysList /> },
        ]}
      />
    </>
  )
}
