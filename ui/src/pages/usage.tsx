import { Capacity } from "@/components/capacity"
import { SavingsCard, type Savings } from "@/components/savings-card"
import { SpeedCard, type Speed } from "@/components/speed-card"
import { TokenPartsList } from "@/components/token-parts"
import type { TokenParts } from "@/lib/api-types"
import { useState } from "react"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { Download } from "lucide-react"
import { api, fmtNum, fmtUsd } from "@/lib/api"
import { EmptyState, SubHeader } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Pager, usePaged } from "@/components/pager"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { cn } from "@/lib/utils"

type Sums = { requests: number; ok: number; tokensIn: number; tokensOut: number; cost: number }
type Report = {
  unit: "hour" | "day"
  totals: Sums & { unpriced: number }
  parts?: TokenParts & { requests: number; saved?: number }
  savings?: Savings
  speed?: Speed
  series: (Sums & { at: string })[]
  models: (Sums & { accountId: number | null; requested: string; upstream: string | null; account: string | null; provider: string | null })[]
  accounts: {
    id: number
    label: string
    provider: string
    enabled: boolean
    used: Sums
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
    monthlyBudgetUsd: number | null
    monthSpendUsd: number
    cooldownUntil: string | null
  }[]
  keys: { id: number; name: string; used: Sums; tokens24h: number; dailyTokens: number | null; dailyBudgetUsd: number | null; cost24h: number }[]
}

const RANGES = [
  { value: "1", label: "24 hours" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "0", label: "All time" },
]

const compact = (n: number) => new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n)
const total = (s: Sums) => s.tokensIn + s.tokensOut
const IN = "bg-[#2a78d6] dark:bg-[#3987e5]"
const OUT = "bg-[#eb6834] dark:bg-[#d95926]"

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      <div className="text-xs text-muted-foreground">{hint}</div>
    </div>
  )
}

