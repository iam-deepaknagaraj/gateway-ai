import { useEffect, useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { toast } from "sonner"
import { Save } from "lucide-react"
import { api, onError } from "@/lib/api"
import type { SecuritySettings } from "@/lib/api-types"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"

const lines = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean)

/** Who may reach the admin UI and the gateway, and which websites may call it from a browser. */
export function SecurityCard() {
  const q = useQuery({ queryKey: ["security"], queryFn: () => api<SecuritySettings>("/api/security") })
  const [admin, setAdmin] = useState("")
  const [gateway, setGateway] = useState("")
  const [cors, setCors] = useState("")
  useEffect(() => {
    if (!q.data) return
    setAdmin(q.data.adminAllowIps.join("\n"))
    setGateway(q.data.gatewayAllowIps.join("\n"))
    setCors(q.data.corsOrigins.join("\n"))
  }, [q.data])
  const save = useMutation({
    mutationFn: () => api<SecuritySettings>("/api/security", { method: "PUT", json: { adminAllowIps: lines(admin), gatewayAllowIps: lines(gateway), corsOrigins: lines(cors) } }),
    onSuccess: () => {
      toast.success("Saved")
      void q.refetch()
    },
    onError,
  })
  return (
    <Card>
      <CardHeader>
        <CardTitle>Network access</CardTitle>
        <CardDescription>
          Only matters if the server can be reached from other computers. This computer is always allowed. Your address right now: <b>{q.data?.yourIp ?? "…"}</b>
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="sec-admin">Admin UI: allowed addresses</Label>
          <Textarea id="sec-admin" rows={3} value={admin} onChange={(e) => setAdmin(e.target.value)} placeholder={"One per line, for example:\n203.0.113.5\n192.168.1.0/24"} />
          <p className="text-xs text-muted-foreground">Empty means anyone who can reach the server (they still need to sign in). You can't save a list that excludes your own address.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="sec-gw">Gateway (/v1): allowed addresses</Label>
          <Textarea id="sec-gw" rows={3} value={gateway} onChange={(e) => setGateway(e.target.value)} placeholder="One per line. Empty means any address with a valid gateway key." />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="sec-cors">Websites allowed to call this from a browser (CORS)</Label>
          <Textarea id="sec-cors" rows={3} value={cors} onChange={(e) => setCors(e.target.value)} placeholder={"One origin per line, for example:\nhttps://app.example.com"} />
          <p className="text-xs text-muted-foreground">localhost is always allowed. Other sites need to be listed here before a browser app on them can use the gateway.</p>
        </div>
        <Button disabled={save.isPending || q.isPending} onClick={() => save.mutate()}>
          <Save /> Save
        </Button>
      </CardContent>
    </Card>
  )
}
