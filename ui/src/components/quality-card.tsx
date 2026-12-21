import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { api } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"

type Quality = { learnByTask: boolean; learnFromRatings: boolean; avoidSlowTail: boolean; checkReplies: boolean; secondRequestSeconds: number }
type Flag = "learnByTask" | "learnFromRatings" | "avoidSlowTail" | "checkReplies"

const FLAGS: { key: Flag; label: string; hint: string }[] = [
  { key: "learnByTask", label: "Score each kind of task separately", hint: "Agent work, code, reasoning, images and chat each get their own record, once a model has 5 requests of that kind. Adaptive engine only." },
  { key: "learnFromRatings", label: "Learn from ratings and retries", hint: "A thumbs down, or the same request sent again within 2 minutes, counts against the model. A thumbs up counts twice. Adaptive engine only." },
  { key: "avoidSlowTail", label: "Avoid models that are sometimes very slow", hint: "The Fastest strategy also looks at each model's slowest replies, not just the average. Adaptive engine only." },
  { key: "checkReplies", label: "Retry flawed answers on a stronger model", hint: "Cut off, invalid JSON, a broken tool call or a refusal: one more model is asked. Only for answers that are not streamed, and it uses extra quota." },
]

export function QualityCard() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ["routing-settings"], queryFn: () => api<{ settings: Quality }>("/api/routing-settings") })
  const save = useMutation({
    mutationFn: (body: Partial<Quality>) => api<{ settings: Quality }>("/api/routing-settings", { method: "PUT", json: body }),
    onSuccess: (v) => {
      qc.setQueryData(["routing-settings"], v)
      toast.success("Saved")
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
  })
  const s = q.data?.settings
  const [text, setText] = useState("")
  useEffect(() => setText(s?.secondRequestSeconds ? String(s.secondRequestSeconds) : ""), [s?.secondRequestSeconds])
  const n = text.trim() === "" ? 0 : Number(text)
  const valid = Number.isInteger(n) && n >= 0 && n <= 120
  return (
    <Card>
      <CardHeader>
        <CardTitle>Answer quality and speed</CardTitle>
        <CardDescription>All off until you switch them on.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {FLAGS.map((f) => (
          <div key={f.key} className="space-y-1.5">
            <div className="flex items-center gap-3">
              <Switch id={f.key} checked={s?.[f.key] ?? false} disabled={!s || save.isPending} onCheckedChange={(v) => save.mutate({ [f.key]: v })} />
              <Label htmlFor={f.key}>{f.label}</Label>
            </div>
            <p className="text-sm text-muted-foreground">{f.hint}</p>
          </div>
        ))}
        <div className="space-y-1.5">
          <Label htmlFor="second-request">Send a second request after (seconds)</Label>
          <div className="flex items-center gap-2">
            <Input id="second-request" className="w-28" inputMode="numeric" placeholder="off" value={text} aria-invalid={!valid} onChange={(e) => setText(e.target.value)} />
            <Button size="sm" variant="outline" disabled={!s || save.isPending || !valid || n === s.secondRequestSeconds} onClick={() => save.mutate({ secondRequestSeconds: n })}>
              Save
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">If the first model has not started answering by then, the next one is asked too and the faster reply is used. Lower worst-case wait, but both may use quota. Empty means off, up to 120.</p>
        </div>
      </CardContent>
    </Card>
  )
}
