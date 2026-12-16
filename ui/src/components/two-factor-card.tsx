import { useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import QRCode from "qrcode"
import { toast } from "sonner"
import { Copy, ShieldCheck, ShieldOff, KeyRound } from "lucide-react"
import { api, onError } from "@/lib/api"
import type { Me } from "@/lib/api-types"
import { useInvalidate } from "@/lib/queries"
import { copy } from "@/components/common"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

/** Two-factor sign-in with an authenticator app (Google Authenticator, 1Password, Authy…). */
export function TwoFactorCard() {
  const invalidate = useInvalidate()
  const me = useQuery({ queryKey: ["me"], queryFn: () => api<Me>("/api/auth/me") })
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null)
  const [code, setCode] = useState("")
  const [recovery, setRecovery] = useState<string[] | null>(null)
  const [off, setOff] = useState(false)
  const [password, setPassword] = useState("")

  const start = useMutation({
    mutationFn: async () => {
      const r = await api<{ secret: string; otpauthUrl: string }>("/api/auth/2fa/setup", { method: "POST" })
      return { secret: r.secret, qr: await QRCode.toDataURL(r.otpauthUrl, { margin: 1, width: 220 }) }
    },
    onSuccess: (r) => {
      setCode("")
      setSetup(r)
    },
    onError,
  })
  const enable = useMutation({
    mutationFn: () => api<{ recoveryCodes: string[] }>("/api/auth/2fa/enable", { method: "POST", json: { code } }),
    onSuccess: (r) => {
      setSetup(null)
      setRecovery(r.recoveryCodes)
      invalidate("me", "users")
    },
    onError,
  })
  const disable = useMutation({
    mutationFn: () => api("/api/auth/2fa/disable", { method: "POST", json: { password, code } }),
    onSuccess: () => {
      setOff(false)
      setPassword("")
      setCode("")
      invalidate("me", "users")
      toast.success("Two-factor turned off")
    },
    onError,
  })

  // A real user account is needed: the ADMIN_TOKEN and AUTH_DISABLED modes have none.
  if (!me.data || me.data.id === 0) return null
  const on = me.data.totpEnabled

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Two-factor sign-in {on ? <Badge variant="secondary">On</Badge> : <Badge variant="outline">Off</Badge>}
        </CardTitle>
        <CardDescription>After your password, sign-in also asks for a 6-digit code from an authenticator app on your phone. Strongly recommended if this server can be reached from other computers.</CardDescription>
      </CardHeader>
      <CardContent>
        {on ? (
          <Button variant="outline" onClick={() => { setCode(""); setPassword(""); setOff(true) }}>
            <ShieldOff /> Turn off
          </Button>
        ) : (
          <Button disabled={start.isPending} onClick={() => start.mutate()}>
            <ShieldCheck /> Set up two-factor
          </Button>
        )}
      </CardContent>

      <Dialog open={!!setup} onOpenChange={(o) => !o && setSetup(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader icon={<ShieldCheck />}>
            <DialogTitle>Set up two-factor</DialogTitle>
            <DialogDescription>Scan this with your authenticator app, then type the 6-digit code it shows.</DialogDescription>
          </DialogHeader>
          {setup && (
            <div className="flex flex-col items-center gap-3">
              <img src={setup.qr} alt="QR code for your authenticator app" className="size-44 rounded-lg border bg-white p-1" />
              <div className="flex w-full items-center gap-2 text-xs">
                <span className="text-muted-foreground">Can't scan? Enter this key:</span>
                <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1">{setup.secret}</code>
                <Button size="icon-xs" variant="ghost" aria-label="Copy key" onClick={() => copy(setup.secret, "Key copied")}>
                  <Copy />
                </Button>
              </div>
              <div className="w-full space-y-1.5">
                <Label htmlFor="tf-code" required>6-digit code</Label>
                <Input id="tf-code" inputMode="numeric" autoComplete="one-time-code" placeholder="123456" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === "Enter" && code.trim() && enable.mutate()} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setSetup(null)}>
              Cancel
            </Button>
            <Button disabled={enable.isPending || code.trim().length < 6} onClick={() => enable.mutate()}>
              Turn on
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!recovery} onOpenChange={() => undefined}>
        <DialogContent className="sm:max-w-md" showCloseButton={false}>
          <DialogHeader icon={<KeyRound />}>
            <DialogTitle>Save your recovery codes</DialogTitle>
            <DialogDescription>If you lose your phone, each of these signs you in once. They are shown only now, so store them somewhere safe (a password manager is ideal).</DialogDescription>
          </DialogHeader>
          <ul className="grid grid-cols-2 gap-2 rounded-lg border bg-muted/40 p-3 font-mono text-sm">
            {recovery?.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <DialogFooter className="sm:justify-between">
            <Button variant="outline" onClick={() => recovery && copy(recovery.join("\n"), "Codes copied")}>
              <Copy /> Copy all
            </Button>
            <Button onClick={() => setRecovery(null)}>I've saved them</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={off} onOpenChange={setOff}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader icon={<ShieldOff />} tone="danger">
            <DialogTitle>Turn off two-factor</DialogTitle>
            <DialogDescription>Enter your password and a current code (or a recovery code).</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="tf-pw" required>Password</Label>
              <Input id="tf-pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tf-off-code" required>Code</Label>
              <Input id="tf-off-code" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOff(false)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={disable.isPending || !password || !code.trim()} onClick={() => disable.mutate()}>
              Turn off
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
