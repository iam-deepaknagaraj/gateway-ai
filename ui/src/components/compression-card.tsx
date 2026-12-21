import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { api } from "@/lib/api"

type Settings = { mode: string; modes: string[]; engines: Record<string, boolean>; targetTokens: number | null; autoTriggerTokens: number | null; injectDate: boolean }
type Stats = { requests: number; savedTokens: number; engines: Record<string, { runs: number; savedTokens: number; discarded: number; avgMs: number }> }

const MODE: Record<string, { label: string; hint: string }> = {
  off: { label: "Off", hint: "Requests are sent exactly as they arrive." },
  lossless: { label: "Lossless", hint: "Tidies whitespace and writes JSON on one line in tool results. Nothing is lost." },
  standard: { label: "Standard", hint: "Lossless, plus colour codes, progress bars and repeated lines removed from older tool output." },
  aggressive: { label: "Aggressive", hint: "Standard, plus long older tool output cut to its start, its end and its error lines." },
}
const ENGINE: Record<string, string> = { whitespace: "Whitespace", jsonCompact: "JSON on one line", toolFilter: "Tool output filter", trim: "Trim older output" }

/** Prompt compression: how much of a request is rewritten before it is sent. The last user message is never changed. Off by default. */
export function CompressionCard() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ["compression"], queryFn: () => api<Settings>("/api/settings/compression") })
  const stats = useQuery({ queryKey: ["compression-stats"], queryFn: () => api<Stats>("/api/compression/stats"), refetchInterval: 15_000 })
  const save = useMutation({
    mutationFn: (b: object) => api<Settings>("/api/settings/compression", { method: "PUT", json: b }),
    onSuccess: (v) => {
      qc.setQueryData(["compression"], v)
      toast.success("Compression settings saved")
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
  })
  const s = q.data
  const [target, setTarget] = useState("")
  const [auto, setAuto] = useState("")
  useEffect(() => {
    setTarget(s?.targetTokens ? String(s.targetTokens) : "")
    setAuto(s?.autoTriggerTokens ? String(s.autoTriggerTokens) : "")
  }, [s?.targetTokens, s?.autoTriggerTokens])
  const num = (v: string) => (v.trim() === "" ? null : Number(v))
  const valid = (v: string) => v.trim() === "" || (Number.isInteger(Number(v)) && Number(v) >= 100)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Prompt compression</CardTitle>
        <CardDescription>
          Coding agents resend system prompts, file reads and command output on every step. This shrinks that context before it is sent, so smaller models stay usable. Answers are never changed, and the last message you sent is never touched. An engine whose result is larger, or that would drop a number or an error line, is discarded. Send the header <code>X-Gateway-Compress: off</code> to skip it for one request.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        <div className="grid gap-1.5">
          <Label htmlFor="cmode">Mode</Label>
          <Select items={(s?.modes ?? []).map((value) => ({ value, label: MODE[value]?.label ?? value }))} value={s?.mode ?? null} onValueChange={(v) => v && save.mutate({ mode: v })}>
            <SelectTrigger id="cmode" className="w-56">
              <SelectValue placeholder="Mode" />
            </SelectTrigger>
            <SelectContent>
              {(s?.modes ?? []).map((value) => (
                <SelectItem key={value} value={value}>
                  {MODE[value]?.label ?? value}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{MODE[s?.mode ?? "off"]?.hint}</p>
        </div>
        {s && (
          <div className="grid gap-1">
            <Label className="gap-2">
              <Switch checked={s.injectDate} onCheckedChange={(v) => save.mutate({ injectDate: v })} /> Tell the model today&apos;s date
            </Label>
            <p className="text-xs text-muted-foreground">Adds a line with the current date (UTC) to the system message, because a model has no clock of its own. It works even when compression is off.</p>
          </div>
        )}
        {s && s.mode !== "off" && (
          <>
            <div className="flex flex-wrap gap-x-8 gap-y-3 text-sm">
              {Object.entries(ENGINE).map(([id, label]) => (
                <Label key={id} className="gap-2">
                  <Switch checked={s.engines[id] ?? true} onCheckedChange={(v) => save.mutate({ engines: { [id]: v } })} /> {label}
                </Label>
              ))}
            </div>
            <div className="flex flex-wrap items-end gap-4">
              <div className="grid gap-1.5">
                <Label htmlFor="ctarget">Stop at about this many tokens</Label>
                <Input id="ctarget" type="number" min={100} value={target} onChange={(e) => setTarget(e.target.value)} placeholder="no target" className="w-40" />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="cauto">Go further above this many</Label>
                <Input id="cauto" type="number" min={100} value={auto} onChange={(e) => setAuto(e.target.value)} placeholder="never" className="w-40" />
              </div>
              <Button disabled={!valid(target) || !valid(auto) || save.isPending} onClick={() => save.mutate({ targetTokens: num(target), autoTriggerTokens: num(auto) })}>
                Save
              </Button>
            </div>
          </>
        )}
        {stats.data && stats.data.requests > 0 && (
          <p className="text-xs text-muted-foreground tabular-nums">
            Since the server started: {stats.data.requests.toLocaleString()} requests, about {stats.data.savedTokens.toLocaleString()} tokens left out.
          </p>
        )}
      </CardContent>
    </Card>
  )
}
