import { useMutation } from "@tanstack/react-query"
import { useMemo, useState } from "react"
import { toast } from "sonner"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { nextLabel } from "@/components/add-key-dialog"
import { api, onError } from "@/lib/api"
import type { Account, Provider } from "@/lib/api-types"
import { mask, readEnv } from "@/lib/env-import"
import { useAccounts, useInvalidate, usePresets, useProviders } from "@/lib/queries"

/** Paste a .env file: see which lines are provider keys, then add the ones you want. The pasted text stays in this window and is never stored. */
export function ImportKeysDialog({ onClose }: { onClose: () => void }) {
  const invalidate = useInvalidate()
  const presets = usePresets()
  const providers = useProviders()
  const accounts = useAccounts()
  const [text, setText] = useState("")
  const [skip, setSkip] = useState<Set<number>>(new Set())
  const lines = useMemo(() => readEnv(text, presets.data ?? []), [text, presets.data])
  const keyLines = lines.map((l, i) => ({ ...l, i })).filter((l) => l.preset)
  const chosen = keyLines.filter((l) => !skip.has(l.i))

  const run = useMutation({
    mutationFn: async () => {
      let added = 0
      const failed: string[] = []
      const known = [...(providers.data ?? [])]
      const have: Pick<Account, "label" | "providerId">[] = [...(accounts.data ?? [])]
      for (const l of chosen) {
        const preset = l.preset!
        try {
          let provider: Provider | undefined = known.find((p) => p.name.toLowerCase() === preset.name.toLowerCase())
          if (!provider) {
            provider = await api<Provider>("/api/providers", { method: "POST", json: { preset: preset.id } })
            known.push(provider)
          }
          const label = nextLabel(provider.name, have.filter((a) => a.providerId === provider!.id))
          await api("/api/accounts", { method: "POST", json: { providerId: provider.id, label, apiKey: l.value, planKind: preset.freeTier ? "free" : "paid", modelAccess: preset.freeTier ? "free" : "any" } })
          have.push({ label, providerId: provider.id })
          added++
        } catch (e) {
          failed.push(`${preset.name}: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      return { added, failed }
    },
    onSuccess: ({ added, failed }) => {
      invalidate("providers", "accounts", "models", "routes")
      if (added) toast.success(added === 1 ? "1 key added" : `${added} keys added`)
      if (failed.length) toast.error(`${failed.length} not added: ${failed[0]}`)
      if (!failed.length) onClose()
    },
    onError,
  })

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Import keys from a .env file</DialogTitle>
          <DialogDescription>Paste the file. Lines like GROQ_API_KEY=… are matched to a provider. Nothing is added until you press Add, and the text is never saved.</DialogDescription>
        </DialogHeader>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} placeholder={"GROQ_API_KEY=…\nGEMINI_API_KEY=…"} aria-label="Contents of a .env file" className="font-mono text-xs" spellCheck={false} />
        {lines.length > 0 && (
          <ul className="grid gap-1 text-sm" aria-label="What was found">
            {lines.map((l, i) => (
              <li key={i} className="flex items-center gap-2 rounded-lg border px-2 py-1.5">
                {l.preset ? <ProviderLogo id={l.preset.id} name={l.preset.name} className="size-6" /> : <span className="size-6" />}
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-mono text-xs">{l.name}</span> <span className="text-muted-foreground">{mask(l.value)}</span>
                </span>
                {l.preset ? (
                  <Button variant={skip.has(i) ? "outline" : "secondary"} size="sm" aria-pressed={!skip.has(i)} onClick={() => setSkip(new Set(skip.has(i) ? [...skip].filter((x) => x !== i) : [...skip, i]))}>
                    {skip.has(i) ? "Skipped" : `Add to ${l.preset.name}`}
                  </Button>
                ) : (
                  <Badge variant="outline">Not a known provider key</Badge>
                )}
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={chosen.length === 0 || run.isPending} onClick={() => run.mutate()}>
            Add {chosen.length || ""} {chosen.length === 1 ? "key" : "keys"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
