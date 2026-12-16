import { Spinner } from "@/components/loader"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { RotateCw } from "lucide-react"
import { toast } from "sonner"
import { api } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"

type Result = { ok: boolean; status: number; model: string; answer: string }

/** In a failed request's details: send it again, when a copy was kept. */
export function Replay({ logId }: { logId: number }) {
  const qc = useQueryClient()
  const kept = useQuery({ queryKey: ["replay", logId], queryFn: () => api<{ stored: boolean }>(`/api/replay/${logId}`) })
  const run = useMutation({
    mutationFn: () => api<Result>(`/api/replay/${logId}`, { method: "POST" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["logs"] }),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not send it again"),
  })
  if (!kept.data?.stored) return null
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate()}>
        {run.isPending ? <Spinner className="animate-spin" /> : <RotateCw />} {run.isPending ? "Sending" : "Send this request again"}
      </Button>
      {run.data && (
        <div role="status" className="space-y-1 text-sm">
          <div className="font-medium">{run.data.ok ? `Answered by ${run.data.model}` : `Failed again (${run.data.status})`}</div>
          <p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-muted-foreground">{run.data.answer || "(empty answer)"}</p>
        </div>
      )}
    </div>
  )
}

/** The switch that allows failed requests to be kept. */
export function ReplayCard() {
  const qc = useQueryClient()
  const setting = useQuery({ queryKey: ["replay-settings"], queryFn: () => api<{ keepFailed: boolean }>("/api/replay-settings") })
  const save = useMutation({
    mutationFn: (keepFailed: boolean) => api<{ keepFailed: boolean }>("/api/replay-settings", { method: "PUT", json: { keepFailed } }),
    onSuccess: (v) => {
      qc.setQueryData(["replay-settings"], v)
      void qc.invalidateQueries({ queryKey: ["replay"] })
      toast.success(v.keepFailed ? "Failed requests will be kept for a day" : "Kept requests were deleted")
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
  })
  return (
    <Card>
      <CardHeader>
        <CardTitle>Replay failed requests</CardTitle>
        <CardDescription>Off by default, because a request contains your code and messages.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-1.5">
        <div className="flex items-center gap-3">
          <Switch id="keep-failed" checked={setting.data?.keepFailed ?? false} disabled={!setting.data || save.isPending} onCheckedChange={(v) => save.mutate(v)} />
          <Label htmlFor="keep-failed">Keep failed requests</Label>
        </div>
        <p className="text-sm text-muted-foreground">The newest 20 are stored encrypted on this computer for a day, so you can send one again from its details in Activity. Switching this off deletes them.</p>
      </CardContent>
    </Card>
  )
}
