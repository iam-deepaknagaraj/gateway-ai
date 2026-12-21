import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { RefreshCw, TriangleAlert } from "lucide-react"
import { toast } from "sonner"
import { Spinner } from "@/components/loader"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { api } from "@/lib/api"

type Quirk = { platform: string; modelId?: string; severity: "info" | "warning"; note: string; source?: string }
type CatalogStatus = {
  version: string | null
  generatedAt: string | null
  appliedAt: string | null
  autoUpdate: boolean
  lastCheckAt: string | null
  lastResult: { ok: boolean; changed: boolean; message: string } | null
  keyConfigured: boolean
  url: string
  models: { derived: number; catalog: number; user: number }
  quirks: Quirk[]
  limits: { version: number; updated: string; providers: number }
}
type CheckReply = { catalog: { ok: boolean; changed: boolean; message: string }; limits: { ok: boolean; changed: boolean; message: string }; status: CatalogStatus }

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never")

/** The model catalog: which version is in use, whether it keeps itself current, and a way to check right now. Free for everyone. */
export function CatalogCard() {
  const qc = useQueryClient()
  const status = useQuery({ queryKey: ["catalog"], queryFn: () => api<CatalogStatus>("/api/catalog") })
  const auto = useMutation({
    mutationFn: (autoUpdate: boolean) => api<CatalogStatus>("/api/catalog/settings", { method: "PUT", json: { autoUpdate } }),
    onSuccess: (v) => {
      qc.setQueryData(["catalog"], v)
      toast.success(v.autoUpdate ? "The catalog will update itself twice a day" : "The catalog only updates when you press Check now")
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
  })
  const check = useMutation({
    mutationFn: () => api<CheckReply>("/api/catalog/check", { method: "POST" }),
    onSuccess: (r) => {
      qc.setQueryData(["catalog"], r.status)
      void qc.invalidateQueries({ queryKey: ["ranking"] })
      if (r.catalog.ok || r.limits.changed) toast.success(r.catalog.changed ? r.catalog.message : r.limits.changed ? r.limits.message : "Already up to date")
      else toast.error(r.catalog.message)
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not check"),
  })
  const s = status.data
  return (
    <Card>
      <CardHeader>
        <CardTitle>Model catalog</CardTitle>
        <CardDescription>
          What Gateway knows about each model before it has used it: rank, size, the limits its provider publishes and a monthly token budget. It is a signed file; Gateway checks the signature and never goes back to an older version. Updates are free for everyone and send nothing about you.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <div>
            <span className="text-muted-foreground">Version </span>
            <strong>{s?.version ?? "built in"}</strong>
            {s?.generatedAt && <span className="text-muted-foreground"> · made {when(s.generatedAt)}</span>}
          </div>
          {s && (
            <div className="flex flex-wrap gap-2">
              <Badge variant="secondary">{s.models.catalog} from the catalog</Badge>
              <Badge variant="secondary">{s.models.derived} worked out here</Badge>
              {s.models.user > 0 && <Badge variant="secondary">{s.models.user} edited by you</Badge>}
              <Badge variant="outline">published limits {s.limits.updated}</Badge>
            </div>
          )}
        </div>
        <div className="flex items-center gap-3">
          <Switch id="catalog-auto" checked={s?.autoUpdate ?? false} disabled={!s || auto.isPending} onCheckedChange={(v) => auto.mutate(v)} />
          <Label htmlFor="catalog-auto">Update the model catalog automatically</Label>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" size="sm" disabled={!s || check.isPending} onClick={() => check.mutate()}>
            {check.isPending ? <Spinner className="animate-spin" /> : <RefreshCw />} Check now
          </Button>
          <span className="text-sm text-muted-foreground">
            Last checked {when(s?.lastCheckAt ?? null)}
            {s?.lastResult ? ` · ${s.lastResult.message}` : ""}
          </span>
        </div>
        {s && !s.keyConfigured && (
          <p className="flex items-start gap-2 text-sm text-muted-foreground">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" />
            No signing key is set on this server, so a downloaded catalog cannot be trusted and none is applied. The built-in data and the limits worked out here keep working.
          </p>
        )}
        {s && s.quirks.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-sm font-medium">Notes from the catalog</p>
            <ul className="space-y-1 text-sm text-muted-foreground">
              {s.quirks.slice(0, 8).map((q, i) => (
                <li key={`${q.platform}:${q.modelId ?? ""}:${i}`} className="flex gap-2">
                  <Badge variant={q.severity === "warning" ? "destructive" : "outline"} className="shrink-0">
                    {q.platform}
                    {q.modelId ? ` · ${q.modelId}` : ""}
                  </Badge>
                  <span>{q.note}</span>
                </li>
              ))}
              {s.quirks.length > 8 && <li>{s.quirks.length - 8} more</li>}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
