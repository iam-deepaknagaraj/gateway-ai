import { Link } from "@tanstack/react-router"
import { fmtNum, fmtTime, fmtUsd } from "@/lib/api"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Progress } from "@/components/ui/progress"

export type CapacityAccount = {
  id: number
  label: string
  provider: string
  enabled: boolean
  tokens24h: number
  requests24h: number
  tokLimit: number | null
  tokRemaining: number | null
  reqLimit: number | null
  reqRemaining: number | null
  reportedAt: string | null
  resetAt: string | null
  rpd: number | null
  tpd?: number | null
  restingModels?: number
  tokens1h?: number
  requests1h?: number
  monthlyBudgetUsd: number | null
  monthSpendUsd: number
  cooldownUntil: string | null
}

const compact = (n: number) => new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n)

function ago(iso: string) {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  return s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129_600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`
}

/** Hours until a daily limit of yours is reached at the last hour's pace; null when there is no limit or no use. */
function hoursLeft(a: CapacityAccount) {
  const each = [
    a.rpd != null && a.requests1h ? (a.rpd - a.requests24h) / a.requests1h : null,
    a.tpd != null && a.tokens1h ? (a.tpd - a.tokens24h) / a.tokens1h : null,
  ].filter((h): h is number => h != null && h > 0)
  return each.length ? Math.min(...each) : null
}

const span = (hours: number) => (hours < 1 ? `${Math.max(1, Math.round(hours * 60))} minutes` : hours < 1.5 ? "1 hour" : `${Math.round(hours)} hours`)

type State = "ready" | "resting" | "used up"

function stateOf(a: CapacityAccount): State {
  const now = Date.now()
  if ((a.rpd != null && a.requests24h >= a.rpd) || (a.tpd != null && a.tokens24h >= a.tpd) || (a.monthlyBudgetUsd != null && a.monthSpendUsd >= a.monthlyBudgetUsd)) return "used up"
  if ((a.tokRemaining === 0 || a.reqRemaining === 0) && a.resetAt && new Date(a.resetAt).getTime() > now) return "used up"
  return a.cooldownUntil && new Date(a.cooldownUntil).getTime() > now ? "resting" : "ready"
}

/** What is left of a limit. The words say the same as the bar, so the bar is never the only signal. */
function Left({ label, left, limit }: { label: string; left: number; limit: number | null }) {
  const pct = limit ? Math.max(0, Math.min(100, (left / limit) * 100)) : null
  return (
    <div className="space-y-1">
      <div className="flex justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-medium tabular-nums">
          {compact(left)}
          {limit ? ` of ${compact(limit)}` : ""} left
          {pct != null && pct < 10 ? " · almost used up" : ""}
        </span>
      </div>
      {pct != null && <Progress value={pct} aria-label={label} />}
    </div>
  )
}

/** How much can still be used today. Only limits somebody actually stated are counted: nothing here is guessed. */
export function Capacity({ accounts, perRequest }: { accounts: CapacityAccount[]; perRequest: number | null }) {
  const rows = accounts.filter((a) => a.enabled).map((a) => ({ a, state: stateOf(a) }))
  rows.sort((x, y) => Number(y.state === "ready") - Number(x.state === "ready") || y.a.tokens24h - x.a.tokens24h)
  const ready = rows.filter((r) => r.state === "ready")
  const capped = rows.filter((r) => r.a.tpd != null)
  const tokensLeft = capped.reduce((n, r) => n + Math.max(0, r.a.tpd! - r.a.tokens24h), 0)
  const soonest = ready
    .map(({ a }) => ({ a, hours: hoursLeft(a) }))
    .filter((x): x is { a: CapacityAccount; hours: number } => x.hours != null && x.hours < 24)
    .sort((x, y) => x.hours - y.hours)[0]
  const unknown = rows.length - rows.filter((r) => r.a.tpd != null || r.a.rpd != null).length

  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle>Capacity today</CardTitle>
        <CardDescription>
          {ready.length} of {rows.length} accounts can take a request now.{" "}
          {capped.length > 0 &&
            `Under your daily token limits, ${compact(tokensLeft)} tokens are left on ${capped.length} ${capped.length === 1 ? "account" : "accounts"}${perRequest ? `, about ${fmtNum(Math.floor(tokensLeft / perRequest))} requests of your usual size` : ""}. `}
          {soonest && `At the last hour's pace, ${soonest.a.label} reaches its daily limit first, in about ${span(soonest.hours)}. `}
          {unknown > 0 && `${unknown} ${unknown === 1 ? "account has" : "accounts have"} no daily limit set, so what is left there is unknown: open an account to add the limit from its free plan.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {rows.map(({ a, state }) => {
          const reported = a.tokRemaining != null || a.reqRemaining != null
          return (
            <div key={a.id} className="space-y-3 rounded-lg border p-3">
              <div className="flex items-center gap-2">
                <ProviderLogo name={a.provider} className="size-8" />
                <div className="min-w-0 flex-1">
                  <Link to="/accounts/$id" params={{ id: String(a.id) }} className="block truncate py-0.5 text-sm font-medium hover:underline">
                    {a.label}
                  </Link>
                  <div className="text-xs text-muted-foreground tabular-nums">
                    {compact(a.tokens24h)} tokens, {fmtNum(a.requests24h)} requests in 24 h
                  </div>
                </div>
                <Badge variant={state === "ready" ? "secondary" : state === "resting" ? "outline" : "destructive"}>{state === "ready" ? "Ready" : state === "resting" ? "Resting" : "Used up"}</Badge>
              </div>
              {a.tpd != null && <Left label="Tokens today (your limit)" left={Math.max(0, a.tpd - a.tokens24h)} limit={a.tpd} />}
              {a.rpd != null && <Left label="Requests today (your limit)" left={Math.max(0, a.rpd - a.requests24h)} limit={a.rpd} />}
              {state === "ready" && hoursLeft(a) != null && (
                <div className="text-xs text-muted-foreground">{hoursLeft(a)! < 24 ? `At this pace: used up in about ${span(hoursLeft(a)!)}` : "At this pace: lasts the day"}</div>
              )}
              {a.tokRemaining != null && <Left label="Tokens (provider says)" left={a.tokRemaining} limit={a.tokLimit} />}
              {a.reqRemaining != null && <Left label="Requests (provider says)" left={a.reqRemaining} limit={a.reqLimit} />}
              {a.monthlyBudgetUsd != null && (
                <div className="text-xs">
                  Budget: {fmtUsd(Math.max(0, a.monthlyBudgetUsd - a.monthSpendUsd))} of {fmtUsd(a.monthlyBudgetUsd)} left this month
                </div>
              )}
              {!!a.restingModels && <div className="text-xs text-muted-foreground">{a.restingModels === 1 ? "1 model is resting" : `${a.restingModels} models are resting`}</div>}
              {!reported && a.tpd == null && a.rpd == null && <div className="text-xs text-muted-foreground">No limit known.</div>}
              {reported && a.reportedAt && (
                <div className="text-xs text-muted-foreground">
                  Provider figures from {ago(a.reportedAt)}, for its own window (often a minute)
                  {a.resetAt && new Date(a.resetAt).getTime() > Date.now() && new Date(a.resetAt).getTime() < Date.now() + 31 * 86_400_000 ? `; resets ${fmtTime(a.resetAt)}` : ""}
                </div>
              )}
            </div>
          )
        })}
      </CardContent>
    </Card>
  )
}
