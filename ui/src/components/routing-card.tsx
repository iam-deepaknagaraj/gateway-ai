import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { api } from "@/lib/api"

type Settings = {
  keySelection: string
  headroomRampStart: number
  headroomFloor: number
  exploreEnabled: boolean
  fallbackTimeBudgetMs: number
  maxConsecutiveUpstreamFails: number
  freeOnly: boolean
  peakHours: { enabled: boolean; startHour: number; endHour: number; timezone: string }
}
type Reply = { settings: Settings; keySelections: string[] }
type Engine = { engine: string; engines: string[] }

const ENGINES: Record<string, { label: string; hint: string }> = {
  classic: { label: "Classic", hint: "The original ordering: your ranked list from the top down, five tries per request." },
  bandit: { label: "Adaptive", hint: "Scores each model on its recent results and remaining quota, tries up to 20 models, and rests a model or key that hits a limit." },
}
const KEY_PICK: Record<string, string> = { auto: "Automatic", "least-remaining": "Most quota left first", "round-robin": "Take turns" }

const pct = (v: number) => String(Math.round(v * 100))
const hours = Array.from({ length: 24 }, (_, h) => String(h))

function Num({ id, label, hint, value, onChange, min, max, step = 1 }: { id: string; label: string; hint: string; value: string; onChange: (v: string) => void; min: number; max: number; step?: number }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type="number" inputMode="decimal" min={min} max={max} step={step} value={value} onChange={(e) => onChange(e.target.value)} className="max-w-32" />
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  )
}

