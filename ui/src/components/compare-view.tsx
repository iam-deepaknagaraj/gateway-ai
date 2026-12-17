import { Spinner } from "@/components/loader"
import { useMemo, useRef, useState } from "react"
import { Columns2, Play, Plus, Square, X } from "lucide-react"
import { API, authHeaders, errorMessage } from "@/lib/api"
import { useModels } from "@/lib/queries"
import { Markdown } from "@/components/chat/markdown"
import { ModelPicker } from "@/components/chat/model-picker"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"

type Result = { state: "idle" | "running" | "done" | "error"; text?: string; ms?: number; provider?: string; model?: string; tin?: number; tout?: number; error?: string }
const KEY = "ai-routes-compare"
const MAX = 4
const dec = (v: string | null) => {
  try {
    return v ? decodeURIComponent(v) : undefined
  } catch {
    return v ?? undefined
  }
}

/** One prompt to several models at once, side by side: the quickest way to see which one is best for you. */
export function CompareView() {
  const models = useModels()
  const [picked, setPicked] = useState<(string | null)[]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) ?? "null")
      if (Array.isArray(v) && v.length >= 2) return v.slice(0, MAX)
    } catch {
      /* first visit */
    }
    return [null, null]
  })
  const [prompt, setPrompt] = useState("")
  const [results, setResults] = useState<Result[]>([])
  const aborts = useRef<AbortController[]>([])
  const running = results.some((r) => r.state === "running")
  const list = useMemo(() => models.data ?? [], [models.data])

  const setPick = (i: number, m: string | null) =>
    setPicked((cur) => {
      const next = cur.map((x, j) => (j === i ? m : x))
      localStorage.setItem(KEY, JSON.stringify(next))
      return next
    })
  const patch = (i: number, r: Result) => setResults((cur) => cur.map((x, j) => (j === i ? r : x)))

  async function runOne(i: number, model: string, ctl: AbortController) {
    const started = Date.now()
    try {
      const r = await fetch(`${API}/api/playground/chat`, {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders() },
        signal: ctl.signal,
        body: JSON.stringify({ model, stream: false, messages: [{ role: "user", content: prompt }] }),
      })
      if (!r.ok) throw new Error(await errorMessage(r))
      const j = await r.json()
      patch(i, {
        state: "done",
        text: j.choices?.[0]?.message?.content ?? "",
        ms: Date.now() - started,
        provider: dec(r.headers.get("x-ai-routes-provider")),
        model: dec(r.headers.get("x-ai-routes-model")),
        tin: j.usage?.prompt_tokens,
        tout: j.usage?.completion_tokens,
      })
    } catch (e) {
      if ((e as Error).name === "AbortError") patch(i, { state: "error", error: "Stopped", ms: Date.now() - started })
      else patch(i, { state: "error", error: e instanceof Error ? e.message : String(e), ms: Date.now() - started })
    }
  }

  function run() {
    const chosen = picked.map((m, i) => ({ m, i })).filter((x): x is { m: string; i: number } => !!x.m)
    if (!prompt.trim() || chosen.length < 1) return
    aborts.current = []
    setResults(picked.map((m) => ({ state: m ? "running" : "idle" })))
    for (const { m, i } of chosen) {
      const ctl = new AbortController()
      aborts.current.push(ctl)
      void runOne(i, m, ctl)
    }
  }

  const fastest = Math.min(...results.filter((r) => r.state === "done" && r.ms).map((r) => r.ms!))

  return (
    <div>
      <p className="mb-3 text-sm text-muted-foreground">Send one prompt to several models at once and read the answers side by side. Each one uses a little of its provider's quota.</p>
      <Card className="mb-4">
        <CardContent className="space-y-3 pt-4">
          <Label htmlFor="cmp-prompt" required>Prompt</Label>
          <Textarea
            id="cmp-prompt"
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Ask anything, for example: Explain recursion to a 10 year old in three sentences."
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) run()
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            {running ? (
              <Button variant="outline" onClick={() => aborts.current.forEach((c) => c.abort())}>
                <Square /> Stop
              </Button>
            ) : (
              <Button onClick={run} disabled={!prompt.trim() || !picked.some(Boolean)}>
                <Play /> Compare
              </Button>
            )}
            <span className="text-xs text-muted-foreground">Ctrl+Enter also runs it. Pick a model in each column below.</span>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {picked.map((m, i) => {
          const r = results[i]
          return (
            <Card key={i} className="min-w-0">
              <CardHeader className="border-b pb-3">
                <div className="flex w-full items-center gap-2">
                  <Badge variant="secondary" className="shrink-0 tabular-nums">{i + 1}</Badge>
                  <ModelPicker models={list} value={m} onChange={(v) => setPick(i, v)} className="min-w-0 flex-1 justify-between border bg-muted/30 text-sm" />
                  {picked.length > 2 && (
                    <Button variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground hover:text-destructive" aria-label="Remove column" title="Remove column" onClick={() => { setPicked((c) => c.filter((_, j) => j !== i)); setResults((c) => c.filter((_, j) => j !== i)) }}>
                      <X />
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3 pt-4 text-sm">
                {!r || r.state === "idle" ? (
                  <p className="text-muted-foreground">{m ? "Ready. Press Compare." : "Choose a model above."}</p>
                ) : r.state === "running" ? (
                  <p className="flex items-center gap-2 text-muted-foreground">
                    <Spinner className="size-4 animate-spin" /> Waiting for the answer…
                  </p>
                ) : r.state === "error" ? (
                  <p className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 break-words text-destructive">{r.error}</p>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-1.5">
                      {r.provider && (
                        <Badge variant="secondary" className="gap-1.5 pl-1">
                          <ProviderLogo name={r.provider} className="size-4" />
                          {r.provider}
                          <span className="font-mono">{r.model}</span>
                        </Badge>
                      )}
                      <Badge variant={r.ms === fastest && results.filter((x) => x.state === "done").length > 1 ? "default" : "secondary"}>{r.ms} ms{r.ms === fastest && results.filter((x) => x.state === "done").length > 1 ? " · fastest" : ""}</Badge>
                      {r.tin != null && r.tout != null && <Badge variant="secondary">{r.tin} in · {r.tout} out</Badge>}
                    </div>
                    <Markdown>{r.text ?? ""}</Markdown>
                  </>
                )}
              </CardContent>
            </Card>
          )
        })}
      </div>
      {picked.length < MAX && (
        <Button variant="outline" className="mt-4" onClick={() => setPicked((c) => [...c, null])}>
          <Plus /> Add a model
        </Button>
      )}
      <p className="mt-4 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Columns2 className="size-3.5" /> Tip: compare a route such as <code>fast</code> against one specific model to see what the route picked.
      </p>
    </div>
  )
}
