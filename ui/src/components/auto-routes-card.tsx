import { Spinner } from "@/components/loader"
import { useEffect, useState } from "react"
import { Link } from "@tanstack/react-router"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Info, RefreshCw, Sparkles } from "lucide-react"
import { toast } from "sonner"
import { api, fmtTime, onError } from "@/lib/api"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"

type Config = { enabled: boolean; mode: "ai" | "heuristic"; categories: string[]; per: number; strategy: string; testNew: "off" | "free" | "all" }
type View = {
  config: Config
  state: { builtAt: string | null; note: string | null; created: string[]; updated: string[]; removed: string[]; kept: string[] }
  busy: boolean
  step: string
  eligible: number
  untested: number
  useCases: { id: string; alias: string; label: string }[]
}

const MODES = [
  { value: "ai", label: "AI ranks them" },
  { value: "heuristic", label: "By name and size (no tokens)" },
]
const TEST_NEW = [
  { value: "free", label: "Test new free models" },
  { value: "all", label: "Test all new models" },
  { value: "off", label: "Don't test new models" },
]

/** The AI judge note repeats the same failing model several times: say each once. */
function tidyNote(note: string) {
  return note.replace(/\(([^()]*)\)/g, (_, list: string) => `(${[...new Set(list.split(/;\s*/))].join("; ")})`)
}

/** Switch on routes that build themselves from the tested models and stay up to date. */
export function AutoRoutesCard() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ["auto-routes"], queryFn: () => api<View>("/api/auto-routes"), refetchInterval: (x) => (x.state.data?.busy ? 1500 : 30_000) })
  const v = q.data
  const [open, setOpen] = useState(false)

  // Routes change in the background: reload the list whenever a rebuild finishes.
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["routes"] })
    void qc.invalidateQueries({ queryKey: ["models"] })
  }, [v?.state.builtAt, qc])

  const save = useMutation({
    mutationFn: (config: Config) => api<View>("/api/auto-routes", { method: "PUT", json: config }),
    onSuccess: (r) => qc.setQueryData(["auto-routes"], r),
    onError,
  })
  const run = useMutation({
    mutationFn: () => api<View>("/api/auto-routes/run", { method: "POST" }),
    onSuccess: (r) => {
      qc.setQueryData(["auto-routes"], r)
      toast.message("Updating your routes…")
    },
    onError,
  })
  if (!v) return null
  const c = v.config
  const set = (patch: Partial<Config>) => save.mutate({ ...c, ...patch })
  const changes = [v.state.created.length && `${v.state.created.length} created`, v.state.updated.length && `${v.state.updated.length} updated`, v.state.removed.length && `${v.state.removed.length} removed`].filter(Boolean).join(", ")

  const kept = [...new Set(v.state.kept)]
  return (
    <Card className="mb-4">
      <CardHeader className="gap-3">
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
            <Sparkles className="size-5" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
              Automatic routes
              {c.enabled ? <Badge variant="secondary">On</Badge> : <Badge variant="outline">Off</Badge>}
            </CardTitle>
            <CardDescription className="mt-1">Builds a route for each use case from models that passed a test, and keeps it up to date as your models change. Routes you make or edit yourself are never touched.</CardDescription>
          </div>
          <span className="flex shrink-0 items-center gap-2 text-sm">
            <Label htmlFor="auto-on" className="hidden font-normal text-muted-foreground sm:block">
              Keep up to date
            </Label>
            <Switch id="auto-on" checked={c.enabled} disabled={save.isPending} onCheckedChange={(on) => set({ enabled: on })} aria-label="Keep routes up to date" />
          </span>
        </div>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="grid gap-2 sm:grid-cols-[1fr_1fr_2fr]">
          <div className="rounded-xl border bg-muted/30 px-3 py-2">
            <p className="text-xs text-muted-foreground">Tested models</p>
            <p className="text-lg font-semibold tabular-nums">{v.eligible}</p>
          </div>
          <div className="rounded-xl border bg-muted/30 px-3 py-2">
            <p className="text-xs text-muted-foreground">Not tested yet</p>
            <p className="text-lg font-semibold tabular-nums">{v.untested}</p>
          </div>
          <div className="flex items-center justify-between gap-3 rounded-xl border bg-muted/30 px-3 py-2">
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">Last updated</p>
              {v.busy ? (
                <p className="flex items-center gap-2 font-medium">
                  <Spinner className="size-4 animate-spin" /> <span className="truncate">{v.step || "Working…"}</span>
                </p>
              ) : (
                <p className="truncate font-medium" title={changes || undefined}>
                  {v.state.builtAt ? fmtTime(v.state.builtAt) : "Not built yet"}
                  {v.state.builtAt && <span className="font-normal text-muted-foreground"> · {changes || "no changes"}</span>}
                </p>
              )}
            </div>
            {c.enabled && (
              <Button size="sm" variant="outline" disabled={run.isPending || v.busy} onClick={() => run.mutate()}>
                <RefreshCw /> Update now
              </Button>
            )}
          </div>
        </div>
        {!v.eligible && (
          <p className="text-muted-foreground">
            No tested models yet.{" "}
            <Link to="/providers" className="underline underline-offset-4">
              Run "Sync &amp; check models" first
            </Link>
          </p>
        )}
        {c.enabled && v.state.note && (
          <p className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-muted-foreground">
            <Info className="mt-0.5 size-3.5 shrink-0 text-amber-500" aria-hidden />
            <span>{tidyNote(v.state.note)}</span>
          </p>
        )}
        {c.enabled && !!kept.length && (
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            Your own routes, left alone:
            {kept.map((k) => (
              <Badge key={k} variant="outline">
                {k}
              </Badge>
            ))}
          </p>
        )}
        <Button size="sm" variant="ghost" className="px-0" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Hide options" : "Options"}
        </Button>
        {open && (
          <div className="space-y-4 border-t pt-3">
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {v.useCases.map((u) => (
                <span key={u.id} className="flex items-center gap-2">
                  <Checkbox
                    id={`auto-${u.id}`}
                    checked={c.categories.includes(u.id)}
                    disabled={save.isPending || (c.categories.length === 1 && c.categories.includes(u.id))}
                    onCheckedChange={(on) => set({ categories: on === true ? [...c.categories, u.id] : c.categories.filter((x) => x !== u.id) })}
                  />
                  <Label htmlFor={`auto-${u.id}`} className="font-normal">
                    {u.label} <span className="text-muted-foreground">({u.alias})</span>
                  </Label>
                </span>
              ))}
            </div>
            <div className="flex flex-wrap gap-3">
              <Select items={MODES} value={c.mode} onValueChange={(m) => m && set({ mode: m as Config["mode"] })}>
                <SelectTrigger className="w-60" aria-label="How to rank">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MODES.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select items={TEST_NEW} value={c.testNew} onValueChange={(t) => t && set({ testNew: t as Config["testNew"] })}>
                <SelectTrigger className="w-56" aria-label="New models">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TEST_NEW.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs text-muted-foreground">AI ranking and testing send small requests on your own accounts, so they use a little of your quota. New models are tested a few at a time.</p>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
