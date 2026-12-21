import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { api } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useEffect, useState } from "react"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"

type Saver = { shortenToolOutput: boolean; responseCache: boolean; trimTools: boolean; dropRepeats: boolean; firstReplySeconds: number | null; selectTools: boolean; capShortTasks: boolean; summarizeOverTokens: number | null; cacheMinutes: number; cacheToDisk: boolean }

function Toggle({ id, label, hint, checked, busy, onChange }: { id: string; label: string; hint: string; checked: boolean; busy: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-3">
        <Switch id={id} checked={checked} disabled={busy} onCheckedChange={onChange} />
        <Label htmlFor={id}>{label}</Label>
      </div>
      <p className="text-sm text-muted-foreground">{hint}</p>
    </div>
  )
}

function NumberSetting({ id, label, hint, value, min, max, allowEmpty, busy, onSave }: { id: string; label: string; hint?: string; value: number | null; min: number; max: number; allowEmpty?: boolean; busy: boolean; onSave: (v: number | null) => void }) {
  const [text, setText] = useState(value == null ? "" : String(value))
  useEffect(() => setText(value == null ? "" : String(value)), [value])
  const n = text.trim() === "" ? null : Number(text)
  const valid = n === null ? !!allowEmpty : Number.isInteger(n) && n >= min && n <= max
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
        <Input id={id} className="w-32" inputMode="numeric" placeholder={allowEmpty ? "off" : ""} value={text} aria-invalid={!valid} onChange={(e) => setText(e.target.value)} />
        <Button size="sm" variant="outline" disabled={busy || !valid || n === value} onClick={() => onSave(n)}>
          Save
        </Button>
      </div>
      {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
    </div>
  )
}

