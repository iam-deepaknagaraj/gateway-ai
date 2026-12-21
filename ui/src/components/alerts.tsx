import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { TriangleAlert } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { api, onError } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

type Alert = { id: string; level: "warning" | "critical"; title: string; detail: string }
const useAlerts = () => useQuery({ queryKey: ["alerts"], queryFn: () => api<Alert[]>("/api/alerts"), refetchInterval: 60_000 })

/** A line at the top of every page while something needs attention. */
export function AlertsBanner() {
  const alerts = useAlerts().data ?? []
  if (!alerts.length) return null
  const critical = alerts.some((a) => a.level === "critical")
  return (
    <div role="status" className={`flex flex-wrap items-center gap-2 border-b px-4 py-2 text-sm ${critical ? "text-destructive" : ""}`}>
      <TriangleAlert className="size-4 shrink-0" />
      <span className="min-w-0 truncate">
        {alerts[0].title}: {alerts[0].detail}
      </span>
      <Link to="/settings" className="underline underline-offset-4">
        {alerts.length > 1 ? `See all ${alerts.length} alerts` : "Alerts"}
      </Link>
    </div>
  )
}

export function AlertsCard() {
  const qc = useQueryClient()
  const alerts = useAlerts()
  const settings = useQuery({ queryKey: ["alert-settings"], queryFn: () => api<{ webhookHost: string | null }>("/api/alert-settings") })
  const [url, setUrl] = useState("")
  const save = useMutation({
    mutationFn: (webhookUrl: string | null) => api<{ webhookHost: string | null }>("/api/alert-settings", { method: "PUT", json: { webhookUrl } }),
    onSuccess: (v) => {
      qc.setQueryData(["alert-settings"], v)
      setUrl("")
      toast.success(v.webhookHost ? `Alerts will be posted to ${v.webhookHost}` : "Webhook removed")
    },
    onError,
  })
  const test = useMutation({ mutationFn: () => api("/api/alert-settings/test", { method: "POST" }), onSuccess: () => toast.success("Test alert sent"), onError })
  const host = settings.data?.webhookHost
  return (
    <Card>
      <CardHeader>
        <CardTitle>Alerts</CardTitle>
        <CardDescription>A key that is being refused, and limits or budgets at 80% or more.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {alerts.data?.length ? (
          <ul className="divide-y border">
            {alerts.data.map((a) => (
              <li key={a.id} className="p-3 text-sm">
                <p className={a.level === "critical" ? "font-medium text-destructive" : "font-medium"}>{a.title}</p>
                <p className="text-muted-foreground">{a.detail}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">Nothing needs your attention.</p>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="webhook">Also post new alerts to a webhook (Slack, Discord or your own)</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input id="webhook" type="password" autoComplete="off" className="max-w-md flex-1" placeholder={host ? `Saved: ${host}` : "https://…"} value={url} onChange={(e) => setUrl(e.target.value)} />
            <Button size="sm" variant="outline" disabled={!url.trim() || save.isPending} onClick={() => save.mutate(url.trim())}>
              Save
            </Button>
            {host && (
              <>
                <Button size="sm" variant="outline" disabled={test.isPending} onClick={() => test.mutate()}>
                  Send test
                </Button>
                <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate(null)}>
                  Remove
                </Button>
              </>
            )}
          </div>
          <p className="text-sm text-muted-foreground">Checked every 5 minutes. The message names your providers, key labels and projects, never a key.</p>
        </div>
      </CardContent>
    </Card>
  )
}
