import { useEffect, useMemo, useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { RefreshCw } from "lucide-react"
import { toast } from "sonner"
import { Spinner } from "@/components/loader"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { api, onError } from "@/lib/api"
import { useInvalidate } from "@/lib/queries"

type Row = { id: string; free: boolean | null; enabled: boolean; contextWindow: number | null; tier: "Small" | "Medium" | "Large" | "Frontier"; chat: boolean }
type Models = { details: Row[]; syncError: string | null; provider: string; planKind: string }

const WORDS: Record<string, string> = { gpt: "GPT", oss: "OSS", llama: "Llama", qwen: "Qwen", qwq: "QwQ", glm: "GLM", gemma: "Gemma", gemini: "Gemini", mistral: "Mistral", mixtral: "Mixtral", deepseek: "DeepSeek", kimi: "Kimi", nemotron: "Nemotron", it: "IT", vl: "VL", moe: "MoE", r1: "R1", v3: "V3" }
const DROP = new Set(["versatile", "instruct", "chat", "latest", "free"])

/** "meta-llama/llama-3.3-70b-versatile" becomes "Llama 3.3 70B", "openai/gpt-oss-120b:free" becomes "GPT-OSS 120B (free)". */
function niceName(id: string) {
  const free = id.endsWith(":free")
  const base = id.slice(id.lastIndexOf("/") + 1).replace(/:free$/, "")
  const words = base
    .split(/[-_\s]+/)
    .filter((w) => w && !DROP.has(w.toLowerCase()))
    .map((w) => {
      const lw = w.toLowerCase()
      if (WORDS[lw]) return WORDS[lw]
      if (/^\d+(\.\d+)?[bkm]$/i.test(w)) return w.toUpperCase() // 70b -> 70B
      return /^[a-z]/.test(w) ? w[0].toUpperCase() + w.slice(1) : w
    })
  const text = words.join(" ").replace(/GPT OSS/, "GPT-OSS")
  if (!text) return id // nothing readable left, so show the model id as the provider names it
  return free ? `${text} (free)` : text
}
const ctxLabel = (n: number) => (n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M ctx` : n >= 1000 ? `${Math.round(n / 1000)}K ctx` : `${n} ctx`)

/**
 * Shown right after a key is added: choose which models this key may serve. On a free plan it lists the free chat models
 * (the ones worth choosing between); "Show all" adds the rest. Everything listed starts ticked.
 */
export function KeyModels({ accountId, name, onClose }: { accountId: number; name: string; onClose: () => void }) {
  const invalidate = useInvalidate()
  const [tries, setTries] = useState(0) // each retry asks the provider again instead of reusing what was found
  const q = useQuery({ queryKey: ["account-models", accountId, tries], queryFn: () => api<Models>(`/api/accounts/${accountId}/models${tries ? "?refresh=1" : ""}`), retry: false })
  const [everything, setEverything] = useState(false)
  const [off, setOff] = useState<Set<string>>(new Set())

  const every = useMemo(() => q.data?.details ?? [], [q.data])
  const free = q.data?.planKind === "free"
  // Some providers (OpenRouter) mark which of their models are free; when they do, a free plan lists only those. Others (Groq) are free as a whole.
  const marksFree = every.some((r) => r.free === true)
  const relevant = useMemo(() => every.filter((r) => r.chat && (!free || !marksFree || r.free === true)), [every, free, marksFree])
  const rows = everything ? every : relevant
  const hidden = every.length - relevant.length

  useEffect(() => setOff(new Set(every.filter((r) => !r.enabled).map((r) => r.id))), [every])

  const chosen = rows.filter((r) => !off.has(r.id)).length
  const all = rows.length > 0 && chosen === rows.length
  const toggle = (id: string, on: boolean) =>
    setOff((cur) => {
      const next = new Set(cur)
      if (on) next.delete(id)
      else next.add(id)
      return next
    })
  const setAll = (on: boolean) =>
    setOff((cur) => {
      const next = new Set(cur)
      for (const r of rows) {
        if (on) next.delete(r.id)
        else next.add(r.id)
      }
      return next
    })

  const save = useMutation({
    mutationFn: async () => {
      // Only the models on screen are changed; the ones left out of the list keep the state they have.
      const turnOff = rows.filter((r) => off.has(r.id) && r.enabled).map((r) => r.id)
      const turnOn = rows.filter((r) => !off.has(r.id) && !r.enabled).map((r) => r.id)
      if (turnOff.length) await api(`/api/accounts/${accountId}/models`, { method: "PATCH", json: { models: turnOff, enabled: false } })
      if (turnOn.length) await api(`/api/accounts/${accountId}/models`, { method: "PATCH", json: { models: turnOn, enabled: true } })
    },
    onSuccess: () => {
      invalidate("ranking", "models", "accounts", "account-models")
      toast.success(`${chosen} of ${rows.length} models on for ${name}`)
      onClose()
    },
    onError,
  })

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Which models should this key serve?</DialogTitle>
          <DialogDescription>
            Your {name} key was added and currently serves every model below. Untick any this key isn't allowed to use. The gateway will skip it for those.
          </DialogDescription>
        </DialogHeader>

        {q.isLoading ? (
          <p className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <Spinner className="size-4 animate-spin" /> Finding the models this key can use…
          </p>
        ) : rows.length === 0 ? (
          <div className="space-y-3 py-4">
            <p className="text-sm text-muted-foreground">{q.error instanceof Error ? q.error.message : (q.data?.syncError ?? "No models found yet. They will appear on the Models page once the provider lists them.")}</p>
            <Button variant="outline" size="sm" disabled={q.isFetching} onClick={() => setTries(tries + 1)}>
              {q.isFetching ? <Spinner className="animate-spin" /> : <RefreshCw />} Try again
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <Label className="flex items-center gap-2 font-medium">
                <Checkbox checked={all} onCheckedChange={(v) => setAll(!!v)} /> Select all
              </Label>
              <span className="text-sm text-muted-foreground tabular-nums">
                {chosen} of {rows.length} selected
              </span>
            </div>
            <ul className="max-h-80 divide-y overflow-y-auto rounded-xl border">
              {rows.map((r) => (
                <li key={r.id}>
                  <Label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 font-normal">
                    <Checkbox checked={!off.has(r.id)} onCheckedChange={(v) => toggle(r.id, !!v)} />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium" title={r.id}>
                      {niceName(r.id)}
                    </span>
                    <Badge variant="secondary">{r.tier}</Badge>
                    {r.contextWindow ? <Badge variant="outline">{ctxLabel(r.contextWindow)}</Badge> : null}
                  </Label>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              {all ? "Everything selected: nothing is changed, and models the provider adds later will use this key too." : "Unticked models are switched off for this key."}
              {hidden > 0 && (
                <>
                  {" "}
                  <Button variant="link" size="xs" className="h-auto p-0 text-xs" onClick={() => setEverything(!everything)}>
                    {everything ? "Show only the free chat models" : `Show all ${every.length} models`}
                  </Button>
                </>
              )}
            </p>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Not now
          </Button>
          <Button disabled={save.isPending || rows.length === 0 || chosen === 0} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
