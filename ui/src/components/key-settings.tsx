import { useMutation } from "@tanstack/react-query"
import { Gauge } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { api, onError } from "@/lib/api"
import type { Account } from "@/lib/api-types"
import { useInvalidate } from "@/lib/queries"

/** Two optional settings of one provider key: a monthly token budget you know about, and a proxy for this key's requests. */
export function KeySettings({ account, onClose }: { account: Account; onClose: () => void }) {
  const invalidate = useInvalidate()
  const [budget, setBudget] = useState(account.monthlyTokenBudget ?? "")
  const [proxy, setProxy] = useState("") // never filled in: the stored URL may hold a password and is not sent to the browser
  const [clearProxy, setClearProxy] = useState(false)
  const save = useMutation({
    mutationFn: () => api(`/api/accounts/${account.id}`, { method: "PATCH", json: { monthlyTokenBudget: budget.trim(), ...(clearProxy ? { proxy: "" } : proxy.trim() ? { proxy: proxy.trim() } : {}) } }),
    onSuccess: () => {
      invalidate("accounts", "ranking-budget")
      toast.success("Key settings saved")
      onClose()
    },
    onError,
  })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader icon={<Gauge />}>
          <DialogTitle>
            {account.providerName} · {account.label}
          </DialogTitle>
          <DialogDescription>Both settings are optional.</DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="key-budget">Monthly token budget</FieldLabel>
          <Input id="key-budget" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="30M, 500K/day or 30000000" inputMode="text" />
          <FieldDescription>Use it when you know this key's allowance and the provider does not publish one. It replaces the published figure on the Models page. Leave empty to use the published one.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="key-proxy">Proxy for this key</FieldLabel>
          <Input
            id="key-proxy"
            value={proxy}
            onChange={(e) => (setProxy(e.target.value), setClearProxy(false))}
            placeholder={account.hasProxy ? `Set (${account.proxyHost}). Type a new URL to replace it` : "http://user:password@host:8080"}
            autoComplete="off"
            spellCheck={false}
          />
          <FieldDescription>
            Requests made with this key go out through this proxy (http or https). Saved encrypted; the password is never shown again. Without one, the gateway-wide proxy is used if there is one.
          </FieldDescription>
          {account.hasProxy && (
            <Button type="button" variant="ghost" size="sm" className="justify-start text-muted-foreground" disabled={clearProxy} onClick={() => (setClearProxy(true), setProxy(""))}>
              {clearProxy ? "The proxy will be removed on Save" : "Remove this key's proxy"}
            </Button>
          )}
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
