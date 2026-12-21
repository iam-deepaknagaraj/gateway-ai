import { useState } from "react"
import { Play } from "lucide-react"
import { api } from "@/lib/api"
import { useModelOptions } from "@/lib/model-options"
import { Rate } from "@/components/rate"
import { PromptSelect } from "@/components/prompts"
import { SearchPicker } from "@/components/search-picker"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"

const MAX = 4
type Result = { ok: boolean; ms: number; model: string; provider: string; requestId: string | null; tokensIn: number | null; tokensOut: number | null; answer: string }

/** One prompt, up to four models, answers next to each other. */
export function Compare() {
  const options = useModelOptions()
  const [picked, setPicked] = useState<string[]>([])
  const [system, setSystem] = useState("")
  const [prompt, setPrompt] = useState("")
  const [results, setResults] = useState<Record<string, Result | "running">>({})
  const [asked, setAsked] = useState<string[]>([])
  const running = Object.values(results).includes("running")
  const toggle = (m: string) => setPicked(picked.includes(m) ? picked.filter((x) => x !== m) : picked.length < MAX ? [...picked, m] : picked)

  const run = () => {
    setAsked(picked)
    setResults(Object.fromEntries(picked.map((m) => [m, "running" as const])))
    for (const model of picked)
      api<Result>("/api/playground/test", { method: "POST", json: { model, prompt, system: system.trim() || undefined } })
        .catch((e): Result => ({ ok: false, ms: 0, model, provider: "", requestId: null, tokensIn: null, tokensOut: null, answer: e instanceof Error ? e.message : "Failed" }))
        .then((r) => setResults((all) => ({ ...all, [model]: r })))
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Compare models</CardTitle>
          <CardDescription>Ask up to {MAX} models the same thing. Each one uses its own quota.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label>Models</Label>
            <div className="sm:w-96">
              <SearchPicker options={options} value={picked[0] ?? ""} values={picked} onChange={toggle} title="Models" description={`Pick up to ${MAX}`} placeholder="Choose models" ariaLabel="Models to compare" />
            </div>
            {picked.length > 0 && <p className="font-mono text-xs break-all text-muted-foreground">{picked.join(" · ")}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="compare-system">System prompt (optional)</Label>
            <Textarea id="compare-system" rows={2} value={system} onChange={(e) => setSystem(e.target.value)} />
            <PromptSelect current={system} onPick={setSystem} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="compare-prompt">Message</Label>
            <Textarea id="compare-prompt" rows={4} maxLength={8000} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </div>
          <Button onClick={run} disabled={!picked.length || !prompt.trim() || running}>
            <Play /> {running ? "Running…" : "Compare"}
          </Button>
        </CardContent>
      </Card>
      {asked.length > 0 && (
        <div className="grid gap-4 md:grid-cols-2">
          {asked.map((m) => {
            const r = results[m]
            return (
              <Card key={m}>
                <CardHeader>
                  <CardTitle className="font-mono text-sm break-all">{m}</CardTitle>
                  <CardDescription>{r === "running" || !r ? "Waiting for the answer…" : `${r.provider ? `${r.provider} · ${r.model} · ` : ""}${r.ms} ms · ${(r.tokensIn ?? 0) + (r.tokensOut ?? 0)} tokens`}</CardDescription>
                </CardHeader>
                {r && r !== "running" && (
                  <CardContent className="space-y-2">
                    <p className={`max-h-80 overflow-y-auto text-sm break-words whitespace-pre-wrap ${r.ok ? "" : "text-destructive"}`}>{r.answer}</p>
                    {r.ok && r.requestId && <Rate key={r.requestId} requestId={r.requestId} />}
                  </CardContent>
                )}
              </Card>
            )
          })}
        </div>
      )}
    </div>
  )
}
