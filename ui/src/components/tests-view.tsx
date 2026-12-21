import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Play, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { EmptyState, SubHeader } from "@/components/common"
import { Pager, usePaged } from "@/components/pager"
import { Rate } from "@/components/rate"
import { SearchPicker } from "@/components/search-picker"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { api, fmtNum, onError } from "@/lib/api"
import { useModelOptions } from "@/lib/model-options"

type TestPrompt = { id: string; name: string; prompt: string; expect: string }
type Result = { ok: boolean; ms: number; model: string; provider: string; requestId: string | null; tokensIn: number | null; tokensOut: number | null; answer: string; passed: boolean | null }
type Run = { key: string; prompt: string; asked: string; result: Result; before?: Pick<Result, "ms" | "tokensIn" | "tokensOut"> }

// the last run of every prompt on every model, so the next run can show what changed
const STORE = "gateway-test-runs"
const lastRuns = (): Run[] => {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? "[]") as Run[]
  } catch {
    return []
  }
}
const tokens = (r: Pick<Result, "tokensIn" | "tokensOut">) => (r.tokensIn == null && r.tokensOut == null ? null : (r.tokensIn ?? 0) + (r.tokensOut ?? 0))
const change = (now: number | null, before: number | null) => (now == null || before == null || now === before ? "" : ` (${now > before ? "+" : ""}${fmtNum(now - before)})`)

function Ratings() {
  const q = useQuery({ queryKey: ["feedback-summary"], queryFn: () => api<{ model: string; up: number; down: number }[]>("/api/feedback-summary") })
  const paged = usePaged(q.data ?? [])
  return (
    <Card>
      <CardHeader>
        <CardTitle>Ratings by model</CardTitle>
        <CardDescription>From the thumbs in the Playground, here and on requests, and from apps that send feedback.</CardDescription>
      </CardHeader>
      <CardContent>
        {!q.data?.length ? (
          <p className="text-sm text-muted-foreground">Nothing rated yet.</p>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Model</TableHead>
                  <TableHead className="text-right">Good</TableHead>
                  <TableHead className="text-right">Bad</TableHead>
                  <TableHead className="text-right">Good share</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paged.rows.map((r) => (
                  <TableRow key={r.model}>
                    <TableCell className="max-w-64 truncate font-medium" title={r.model}>{r.model}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmtNum(r.up)}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmtNum(r.down)}</TableCell>
                    <TableCell className="text-right tabular-nums">{Math.round((r.up / (r.up + r.down)) * 100)}%</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Pager {...paged.pager} />
          </>
        )}
      </CardContent>
    </Card>
  )
}

