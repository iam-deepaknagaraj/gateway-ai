import { GatewayLoader } from "@/components/loader"
import { useEffect, useState } from "react"
import { Link, useNavigate, useParams } from "@tanstack/react-router"
import { useMutation } from "@tanstack/react-query"
import { ArrowLeft, ExternalLink, KeyRound, Plug, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { api, onError } from "@/lib/api"
import { authBadge } from "@/components/auth-picker"
import { ConnectDialog } from "@/components/connect-dialog"
import { useAccounts, useInvalidate, usePresets, useProviders } from "@/lib/queries"
import { ConfirmDialog, EmptyState } from "@/components/common"
import { AccountManager } from "@/pages/account-detail"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"

/** Everything for one provider on one page: what it is, connect a key, then manage that account's models. */
export function ProviderDetailPage() {
  const { id } = useParams({ strict: false }) as { id: string }
  const navigate = useNavigate()
  const invalidate = useInvalidate()
  const providers = useProviders()
  const presets = usePresets()
  const accounts = useAccounts()
  const [adding, setAdding] = useState(false)
  const [del, setDel] = useState(false)
  const [delAcc, setDelAcc] = useState<number | null>(null)
  const [selected, setSelected] = useState<number | null>(null)

  const provider = providers.data?.find((p) => String(p.id) === id)
  const preset = presets.data?.find((p) => p.name.toLowerCase() === provider?.name.toLowerCase())
  const mine = (accounts.data ?? []).filter((a) => String(a.providerId) === id)
  const current = mine.find((a) => a.id === selected) ?? mine[0]

  useEffect(() => {
    if (selected === null && mine[0]) setSelected(mine[0].id)
  }, [mine[0]?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api(`/api/providers/${id}`, { method: "PATCH", json: { enabled } }),
    onSuccess: () => invalidate("providers", "models"),
    onError,
  })
  const patchAccount = useMutation({
    mutationFn: (v: { id: number; enabled: boolean }) => api(`/api/accounts/${v.id}`, { method: "PATCH", json: { enabled: v.enabled } }),
    onSuccess: () => invalidate("accounts", "models"),
    onError,
  })
  const removeAccount = useMutation({
    mutationFn: (accId: number) => api(`/api/accounts/${accId}`, { method: "DELETE" }),
    onSuccess: () => {
      invalidate("accounts", "routes", "models")
      toast.success("Account deleted")
      setDelAcc(null)
      setSelected(null)
    },
    onError,
  })
  const removeProvider = useMutation({
    mutationFn: () => api(`/api/providers/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      invalidate("providers", "accounts", "routes", "models")
      toast.success("Provider deleted")
      void navigate({ to: "/providers" })
    },
    onError,
  })

  if (providers.isPending) return <GatewayLoader />
  if (!provider)
    return (
      <EmptyState title="Provider not found" hint="It may have been deleted.">
        <Link to="/providers" className={buttonVariants({ variant: "outline" })}>
          Back to providers
        </Link>
      </EmptyState>
    )

  const requiresKey = provider.requiresKey !== false
  return (
    <div className="flex flex-col gap-6">
      <Link to="/providers" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "self-start")}>
        <ArrowLeft /> Providers
      </Link>

      <Card>
        <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <ProviderLogo name={provider.name} className="size-14" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight">{provider.name}</h1>
              <Badge variant={requiresKey ? "outline" : "secondary"}>{authBadge(provider.auth, requiresKey)}</Badge>
              {preset?.freeTier && <Badge variant="secondary">Free tier</Badge>}
              {!provider.enabled && <Badge variant="destructive">Disabled</Badge>}
            </div>
            {preset?.description && <p className="mt-2 max-w-3xl text-sm text-muted-foreground">{preset.description}</p>}
            {preset?.setup && (
              <p className="mt-2 max-w-3xl rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
                <span className="font-medium">To make it work: </span>
                {preset.setup}
              </p>
            )}
            <p className="mt-2 text-xs break-all text-muted-foreground">{provider.baseUrl}</p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {preset?.website && (
                <a href={preset.website} target="_blank" rel="noreferrer noopener" className={buttonVariants({ variant: "outline", size: "sm" })}>
                  <ExternalLink /> Website
                </a>
              )}
              {preset?.keyUrl && requiresKey && (
                <a href={preset.keyUrl} target="_blank" rel="noreferrer noopener" className={buttonVariants({ variant: "outline", size: "sm" })}>
                  <KeyRound /> Get an API key
                </a>
              )}
            </div>
          </div>
          <div className="flex items-center gap-3 sm:flex-col sm:items-end">
            <span className="flex items-center gap-2 text-sm">
              <Switch id="prov-enabled" checked={provider.enabled} onCheckedChange={(v) => toggle.mutate(v)} aria-label="Provider enabled" />
              <Label htmlFor="prov-enabled">Enabled</Label>
            </span>
            <Button variant="ghost" size="sm" className="text-destructive" onClick={() => setDel(true)}>
              <Trash2 /> Delete provider
            </Button>
          </div>
        </CardContent>
      </Card>

      {mine.length === 0 ? (
        <EmptyState title="Not connected yet" hint={requiresKey ? "Add a key to start using this provider." : "This provider works without a key."}>
          <Button onClick={() => setAdding(true)}>
            <Plug /> Connect
          </Button>
        </EmptyState>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {mine.map((a) => (
              <Button key={a.id} variant={a.id === current?.id ? "secondary" : "outline"} size="sm" onClick={() => setSelected(a.id)} className={cn(!a.enabled && "opacity-60")}>
                {a.label}
              </Button>
            ))}
            <Button variant="ghost" size="sm" onClick={() => setAdding(true)}>
              <Plus /> Add key
            </Button>
            {current && (
              <span className="ml-auto flex items-center gap-3">
                <span className="flex items-center gap-2 text-sm">
                  <Switch id="acc-enabled" checked={current.enabled} onCheckedChange={(v) => patchAccount.mutate({ id: current.id, enabled: v })} aria-label="Account enabled" />
                  <Label htmlFor="acc-enabled">Account on</Label>
                </span>
                <Button variant="ghost" size="icon-sm" aria-label={`Delete ${current.label}`} onClick={() => setDelAcc(current.id)}>
                  <Trash2 />
                </Button>
              </span>
            )}
          </div>
          {current && <AccountManager key={current.id} id={String(current.id)} embedded />}
        </>
      )}

      {adding && <ConnectDialog provider={provider} onClose={() => { setAdding(false); setSelected(null) }} />}

      <ConfirmDialog open={del} onOpenChange={setDel} title={`Delete ${provider.name}?`} description="Its accounts and any route targets using it are deleted too. This cannot be undone." onConfirm={() => removeProvider.mutate()} pending={removeProvider.isPending} />
      <ConfirmDialog open={delAcc !== null} onOpenChange={(o) => !o && setDelAcc(null)} title="Delete this account?" description="Its key and saved model settings are removed. Route targets pinned to it fall back to the provider's other accounts." onConfirm={() => delAcc !== null && removeAccount.mutate(delAcc)} pending={removeAccount.isPending} />
    </div>
  )
}
