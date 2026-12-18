import { useEffect, useMemo, useRef, useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { CircleCheck, CircleX, FlaskConical, RefreshCw, Square } from "lucide-react"
import { toast } from "sonner"
import { Spinner } from "@/components/loader"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { api, onError } from "@/lib/api"
import { useInvalidate } from "@/lib/queries"

type Row = { id: string; free: boolean | null; enabled: boolean; testStatus?: string | null; testMs?: number | null; testError?: string | null; contextWindow: number | null; tier: "Small" | "Medium" | "Large" | "Frontier"; chat: boolean }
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
type Result = { state: "running" } | { state: "ok" | "fail" | "limited"; ms: number; message?: string }
type TestOut = { ok: boolean; status: number; ms: number; message?: string }

function ResultBadge({ result }: { result: Result | null }) {
  if (!result) return <span className="w-16 text-right text-xs text-muted-foreground">Not tested</span>
  if (result.state === "running") return <span className="w-16 text-right text-xs text-muted-foreground">Testing…</span>
  if (result.state === "ok")
    return (
      <span className="flex w-16 items-center justify-end gap-1 text-xs text-emerald-600 tabular-nums dark:text-emerald-400">
        <CircleCheck className="size-3.5" /> {result.ms} ms
      </span>
    )
  return (
    <span className="flex w-16 items-center justify-end gap-1 text-xs text-amber-600 dark:text-amber-400" title={result.message}>
      <CircleX className="size-3.5" /> {result.state === "limited" ? "Limited" : "Failed"}
    </span>
  )
}

export function KeyModels({ accountId, name, onClose, fresh = false }: { accountId: number; name: string; onClose: () => void; fresh?: boolean }) {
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

  // Tests: one model, or every listed model (a few at a time). A model that fails is unticked; a rate limit is not a failure.
  const [results, setResults] = useState<Record<string, Result>>({})
  const [running, setRunning] = useState(false)
  const stop = useRef(false)
  const testOne = async (id: string) => {
    setResults((r) => ({ ...r, [id]: { state: "running" } }))
    try {
      const out = await api<TestOut>(`/api/accounts/${accountId}/test-model`, { method: "POST", json: { model: id } })
      const limited = !out.ok && (out.status === 429 || /rate.?limit|quota|too many/i.test(out.message ?? ""))
      setResults((r) => ({ ...r, [id]: { state: out.ok ? "ok" : limited ? "limited" : "fail", ms: out.ms, message: out.message } }))
      if (!out.ok && !limited) setOff((cur) => new Set(cur).add(id))
    } catch (e) {
      setResults((r) => ({ ...r, [id]: { state: "fail", ms: 0, message: e instanceof Error ? e.message : "Test failed" } }))
    }
  }
  const testAll = async () => {
    stop.current = false
    setRunning(true)
    const queue = rows.filter((r) => !off.has(r.id)).map((r) => r.id)
    const worker = async () => {
      for (let id = queue.shift(); id && !stop.current; id = queue.shift()) await testOne(id)
    }
    await Promise.all([worker(), worker(), worker()])
    setRunning(false)
    invalidate("ranking")
  }
  const resultOf = (r: Row): Result | null => results[r.id] ?? (r.testStatus === "ok" ? { state: "ok", ms: r.testMs ?? 0 } : r.testStatus === "fail" ? { state: "fail", ms: r.testMs ?? 0, message: r.testError ?? undefined } : null)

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
          <DialogTitle>{fresh ? "Which models should this key serve?" : `${name} models`}</DialogTitle>
          <DialogDescription>
            {fresh ? `Your ${name} key was added and currently serves every model below. ` : "Tick the models this key may serve. "}Untick any this key isn't allowed to use, and the gateway skips it for those. Test them to see which really answer.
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
              <span className="flex items-center gap-2 text-sm text-muted-foreground tabular-nums">
                {chosen} of {rows.length} selected
                {running ? (
                  <Button variant="outline" size="xs" onClick={() => (stop.current = true)}>
                    <Square /> Stop
                  </Button>
                ) : (
                  <Button variant="outline" size="xs" onClick={() => void testAll()} disabled={chosen === 0} title="Send a small test message to every ticked model">
                    <FlaskConical /> Test all
                  </Button>
                )}
              </span>
            </div>
            <ul className="max-h-80 divide-y overflow-y-auto rounded-xl border">
              {rows.map((r) => (
                <li key={r.id} className="flex items-center gap-2 pr-2">
                  <Label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-3 py-2.5 font-normal">
                    <Checkbox checked={!off.has(r.id)} onCheckedChange={(v) => toggle(r.id, !!v)} />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium" title={r.id}>
                      {niceName(r.id)}
                    </span>
                    <Badge variant="secondary">{r.tier}</Badge>
                    {r.contextWindow ? <Badge variant="outline">{ctxLabel(r.contextWindow)}</Badge> : null}
                  </Label>
                  <ResultBadge result={resultOf(r)} />
                  <Button variant="ghost" size="icon-sm" aria-label={`Test ${niceName(r.id)}`} title="Test this model" disabled={results[r.id]?.state === "running"} onClick={() => void testOne(r.id)}>
                    {results[r.id]?.state === "running" ? <Spinner className="animate-spin" /> : <FlaskConical />}
                  </Button>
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
