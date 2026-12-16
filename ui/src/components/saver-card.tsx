import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { api } from "@/lib/api"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"

type Saver = { shortenToolOutput: boolean; responseCache: boolean; trimTools: boolean }

export function SaverCard() {
  const qc = useQueryClient()
  const saver = useQuery({ queryKey: ["saver"], queryFn: () => api<Saver>("/api/saver") })
  const save = useMutation({
    mutationFn: (body: Partial<Saver>) => api<Saver>("/api/saver", { method: "PUT", json: body }),
    onSuccess: (v, sent) => {
      qc.setQueryData(["saver"], v)
      if (sent.trimTools !== undefined) toast.success(v.trimTools ? "Long tool descriptions will be shortened" : "Tool lists are sent in full")
      else if (sent.responseCache !== undefined) toast.success(v.responseCache ? "Repeated requests are answered from memory" : "Every request goes to a provider")
      else toast.success(v.shortenToolOutput ? "Old tool output will be shortened" : "Requests are sent exactly as received")
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
  })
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
          <p className="text-sm text-muted-foreground">An identical request sent again within 10 minutes is answered from memory and uses no quota. Only for requests that ask for a repeatable answer (temperature 0) and for embeddings.</p>
        </div>
      </CardContent>
    </Card>
  )
}