/** Your own prompts, run against the models you pick: compare answers, time and tokens before and after a change. */
export function TestsView() {
  const qc = useQueryClient()
  const options = useModelOptions()
  const prompts = useQuery({ queryKey: ["test-prompts"], queryFn: () => api<TestPrompt[]>("/api/test-prompts") })
  const [draft, setDraft] = useState({ name: "", prompt: "", expect: "" })
  const [picked, setPicked] = useState<string[]>(["auto"])
  const [runs, setRuns] = useState<Run[]>(lastRuns)
  const [running, setRunning] = useState("")
  const list = prompts.data ?? []
  const paged = usePaged(runs)

  const save = useMutation({
    mutationFn: (next: TestPrompt[]) => api<TestPrompt[]>("/api/test-prompts", { method: "PUT", json: next }),
    onSuccess: (next) => qc.setQueryData(["test-prompts"], next),
    onError,
  })
  const add = () =>
    save.mutate([...list, { id: Date.now().toString(36), name: draft.name.trim(), prompt: draft.prompt.trim(), expect: draft.expect.trim() }], { onSuccess: () => setDraft({ name: "", prompt: "", expect: "" }) })

  const run = async () => {
    const before = new Map(lastRuns().map((r) => [r.key, r.result]))
    const done: Run[] = []
    const total = list.length * picked.length
    try {
      // one at a time: free providers limit requests per minute, and timings stay comparable
      for (const p of list) {
        for (const model of picked) {
          setRunning(`${done.length + 1} of ${total}`)
          const result = await api<Result>("/api/playground/test", { method: "POST", json: { model, prompt: p.prompt, expect: p.expect } })
          const key = `${p.id}|${model}`
          done.push({ key, prompt: p.name, asked: model, result, before: before.get(key) })
          setRuns([...done])
        }
      }
      localStorage.setItem(STORE, JSON.stringify(done))
      toast.success("Run finished")
    } catch (e) {
      onError(e)
    } finally {
      setRunning("")
    }
  }

  return (
    <div className="space-y-4">
      <SubHeader description="Save the prompts that matter to you, run them on one or more models, and compare. Each run uses real quota." />

      <Card>
        <CardHeader>
          <CardTitle>Test prompts</CardTitle>
          <CardDescription>"Answer should contain" is optional: it marks a run as passed or failed.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {list.length > 0 && (
            <ul className="divide-y border">
              {list.map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{p.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{p.prompt}{p.expect && ` · expects "${p.expect}"`}</span>
                  </span>
                  <Button variant="ghost" size="icon-sm" aria-label={`Delete ${p.name}`} onClick={() => save.mutate(list.filter((x) => x.id !== p.id))}>
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 text-sm">
              <Label>Name</Label>
              <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Capital city" />
            </div>
            <div className="space-y-1.5 text-sm">
              <Label>Answer should contain</Label>
              <Input value={draft.expect} onChange={(e) => setDraft({ ...draft, expect: e.target.value })} placeholder="Paris" />
            </div>
            <div className="space-y-1.5 text-sm sm:col-span-2">
              <Label>Prompt</Label>
              <Textarea value={draft.prompt} onChange={(e) => setDraft({ ...draft, prompt: e.target.value })} placeholder="What is the capital of France?" />
            </div>
          </div>
          <Button variant="outline" onClick={add} disabled={!draft.name.trim() || !draft.prompt.trim() || save.isPending || list.length >= 50}>
            <Plus /> Add prompt
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Run</CardTitle>
          <CardDescription>Changes in brackets are against the previous run of the same prompt and model.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-full sm:w-80">
              <SearchPicker options={options} value={picked[0]} values={picked} onChange={(m) => setPicked(picked.includes(m) ? (picked.length > 1 ? picked.filter((x) => x !== m) : picked) : [...picked, m])} title="Models" description="Pick one or several" ariaLabel="Models" />
            </div>
            <Button onClick={() => void run()} disabled={!list.length || !!running}>
              <Play /> {running ? `Running ${running}…` : `Run ${list.length * picked.length || ""}`}
            </Button>
          </div>
          {!runs.length ? (
            <EmptyState title="No results yet" hint="Add a prompt, pick models and press Run." />
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Prompt</TableHead>
                    <TableHead>Model</TableHead>
                    <TableHead>Answer</TableHead>
                    <TableHead className="text-right">Time (ms)</TableHead>
                    <TableHead className="text-right">Tokens</TableHead>
                    <TableHead className="w-24">Rate</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paged.rows.map((r) => (
                    <TableRow key={`${r.key}|${r.result.requestId}`}>
                      <TableCell className="font-medium">
                        {r.prompt}{" "}
                        {r.result.passed != null && <Badge variant={r.result.passed ? "secondary" : "destructive"}>{r.result.passed ? "pass" : "fail"}</Badge>}
                        {!r.result.ok && <Badge variant="destructive">error</Badge>}
                      </TableCell>
                      <TableCell className="max-w-48 truncate text-xs" title={`${r.result.provider} ${r.result.model}`}>{r.result.model || r.asked}</TableCell>
                      <TableCell className="max-w-72 truncate text-xs" title={r.result.answer.slice(0, 1000)}>{r.result.answer}</TableCell>
                      <TableCell className="text-right tabular-nums">{fmtNum(r.result.ms)}{change(r.result.ms, r.before?.ms ?? null)}</TableCell>
                      <TableCell className="text-right tabular-nums">{fmtNum(tokens(r.result))}{change(tokens(r.result), r.before ? tokens(r.before) : null)}</TableCell>
                      <TableCell>{r.result.ok && r.result.requestId && <Rate requestId={r.result.requestId} />}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <Pager {...paged.pager} />
            </>
          )}
        </CardContent>
      </Card>

      <Ratings />
    </div>
  )
}