export function SaverCard() {
  const qc = useQueryClient()
  const saver = useQuery({ queryKey: ["saver"], queryFn: () => api<Saver>("/api/saver") })
  const save = useMutation({
    mutationFn: (body: Partial<Saver>) => api<Saver>("/api/saver", { method: "PUT", json: body }),
    onSuccess: (v, sent) => {
      qc.setQueryData(["saver"], v)
      if (sent.selectTools !== undefined || sent.capShortTasks !== undefined || sent.summarizeOverTokens !== undefined || sent.cacheMinutes !== undefined || sent.cacheToDisk !== undefined) toast.success("Saved")
      else if (sent.firstReplySeconds !== undefined) toast.success(v.firstReplySeconds ? `A model gets ${v.firstReplySeconds} seconds to start answering` : "The wait for a first reply is automatic again")
      else if (sent.dropRepeats !== undefined) toast.success(v.dropRepeats ? "Repeated results will be replaced by a pointer" : "Repeated results are sent in full")
      else if (sent.trimTools !== undefined) toast.success(v.trimTools ? "Long tool descriptions will be shortened" : "Tool lists are sent in full")
      else if (sent.responseCache !== undefined) toast.success(v.responseCache ? "Repeated requests are answered from memory" : "Every request goes to a provider")
      else toast.success(v.shortenToolOutput ? "Old tool output will be shortened" : "Requests are sent exactly as received")
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
  })
  const [wait, setWait] = useState("")
  useEffect(() => setWait(saver.data?.firstReplySeconds ? String(saver.data.firstReplySeconds) : ""), [saver.data?.firstReplySeconds])
  const waitNumber = wait.trim() === "" ? null : Number(wait)
  const waitValid = waitNumber === null || (Number.isInteger(waitNumber) && waitNumber >= 3 && waitNumber <= 300)
  const waitDirty = waitNumber !== (saver.data?.firstReplySeconds ?? null)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Token saving</CardTitle>
        <CardDescription>
          Coding agents resend every file and command result on each step. This keeps the newest ones whole and trims the middle out of older, long ones. A model may then read a file again. The amount saved is shown on Token usage.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center gap-3">
        <Switch id="shorten-tools" checked={saver.data?.shortenToolOutput ?? false} disabled={!saver.data || save.isPending} onCheckedChange={(v) => save.mutate({ shortenToolOutput: v })} />
          <Label htmlFor="shorten-tools">Shorten old tool output</Label>
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center gap-3">
            <Switch id="drop-repeats" checked={saver.data?.dropRepeats ?? false} disabled={!saver.data || save.isPending} onCheckedChange={(v) => save.mutate({ dropRepeats: v })} />
            <Label htmlFor="drop-repeats">Replace repeated results</Label>
          </div>
          <p className="text-sm text-muted-foreground">When an agent reads the same file or runs the same command again, an older identical result is swapped for a short pointer to the first one.</p>
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center gap-3">
            <Switch id="trim-tools" checked={saver.data?.trimTools ?? false} disabled={!saver.data || save.isPending} onCheckedChange={(v) => save.mutate({ trimTools: v })} />
            <Label htmlFor="trim-tools">Shorten long tool descriptions</Label>
          </div>
          <p className="text-sm text-muted-foreground">Editors send every tool's full instructions on each step. This keeps the names and settings and cuts only very long text.</p>
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center gap-3">
            <Switch id="response-cache" checked={saver.data?.responseCache ?? false} disabled={!saver.data || save.isPending} onCheckedChange={(v) => save.mutate({ responseCache: v })} />
            <Label htmlFor="response-cache">Reuse answers to repeated requests</Label>
          </div>
          <p className="text-sm text-muted-foreground">An identical request sent again within the time below is answered from memory and uses no quota. Only for requests that ask for a repeatable answer (temperature 0) and for embeddings.</p>
        </div>
        {saver.data && (
          <>
            <NumberSetting id="cache-minutes" label="Keep saved answers for (minutes)" value={saver.data.cacheMinutes} min={1} max={10080} busy={save.isPending} onSave={(v) => v != null && save.mutate({ cacheMinutes: v })} />
            <Toggle id="cache-disk" label="Keep saved answers after a restart" hint="Answers are stored encrypted in Gateway's database instead of only in memory." checked={saver.data.cacheToDisk} busy={save.isPending} onChange={(v) => save.mutate({ cacheToDisk: v })} />
            <Toggle id="select-tools" label="Send only the tools likely to be needed" hint="With more than 20 tools, those unrelated to the conversation are left out. A model may then miss a tool: switch this off if an agent says it cannot do something." checked={saver.data.selectTools} busy={save.isPending} onChange={(v) => save.mutate({ selectTools: v })} />
            <Toggle id="cap-short" label="Limit answers to small background jobs" hint="Chat titles and commit messages that set no limit get 1,000 tokens at most." checked={saver.data.capShortTasks} busy={save.isPending} onChange={(v) => save.mutate({ capShortTasks: v })} />
            <NumberSetting id="summarize" label="Summarise old messages above (tokens)" hint="Empty means off. A model writes the summary, which uses some quota and can lose detail. The newest messages are always sent as they are." value={saver.data.summarizeOverTokens} min={2000} max={1000000} allowEmpty busy={save.isPending} onSave={(v) => save.mutate({ summarizeOverTokens: v })} />
          </>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="first-reply">How long a model may take to start answering (seconds)</Label>
          <div className="flex items-center gap-2">
            <Input id="first-reply" className="w-28" inputMode="numeric" placeholder="automatic" value={wait} aria-invalid={!waitValid} onChange={(e) => setWait(e.target.value)} />
            <Button size="sm" variant="outline" disabled={!saver.data || save.isPending || !waitValid || !waitDirty} onClick={() => save.mutate({ firstReplySeconds: waitNumber })}>
              Save
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">If a model is silent for this long, the next one in the route is tried. Leave empty for automatic (15 seconds plus a little for big requests, at most 60). Between 3 and 300. Lower is snappier, but may skip slow models that would have answered.</p>
        </div>
      </CardContent>
    </Card>
  )
}