/** Which routing engine picks the model, and the numbers it works with. Everything has a default; the saved values are checked by the server. */
export function RoutingCard() {
  const qc = useQueryClient()
  const engine = useQuery({ queryKey: ["routing-engine"], queryFn: () => api<Engine>("/api/routing-engine") })
  const rs = useQuery({ queryKey: ["routing-settings"], queryFn: () => api<Reply>("/api/routing-settings") })
  const setEngine = useMutation({
    mutationFn: (e: string) => api<Engine>("/api/routing-engine", { method: "PUT", json: { engine: e } }),
    onSuccess: (v) => {
      qc.setQueryData(["routing-engine"], v)
      toast.success(`Routing engine: ${ENGINES[v.engine]?.label ?? v.engine}`)
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
  })
  const save = useMutation({
    mutationFn: (body: Partial<Settings>) => api<Reply>("/api/routing-settings", { method: "PUT", json: body }),
    onSuccess: (v) => {
      qc.setQueryData(["routing-settings"], v)
      toast.success("Routing settings saved")
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
  })
  const s = rs.data?.settings
  const [d, setD] = useState({ ramp: "", floor: "", budget: "", fails: "", zone: "UTC", start: "18", end: "6" })
  useEffect(() => {
    if (!s) return
    setD({ ramp: pct(s.headroomRampStart), floor: pct(s.headroomFloor), budget: String(Math.round(s.fallbackTimeBudgetMs / 1000)), fails: String(s.maxConsecutiveUpstreamFails), zone: s.peakHours.timezone, start: String(s.peakHours.startHour), end: String(s.peakHours.endHour) })
  }, [s])
  const adaptive = engine.data?.engine === "bandit"
  const zones = (() => {
    try {
      return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? []
    } catch {
      return []
    }
  })()
  const apply = () =>
    save.mutate({
      headroomRampStart: Number(d.ramp) / 100,
      headroomFloor: Number(d.floor) / 100,
      fallbackTimeBudgetMs: Number(d.budget) * 1000,
      maxConsecutiveUpstreamFails: Number(d.fails),
      peakHours: { enabled: s?.peakHours.enabled ?? false, startHour: Number(d.start), endHour: Number(d.end), timezone: d.zone },
    })
  const bad = [d.ramp, d.floor, d.budget, d.fails].some((v) => v.trim() === "" || !Number.isFinite(Number(v)))
  return (
    <Card>
      <CardHeader>
        <CardTitle>Routing</CardTitle>
        <CardDescription>How a request finds a model. Adaptive is the default. It scores models on their recent results and how much quota they have left; the settings below only apply to it.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        <div className="grid gap-1.5">
          <Label htmlFor="engine">Engine</Label>
          <Select items={Object.entries(ENGINES).map(([value, e]) => ({ value, label: e.label }))} value={engine.data?.engine ?? null} onValueChange={(v) => v && setEngine.mutate(v)}>
            <SelectTrigger id="engine" className="w-56" disabled={!engine.data || setEngine.isPending}>
              <SelectValue placeholder="Engine" />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(ENGINES).map(([value, e]) => (
                <SelectItem key={value} value={value}>
                  {e.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{ENGINES[engine.data?.engine ?? "classic"]?.hint}</p>
        </div>
        {s && (
          <FieldSet disabled={!adaptive} className="grid gap-5 disabled:opacity-50">
            <div className="grid gap-1.5">
              <Label htmlFor="keysel">Which key goes first</Label>
              <Select items={(rs.data?.keySelections ?? []).map((value) => ({ value, label: KEY_PICK[value] ?? value }))} value={s.keySelection} onValueChange={(v) => v && save.mutate({ keySelection: v })}>
                <SelectTrigger id="keysel" className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(rs.data?.keySelections ?? []).map((value) => (
                    <SelectItem key={value} value={value}>
                      {KEY_PICK[value] ?? value}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">When a model has more than one key.</p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Num id="ramp" label="Start demoting at (% quota left)" hint="A model whose quota is below this share is tried later." value={d.ramp} onChange={(v) => setD({ ...d, ramp: v })} min={0} max={100} />
              <Num id="floor" label="Keep at least (% of score)" hint="What an empty model keeps of its score." value={d.floor} onChange={(v) => setD({ ...d, floor: v })} min={0} max={100} />
              <Num id="budget" label="Time budget per request (seconds)" hint="No new attempt starts after this." value={d.budget} onChange={(v) => setD({ ...d, budget: v })} min={1} max={600} />
              <Num id="fails" label="Stop after failures in a row" hint="0 means never stop early." value={d.fails} onChange={(v) => setD({ ...d, fails: v })} min={0} max={50} />
            </div>
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 text-sm">
              <Label className="gap-2">
                <Switch checked={s.exploreEnabled} onCheckedChange={(v) => save.mutate({ exploreEnabled: v })} /> Try new models now and then
              </Label>
              <Label className="gap-2">
                <Switch checked={s.freeOnly} onCheckedChange={(v) => save.mutate({ freeOnly: v })} /> Free models only
              </Label>
            </div>
            <div className="grid gap-3">
              <Label className="gap-2">
                <Switch checked={s.peakHours.enabled} onCheckedChange={(v) => save.mutate({ peakHours: { ...s.peakHours, enabled: v } })} /> Favour reliability at busy hours
              </Label>
              <div className="flex flex-wrap items-end gap-3">
                <div className="grid gap-1.5">
                  <Label htmlFor="pstart">From</Label>
                  <Select items={hours.map((h) => ({ value: h, label: `${h.padStart(2, "0")}:00` }))} value={d.start} onValueChange={(v) => v && setD({ ...d, start: v })}>
                    <SelectTrigger id="pstart" className="w-24">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {hours.map((h) => (
                        <SelectItem key={h} value={h}>{`${h.padStart(2, "0")}:00`}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="pend">To</Label>
                  <Select items={hours.map((h) => ({ value: h, label: `${h.padStart(2, "0")}:00` }))} value={d.end} onValueChange={(v) => v && setD({ ...d, end: v })}>
                    <SelectTrigger id="pend" className="w-24">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {hours.map((h) => (
                        <SelectItem key={h} value={h}>{`${h.padStart(2, "0")}:00`}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="pzone">Time zone</Label>
                  <Select items={["UTC", ...zones.filter((z) => z !== "UTC")].map((z) => ({ value: z, label: z }))} value={d.zone} onValueChange={(v) => v && setD({ ...d, zone: v })}>
                    <SelectTrigger id="pzone" className="w-56">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {["UTC", ...zones.filter((z) => z !== "UTC")].map((z) => (
                        <SelectItem key={z} value={z}>
                          {z}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
            <div>
              <Button onClick={apply} disabled={bad || save.isPending}>
                Save numbers
              </Button>
            </div>
          </FieldSet>
        )}
        {!adaptive && s && <p className="text-xs text-muted-foreground">Switch the engine to Adaptive to use these.</p>}
      </CardContent>
    </Card>
  )
}
