import { useMutation } from "@tanstack/react-query"
import { ExternalLink, Search } from "lucide-react"
import { useMemo, useState } from "react"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "sonner"
import { api, onError } from "@/lib/api"
import type { Account, Preset, Provider } from "@/lib/api-types"
import { useAccounts, useInvalidate, usePresets, useProviders } from "@/lib/queries"
import { cn } from "@/lib/utils"

/** One key per line; blank lines and lines starting with # are ignored, and so is a repeated key. */
export const splitKeys = (text: string) => [...new Set(text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")))]

/** The first label not yet used for this provider: "Groq", "Groq 2", "Groq 3"… */
export function nextLabel(name: string, accounts: Pick<Account, "label">[]) {
  const taken = new Set(accounts.map((a) => a.label.toLowerCase()))
  let label = name
  for (let n = 2; taken.has(label.toLowerCase()); n++) label = `${name} ${n}`
  return label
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
      const failed: string[] = []
      for (const secret of needsKey ? keys : [""]) {
        try {
          const label = nextLabel(provider.name, mine)
          await api("/api/accounts", { method: "POST", json: { providerId: provider.id, label, apiKey: secret, planKind: preset.freeTier || !needsKey ? "free" : "paid", modelAccess: "any" } })
          mine.push({ label })
          added++
        } catch (e) {
          failed.push(e instanceof Error ? e.message : String(e))
        }
      }
      return { added, failed }
    },
    onSuccess: ({ added, failed }) => {
      invalidate("providers", "accounts", "models", "routes")
      if (added) toast.success(`${added === 1 ? "Key added" : `${added} keys added`}. The models are being found and tested in the background.`)
      if (failed.length) toast.error(`${failed.length} not added: ${failed[0]}`)
      if (added) onClose()
    },
    onError,
  })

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
                <Label>API key{keys.length > 1 ? "s" : ""}</Label>
                <Textarea
                  autoFocus
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={"Paste a key.\nHave several? One per line."}
                  rows={4}
                  spellCheck={false}
                  autoComplete="off"
                  className={cn("font-mono text-xs [-webkit-text-security:disc]")}
                />
                <span className="block text-xs text-muted-foreground">
                  {keys.length > 1 ? `${keys.length} keys will be added, each as its own entry.` : "Stored encrypted on this machine. Paste several to add them all at once."}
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
            {add.isPending ? "Adding…" : count > 1 ? `Add ${count} keys` : needsKey || !preset ? "Add key" : "Add"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