/** The API names buckets in the viewer's time, so they are read as written, without converting again. */
const bucketLabel = (at: string, unit: Report["unit"]) => {
  const d = new Date(at)
  return unit === "hour" ? d.toLocaleTimeString(undefined, { hour: "numeric" }) : d.toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

function Timeline({ series, unit }: { series: Report["series"]; unit: Report["unit"] }) {
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(1, ...series.map(total))
  const shown = hover != null ? series[hover] : null
  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle>Tokens over time</CardTitle>
        <CardDescription className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="flex items-center gap-1.5">
            <span className={cn("size-2.5 rounded-sm", IN)} /> Sent (input)
          </span>
          <span className="flex items-center gap-1.5">
            <span className={cn("size-2.5 rounded-sm", OUT)} /> Received (output)
          </span>
          <span className="ml-auto tabular-nums">
            {shown ? `${bucketLabel(shown.at, unit)}: ${fmtNum(shown.tokensIn)} in, ${fmtNum(shown.tokensOut)} out, ${fmtNum(shown.requests)} requests` : `Per ${unit}, peak ${compact(max)}. Point at a bar for details.`}
          </span>
        </CardDescription>
      </CardHeader>
      <CardContent>
        {/* with only a few bars the chart stays narrow, so the first and last dates sit under their own bars */}
        <div style={{ maxWidth: `${series.length * 3.125}rem` }}>
        <div className="flex h-40 items-stretch gap-0.5" onMouseLeave={() => setHover(null)}>
          {series.map((d, i) => (
            <div key={d.at} className={cn("flex max-w-12 flex-1 flex-col justify-end gap-0.5 rounded-sm", hover === i && "bg-muted")} onMouseEnter={() => setHover(i)}>
              {d.tokensOut > 0 && <div className={cn("min-h-0.5 rounded-t", OUT)} style={{ height: `${(d.tokensOut / max) * 100}%` }} />}
              {d.tokensIn > 0 && <div className={cn("min-h-0.5", IN, !d.tokensOut && "rounded-t")} style={{ height: `${(d.tokensIn / max) * 100}%` }} />}
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-xs text-muted-foreground">
          <span>{series[0] ? bucketLabel(series[0].at, unit) : ""}</span>
          <span>{series.length > 1 ? bucketLabel(series[series.length - 1].at, unit) : ""}</span>
        </div>
        </div>
      </CardContent>
    </Card>
  )
}

type Line = Sums & { key: string; name: string; sub: string }

function Breakdown({ first, rows }: { first: string; rows: Line[] }) {
  const all = rows.reduce((s, r) => s + total(r), 0)
  const paged = usePaged(rows, first)
  if (!rows.length) return <p className="py-6 text-center text-sm text-muted-foreground">Nothing in this period.</p>
  return (
    <>
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{first}</TableHead>
          <TableHead className="text-right">Requests</TableHead>
          <TableHead className="hidden text-right md:table-cell">Failed</TableHead>
          <TableHead className="hidden text-right md:table-cell">Input</TableHead>
          <TableHead className="hidden text-right md:table-cell">Output</TableHead>
          <TableHead className="text-right">Total tokens</TableHead>
          <TableHead className="hidden text-right lg:table-cell">Share</TableHead>
          <TableHead className="hidden text-right lg:table-cell">Est. cost</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {paged.rows.map((r) => (
          <TableRow key={r.key}>
            <TableCell className="max-w-72">
              <div className="truncate font-medium" title={r.name}>
                {r.name}
              </div>
              <div className="truncate text-xs text-muted-foreground">{r.sub}</div>
            </TableCell>
            <TableCell className="text-right tabular-nums">{fmtNum(r.requests)}</TableCell>
            <TableCell className="hidden text-right tabular-nums md:table-cell">{fmtNum(r.requests - r.ok)}</TableCell>
            <TableCell className="hidden text-right tabular-nums md:table-cell">{fmtNum(r.tokensIn)}</TableCell>
            <TableCell className="hidden text-right tabular-nums md:table-cell">{fmtNum(r.tokensOut)}</TableCell>
            <TableCell className="text-right font-medium tabular-nums">{fmtNum(total(r))}</TableCell>
            <TableCell className="hidden text-right tabular-nums lg:table-cell">{all ? `${((total(r) / all) * 100).toFixed(1)}%` : "-"}</TableCell>
            <TableCell className="hidden text-right tabular-nums lg:table-cell">{fmtUsd(r.cost)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
    <Pager {...paged.pager} />
    </>
  )
}

function downloadCsv(name: string, rows: (string | number)[][]) {
  // a leading = + - @ would run as a formula in a spreadsheet, so those cells are prefixed with a quote mark
  const cell = (v: string | number) => `"${String(v).replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`
  const url = URL.createObjectURL(new Blob([rows.map((r) => r.map(cell).join(",")).join("\n")], { type: "text/csv" }))
  const a = document.createElement("a")
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

/** Requests, errors and tokens per provider, added up from its keys. */
function ProviderBreakdown({ accounts }: { accounts: Report["accounts"] }) {
  const by = new Map<string, Sums>()
  for (const a of accounts) {
    const t = by.get(a.provider) ?? { requests: 0, ok: 0, tokensIn: 0, tokensOut: 0, cost: 0 }
    for (const k of Object.keys(t) as (keyof Sums)[]) t[k] += a.used[k]
    by.set(a.provider, t)
  }
  const rows = [...by].filter(([, s]) => s.requests > 0).sort((x, y) => y[1].requests - x[1].requests)
  const paged = usePaged(rows)
  if (rows.length === 0) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle>By provider</CardTitle>
        <CardDescription>Requests that came back with an error count against the provider that answered.</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Provider</TableHead>
              <TableHead className="text-right">Requests</TableHead>
              <TableHead className="text-right">Errors</TableHead>
              <TableHead className="text-right">Tokens in</TableHead>
              <TableHead className="text-right">Tokens out</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {paged.rows.map(([name, s]) => (
              <TableRow key={name}>
                <TableCell className="font-medium">{name}</TableCell>
                <TableCell className="text-right tabular-nums">{fmtNum(s.requests)}</TableCell>
                <TableCell className={cn("text-right tabular-nums", s.requests - s.ok > 0 && "text-red-600 dark:text-red-400")}>{fmtNum(s.requests - s.ok)}</TableCell>
                <TableCell className="text-right tabular-nums">{compact(s.tokensIn)}</TableCell>
                <TableCell className="text-right tabular-nums">{compact(s.tokensOut)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <Pager {...paged.pager} />
      </CardContent>
    </Card>
  )
}

export function UsageView() {
  const [days, setDays] = useState("7")
  const q = useQuery({
    queryKey: ["usage-report", days],
    queryFn: () => api<Report>(`/api/usage-report?days=${days}&tz=${-new Date().getTimezoneOffset()}`),
    refetchInterval: 15_000,
    placeholderData: keepPreviousData,
  })
  const r = q.data

  // several removed accounts look alike, so their rows are added together
  const merged = new Map<string, Line>()
  for (const m of r?.models ?? []) {
    const name = m.upstream ?? m.requested
    const sub = [m.account ?? (m.accountId == null ? "no account" : "removed account"), m.upstream && m.upstream !== m.requested ? `asked for ${m.requested}` : null].filter(Boolean).join(" · ")
    const key = `${m.account ? m.accountId : sub}:${name}:${sub}`
    const had = merged.get(key)
    merged.set(key, {
      key,
      name,
      sub,
      requests: (had?.requests ?? 0) + m.requests,
      ok: (had?.ok ?? 0) + m.ok,
      tokensIn: (had?.tokensIn ?? 0) + m.tokensIn,
      tokensOut: (had?.tokensOut ?? 0) + m.tokensOut,
      cost: (had?.cost ?? 0) + m.cost,
    })
  }
  const models = [...merged.values()].sort((a, b) => total(b) - total(a) || b.requests - a.requests)
  const byAccount: Line[] = (r?.accounts ?? [])
    .filter((a) => a.used.requests > 0)
    .map((a) => ({ ...a.used, key: String(a.id), name: a.label, sub: a.provider }))
    .sort((a, b) => total(b) - total(a))
  const byKey: Line[] = (r?.keys ?? [])
    .map((k) => ({ ...k.used, key: String(k.id), name: k.name, sub: k.dailyTokens ? `${compact(Math.max(0, k.dailyTokens - k.tokens24h))} of ${compact(k.dailyTokens)} daily tokens left` : "no daily token limit" }))
    .sort((a, b) => total(b) - total(a))

  const exportAll = () =>
    downloadCsv(`ai-routes-usage-${days === "0" ? "all" : `${days}d`}.csv`, [
      ["Model", "Account and request", "Requests", "Succeeded", "Input tokens", "Output tokens", "Total tokens", "Estimated cost USD"],
      ...models.map((m) => [m.name, m.sub, m.requests, m.ok, m.tokensIn, m.tokensOut, total(m), m.cost]),
    ])

  return (
    <>
      <SubHeader description="What you have used, and what your accounts still have available.">
        <Tabs value={days} onValueChange={(v) => setDays(String(v))} className="max-w-full min-w-0">
          <TabsList>
            {RANGES.map((o) => (
              <TabsTrigger key={o.value} value={o.value}>
                {o.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <Button variant="outline" disabled={!models.length} onClick={exportAll}>
          <Download /> CSV
        </Button>
      </SubHeader>

      {q.isError && !r && <EmptyState title="Could not load the report" hint={q.error instanceof Error ? q.error.message : "Try again."} />}
      {r && (
        <>
          <div className="mb-4 grid grid-cols-2 divide-x divide-y border bg-card lg:grid-cols-4 lg:divide-y-0">
            <Stat label="Total tokens" value={compact(total(r.totals))} hint={`${fmtNum(total(r.totals))} exactly`} />
            <Stat label="Sent / received" value={`${compact(r.totals.tokensIn)} / ${compact(r.totals.tokensOut)}`} hint="input / output" />
            <Stat label="Requests" value={fmtNum(r.totals.requests)} hint={`${fmtNum(r.totals.requests - r.totals.ok)} failed`} />
            <Stat label="Estimated cost" value={fmtUsd(r.totals.cost)} hint={r.totals.unpriced ? `${fmtNum(r.totals.unpriced)} requests have no known price` : "from model prices"} />
          </div>

          <Tabs defaultValue="overview">
            <TabsList className="mb-3">
              <TabsTrigger value="overview">Overview</TabsTrigger>
              <TabsTrigger value="breakdown">Breakdown</TabsTrigger>
              <TabsTrigger value="speed">Speed and savings</TabsTrigger>
              <TabsTrigger value="capacity">Capacity</TabsTrigger>
            </TabsList>
            <TabsContent value="overview">
              {!r.series.length && !r.accounts.some((a) => a.used.requests > 0) && <p className="border bg-card p-6 text-center text-sm text-muted-foreground">No requests in this period. Send one from the Playground and it shows up here.</p>}
              {!!r.series.length && <Timeline series={r.series} unit={r.unit} />}

              <ProviderBreakdown accounts={r.accounts} />
            </TabsContent>
            <TabsContent value="breakdown">
              <Card>
                <CardHeader>
                  <CardTitle>Breakdown</CardTitle>
                  <CardDescription>Every upstream attempt in the period. Providers that don't report token counts show 0.</CardDescription>
                </CardHeader>
                <CardContent>
                  <Tabs defaultValue="models">
                    <TabsList>
                      <TabsTrigger value="models">By model</TabsTrigger>
                      <TabsTrigger value="accounts">By account</TabsTrigger>
                      <TabsTrigger value="keys">By gateway key</TabsTrigger>
                    </TabsList>
                    <TabsContent value="models">
                      <Breakdown first="Model" rows={models} />
                    </TabsContent>
                    <TabsContent value="accounts">
                      <Breakdown first="Account" rows={byAccount} />
                    </TabsContent>
                    <TabsContent value="keys">
                      <Breakdown first="Gateway key" rows={byKey} />
                    </TabsContent>
                  </Tabs>
                </CardContent>
              </Card>
            </TabsContent>
            <TabsContent value="speed">
              {r.speed && r.speed.n > 0 && <SpeedCard speed={r.speed} />}
              {r.savings && r.savings.tokens > 0 && <SavingsCard savings={r.savings} range={days === "0" ? "of all time" : `in the last ${RANGES.find((x) => x.value === days)?.label.toLowerCase() ?? ""}`} />}

              {r.parts && r.parts.requests > 0 && (
                <Card className="mb-4">
                  <CardHeader>
                    <CardTitle>Where your input tokens go</CardTitle>
                    <CardDescription>
                      Estimated from {fmtNum(r.parts.requests)} successful requests, about {fmtNum(Math.round((r.parts.system + r.parts.tools + r.parts.history + r.parts.toolResults + r.parts.latest) / r.parts.requests))} tokens each.
                      {!!r.parts.saved && ` Shortening old tool output left out about ${fmtNum(Math.round(r.parts.saved))} more.`}
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <TokenPartsList parts={r.parts} tips />
                  </CardContent>
                </Card>
              )}

              {!(r.speed && r.speed.n > 0) && !(r.savings && r.savings.tokens > 0) && !(r.parts && r.parts.requests > 0) && <p className="border bg-card p-6 text-center text-sm text-muted-foreground">Nothing measured in this period.</p>}
            </TabsContent>
            <TabsContent value="capacity">
              <Capacity accounts={r.accounts} perRequest={r.totals.ok ? Math.round((r.totals.tokensIn + r.totals.tokensOut) / r.totals.ok) : null} />
            </TabsContent>
          </Tabs>
        </>
      )}
    </>
  )
}
