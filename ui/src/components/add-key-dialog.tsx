import { useMutation } from "@tanstack/react-query"
import { ExternalLink, Plus, Search } from "lucide-react"
import { useMemo, useState } from "react"
import { KeyModels } from "@/components/key-models"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { toast } from "sonner"
import { api, onError } from "@/lib/api"
import type { Account, Preset, Provider } from "@/lib/api-types"
import { useAccounts, useInvalidate, usePresets, useProviders } from "@/lib/queries"

/** The pasted key, trimmed; empty when nothing was pasted. */
export const splitKeys = (text: string) => (text.trim() ? [text.trim()] : [])

/** The first label not yet used for this provider: "Groq", "Groq 2", "Groq 3"… */
export function nextLabel(name: string, accounts: Pick<Account, "label">[]) {
  const taken = new Set(accounts.map((a) => a.label.toLowerCase()))
  let label = name
  for (let n = 2; taken.has(label.toLowerCase()); n++) label = `${name} ${n}`
  return label
}

const API_TYPES = [
  { id: "openai-compat", label: "OpenAI-compatible", example: "https://api.example.com/v1" },
  { id: "anthropic", label: "Anthropic Messages", example: "https://api.anthropic.com/v1" },
]

/** A provider that is not in the list: your own server, a company gateway or a new service. With `existing`, one more key for it. */
function OwnProvider({ existing, onClose, onBack }: { existing?: Provider; onClose: () => void; onBack?: () => void }) {
  const providers = useProviders()
  const accounts = useAccounts()
  const invalidate = useInvalidate()
  const [name, setName] = useState("")
  const [url, setUrl] = useState("")
  const [type, setType] = useState(API_TYPES[0].id)
  const [secret, setSecret] = useState("")
  const [created, setCreated] = useState<{ id: number; name: string } | null>(null)

  const baseUrl = url.trim().replace(/\/+$/, "")
  const validUrl = /^https?:\/\/[^\s/]+/i.test(baseUrl)
  const taken = !existing && !!providers.data?.some((p) => p.name.toLowerCase() === name.trim().toLowerCase())
  const ready = existing ? !!secret.trim() : !!name.trim() && validUrl && !taken && (type !== "anthropic" || !!secret.trim())

  const add = useMutation({
    mutationFn: async () => {
      const provider = existing ?? (await api<Provider>("/api/providers", { method: "POST", json: { name: name.trim(), baseUrl, type } }))
      const label = nextLabel(provider.name, (accounts.data ?? []).filter((a) => a.providerId === provider.id))
      try {
        const made = await api<{ id: number }>("/api/accounts", {
          method: "POST",
          // no key typed means the server takes none, as most local ones do
          json: { providerId: provider.id, label, apiKey: secret.trim(), planKind: "paid", modelAccess: "any", ...(secret.trim() ? {} : { authMethod: "none" }) },
        })
        return { id: made.id, name: provider.name }
      } catch (e) {
        if (!existing) await api(`/api/providers/${provider.id}`, { method: "DELETE" }) // leave nothing half made
        throw e
      }
    },
    onSuccess: (made) => {
      invalidate("providers", "accounts", "models", "routes")
      toast.success("Added. Now choose its models.")
      setCreated(made)
    },
    onError,
  })
  const submit = () => ready && !add.isPending && add.mutate()

  if (created) return <KeyModels fresh accountId={created.id} name={created.name} onClose={onClose} />

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{existing ? `Add a key for ${existing.name}` : "Add your own provider"}</DialogTitle>
          <DialogDescription>{existing ? "Another key for this provider." : "Any service or local server that speaks the OpenAI or Anthropic API. Its models are found and tested for you."}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4" onKeyDown={(e) => e.key === "Enter" && e.target instanceof HTMLInputElement && submit()}>
          {!existing && (
            <>
              <div className="space-y-1.5 text-sm">
                <Label>Name</Label>
                <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="My provider" />
                {taken && <span className="block text-xs text-destructive">You already have a provider with this name.</span>}
              </div>
              <div className="space-y-1.5 text-sm">
                <Label>API type</Label>
                <Tabs value={type} onValueChange={(v) => setType(String(v))}>
                  <TabsList>
                    {API_TYPES.map((t) => (
                      <TabsTrigger key={t.id} value={t.id}>
                        {t.label}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
              </div>
              <div className="space-y-1.5 text-sm">
                <Label>Base URL</Label>
                <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={API_TYPES.find((t) => t.id === type)?.example} spellCheck={false} />
                <span className="block text-xs text-muted-foreground">The address up to and including /v1, without /chat/completions.</span>
              </div>
            </>
          )}
          <div className="space-y-1.5 text-sm">
            <Label>API key{existing || type === "anthropic" ? "" : " (leave empty if it needs none)"}</Label>
            <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Paste your key here" spellCheck={false} autoComplete="off" />
            <span className="block text-xs text-muted-foreground">Stored encrypted on this machine. Requests and this key are sent to the address above.</span>
          </div>
        </div>
        <DialogFooter>
          {onBack && (
            <Button variant="ghost" className="mr-auto" onClick={onBack}>
              Back
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ready || add.isPending} onClick={submit}>
            {add.isPending ? "Adding…" : existing ? "Add key" : "Add provider"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const rank = (p: Preset) => (p.freeTier ? 0 : 1) + (p.popular ? 0 : 2)

/** Add a key in one step: pick the provider, paste one or several keys. The models are found and tested in the background. */
export function AddKeyDialog({ presetId, onClose }: { presetId?: string; onClose: () => void }) {
  const presets = usePresets()
  const providers = useProviders()
  const accounts = useAccounts()
  const invalidate = useInvalidate()
  const [picked, setPicked] = useState<string | null>(presetId ?? null)
  const [q, setQ] = useState("")
  const [text, setText] = useState("")
  const [params, setParams] = useState<Record<string, string>>({})
  const [created, setCreated] = useState<{ id: number; name: string } | null>(null)

  const all = presets.data ?? []
  const preset = all.find((p) => p.id === picked)
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase()
    return all
      .filter((p) => !n || `${p.name} ${p.id} ${p.description ?? ""}`.toLowerCase().includes(n))
      .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
      .slice(0, 40)
  }, [all, q])

  const keys = splitKeys(text)
  const needsKey = preset?.requiresKey !== false
  const missingParam = (preset?.params ?? []).some((f) => !params[f.key]?.trim())
  const count = needsKey ? keys.length : 1
  const ready = !!preset && count > 0 && !missingParam

  const add = useMutation({
    mutationFn: async () => {
      if (!preset) throw new Error("Pick a provider first")
      const hasParams = !!preset.params?.length
      let provider: Provider | undefined = hasParams ? undefined : providers.data?.find((p) => p.name.toLowerCase() === preset.name.toLowerCase())
      provider ??= await api<Provider>("/api/providers", { method: "POST", json: { preset: preset.id, ...(hasParams ? { params } : {}) } })
      const mine: Pick<Account, "label">[] = (accounts.data ?? []).filter((a) => a.providerId === provider.id)
      let added = 0
      let firstId: number | null = null
      const failed: string[] = []
      for (const secret of needsKey ? keys : [""]) {
        try {
          const label = nextLabel(provider.name, mine)
          const made = await api<{ id: number }>("/api/accounts", { method: "POST", json: { providerId: provider.id, label, apiKey: secret, planKind: preset.freeTier || !needsKey ? "free" : "paid", modelAccess: preset.freeTier ? "free" : "any" } })
          mine.push({ label })
          firstId ??= made.id
          added++
        } catch (e) {
          failed.push(e instanceof Error ? e.message : String(e))
        }
      }
      return { added, failed, firstId, name: provider.name }
    },
    onSuccess: ({ added, failed, firstId, name }) => {
      invalidate("providers", "accounts", "models", "routes")
      if (added) toast.success(`${added === 1 ? "Key added" : `${added} keys added`}. Now choose its models.`)
      if (failed.length) toast.error(`${failed.length} not added: ${failed[0]}`)
      if (added === 1 && firstId != null) setCreated({ id: firstId, name })
      else if (added) onClose()
    },
    onError,
  })

  if (created) return <KeyModels fresh accountId={created.id} name={created.name} onClose={onClose} />

  // "custom" adds a new one; "custom:<id>" adds a key to one you made earlier
  if (picked?.startsWith("custom")) {
    const existing = providers.data?.find((p) => `custom:${p.id}` === picked)
    if (picked !== "custom" && !existing) return null // still loading
    return <OwnProvider existing={existing} onClose={onClose} onBack={presetId ? undefined : () => setPicked(null)} />
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{preset ? (needsKey ? `Add a key for ${preset.name}` : `Add ${preset.name}`) : "Add a key"}</DialogTitle>
          <DialogDescription>{preset ? (needsKey ? "Paste the key from the provider. Everything it can run is found and switched on for you." : "Everything it can run is found and switched on for you.") : "Pick the provider the key is from. Free ones are listed first."}</DialogDescription>
        </DialogHeader>

        {!preset ? (
          <div className="space-y-3">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${all.length || ""} providers`} className="pl-9" aria-label="Search providers" />
            </div>
            <Button type="button" variant="outline" onClick={() => setPicked("custom")} className="h-auto w-full justify-start gap-3 px-2 py-2 text-left font-normal">
              <Plus className="size-5" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">Your own provider</span>
                <span className="block truncate text-xs text-muted-foreground">Not in the list? Enter its address and key.</span>
              </span>
            </Button>
            <ul className="max-h-72 space-y-1 overflow-y-auto" aria-label="Providers">
              {shown.map((p) => (
                <li key={p.id}>
                  <Button type="button" variant="ghost" onClick={() => setPicked(p.id)} className="h-auto w-full justify-start gap-3 px-2 py-2 text-left font-normal">
                    <ProviderLogo id={p.id} name={p.name} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{p.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">{p.description ?? p.note ?? p.baseUrl}</span>
                    </span>
                    {p.freeTier && <Badge variant="secondary">Free tier</Badge>}
                    {!p.requiresKey && <Badge variant="outline">No key</Badge>}
                  </Button>
                </li>
              ))}
              {!shown.length && <li className="px-2 py-6 text-center text-sm text-muted-foreground">No provider matches “{q}”.</li>}
            </ul>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-lg bg-muted/50 p-2">
              <ProviderLogo id={preset.id} name={preset.name} />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{preset.name}</span>
              {!presetId && (
                <Button variant="ghost" size="sm" onClick={() => setPicked(null)}>
                  Change
                </Button>
              )}
            </div>
            {(preset.params ?? []).map((f) => (
              <div key={f.key} className="space-y-1.5 text-sm">
                <Label>{f.label}</Label>
                <Input value={params[f.key] ?? ""} onChange={(e) => setParams({ ...params, [f.key]: e.target.value })} placeholder={f.placeholder} />
              </div>
            ))}
            {needsKey ? (
              <div className="space-y-1.5 text-sm">
                <Label>API key</Label>
                <Input autoFocus type="password" value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste your key here" spellCheck={false} autoComplete="off" onKeyDown={(e) => e.key === "Enter" && ready && !add.isPending && add.mutate()} />
                <span className="block text-xs text-muted-foreground">
                  Stored encrypted on this machine.
                  {preset.keyUrl && (
                    <>
                      {" "}
                      <a href={preset.keyUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-primary underline-offset-2 hover:underline">
                        Get a key <ExternalLink className="size-3" />
                      </a>
                    </>
                  )}
                </span>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{preset.name} needs no key. It will be added as it is.</p>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ready || add.isPending} onClick={() => add.mutate()}>
            {add.isPending ? "Adding…" : needsKey || !preset ? "Add key" : "Add"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
