import { useEffect, useState } from "react"
import { useMutation } from "@tanstack/react-query"
import { Radio, Save } from "lucide-react"
import { toast } from "sonner"
import { api, fmtNum, fmtUsd, onError } from "@/lib/api"
import type { Account } from "@/lib/api-types"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"

const parse = (v: string, int: boolean): number | null | "bad" => {
  const t = v.trim()
  if (t === "") return null
  const x = Number(t)
  return Number.isFinite(x) && x > 0 && (!int || Number.isInteger(x)) ? x : "bad"
}

const untilText = (iso: string | null) => {
  if (!iso) return ""
  const s = Math.round((new Date(iso).getTime() - Date.now()) / 1000)
  return s <= 0 ? "" : s < 90 ? `resets in ${s}s` : s < 5400 ? `resets in ${Math.round(s / 60)} min` : `resets in ${Math.round(s / 3600)} h`
}

/** Request caps and a monthly budget for one account, plus what the provider itself says is left. */
export function AccountLimits({ account, onSaved }: { account: Account; onSaved: () => void }) {
  const [rpm, setRpm] = useState(account.rpm?.toString() ?? "")
  const [rpd, setRpd] = useState(account.rpd?.toString() ?? "")
  const [tpd, setTpd] = useState(account.tpd?.toString() ?? "")
  const [budget, setBudget] = useState(account.monthlyBudgetUsd?.toString() ?? "")
  // keep the boxes in step when the account reloads with different saved values
  useEffect(() => {
    setRpm(account.rpm?.toString() ?? "")
    setRpd(account.rpd?.toString() ?? "")
    setTpd(account.tpd?.toString() ?? "")
    setBudget(account.monthlyBudgetUsd?.toString() ?? "")
  }, [account.rpm, account.rpd, account.tpd, account.monthlyBudgetUsd])

  const save = useMutation({
    mutationFn: async () => {
      const body = { rpm: parse(rpm, true), rpd: parse(rpd, true), tpd: parse(tpd, true), monthlyBudgetUsd: parse(budget, false) }
      if (Object.values(body).includes("bad")) throw new Error("Limits must be positive numbers (whole numbers for requests and tokens), or empty for no limit")
      return api(`/api/accounts/${account.id}`, { method: "PATCH", json: body })
    },
    onSuccess: () => {
      toast.success("Limits saved")
      onSaved()
    },
    onError,
  })
  const dirty = rpm !== (account.rpm?.toString() ?? "") || rpd !== (account.rpd?.toString() ?? "") || tpd !== (account.tpd?.toString() ?? "") || budget !== (account.monthlyBudgetUsd?.toString() ?? "")
  const pct = account.monthlyBudgetUsd ? Math.min(100, (account.monthSpendUsd / account.monthlyBudgetUsd) * 100) : null
  const fresh = account.rlUpdatedAt && Date.now() - new Date(account.rlUpdatedAt).getTime() < 3600_000
  const hasRate = fresh && (account.rlReqLimit != null || account.rlReqRemaining != null || account.rlTokRemaining != null)

  return (
    <Card>
      <CardHeader>
        <CardTitle>Limits and budget</CardTitle>
        <CardDescription>The gateway stops sending requests to this account when a limit is reached, and uses your other accounts instead. Leave a box empty for no limit.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Field>
            <FieldLabel htmlFor="lim-rpm">Requests per minute</FieldLabel>
            <Input id="lim-rpm" inputMode="numeric" placeholder="no limit" value={rpm} onChange={(e) => setRpm(e.target.value)} />
            <FieldDescription>Used in the last minute: {account.usedRpm}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="lim-rpd">Requests per day</FieldLabel>
            <Input id="lim-rpd" inputMode="numeric" placeholder="no limit" value={rpd} onChange={(e) => setRpd(e.target.value)} />
            <FieldDescription>Used in the last 24 hours: {account.usedRpd}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="lim-tpd">Tokens per day</FieldLabel>
            <Input id="lim-tpd" inputMode="numeric" placeholder="no limit" value={tpd} onChange={(e) => setTpd(e.target.value)} />
            <FieldDescription>Sent and received together. Copy it from your provider's free plan.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="lim-budget">Monthly budget (USD)</FieldLabel>
            <Input id="lim-budget" inputMode="decimal" placeholder="no limit" value={budget} onChange={(e) => setBudget(e.target.value)} />
            <FieldDescription>Estimated spend this month: {fmtUsd(account.monthSpendUsd)}</FieldDescription>
          </Field>
        </div>
        {pct != null && (
          <div className="space-y-1">
            <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
              <span>This month</span>
              <span className={pct >= 100 ? "text-destructive" : ""}>
                {fmtUsd(account.monthSpendUsd)} of {fmtUsd(account.monthlyBudgetUsd)} ({Math.round(pct)}%)
              </span>
            </div>
            <Progress value={pct} />
          </div>
        )}
        {hasRate && (
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
            <Radio className="size-4" />
            <span>
              The provider reports{" "}
              {account.rlReqRemaining != null && (
                <b className="text-foreground tabular-nums">
                  {fmtNum(account.rlReqRemaining)}
                  {account.rlReqLimit != null ? ` of ${fmtNum(account.rlReqLimit)}` : ""} requests
                </b>
              )}
              {account.rlReqRemaining != null && account.rlTokRemaining != null && " and "}
              {account.rlTokRemaining != null && (
                <b className="text-foreground tabular-nums">
                  {fmtNum(account.rlTokRemaining)}
                  {account.rlTokLimit != null ? ` of ${fmtNum(account.rlTokLimit)}` : ""} tokens
                </b>
              )}{" "}
              left{untilText(account.rlResetAt) ? `, ${untilText(account.rlResetAt)}` : ""}.
            </span>
          </p>
        )}
        <div className="flex items-center gap-3">
          <Button disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
            <Save /> Save limits
          </Button>
          <span className="text-xs text-muted-foreground">Costs are estimates from each model's listed price. Models without a price count as $0; set one with the price button on a model.</span>
        </div>
      </CardContent>
    </Card>
  )
}
