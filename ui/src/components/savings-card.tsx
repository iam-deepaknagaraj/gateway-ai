import { PiggyBank } from "lucide-react"
import { fmtNum, fmtUsd } from "@/lib/api"
import { Pager, usePaged } from "@/components/pager"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

export type Savings = {
  tokens: number
  usd: number
  toolOutput: number
  tools: number
  repeats: number
  compression: number
  cache: number
  cacheHits: number
  sent: number
  keys: { id: number | null; name: string; tokens: number; usd: number; toolOutput: number; tools: number; repeats: number; compression: number; cache: number; cacheHits: number; requests: number; tokensIn: number }[]
}

const compact = (n: number) => new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n)
const pct = (saved: number, sent: number) => (saved + sent > 0 ? Math.round((saved / (saved + sent)) * 100) : 0)

const STEPS: { key: "toolOutput" | "tools" | "repeats" | "compression" | "cache"; label: string; hint: string; color: string }[] = [
  { key: "toolOutput", label: "Shortened old tool output", hint: "File contents and command results from earlier steps, trimmed in the middle", color: "bg-[#2a78d6] dark:bg-[#3987e5]" },
  { key: "tools", label: "Shortened tool descriptions", hint: "The long instructions an editor or MCP server sends with every tool", color: "bg-[#eb6834] dark:bg-[#d95926]" },
  { key: "repeats", label: "Replaced repeated results", hint: "The same file or command output read again, swapped for a short pointer", color: "bg-[#2f9e6b] dark:bg-[#3bb37d]" },
  { key: "compression", label: "Compressed the prompt", hint: "Whitespace, duplicate lines and old turns trimmed by the compression settings", color: "bg-[#c9a227] dark:bg-[#d8b43a]" },
  { key: "cache", label: "Answered from memory", hint: "An identical repeatable request sent again within 10 minutes, so no provider was called", color: "bg-[#8a63d2] dark:bg-[#9b78e0]" },
]

export function SavingsCard({ savings, range }: { savings: Savings; range: string }) {
  const paged = usePaged(savings.keys.slice().sort((a, b) => b.tokens - a.tokens), range)
  const share = pct(savings.tokens, savings.sent)
  const top = Math.max(1, ...STEPS.map((s) => savings[s.key]))
  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <PiggyBank className="size-5 text-primary" aria-hidden /> Tokens saved
        </CardTitle>
        <CardDescription>
          What Gateway left out of requests or answered itself, {range}. Counts are estimates. Money is only counted where the model has a known input price, and answers from memory are not priced.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <p className="text-sm text-muted-foreground">Tokens saved</p>
            <p className="text-3xl font-semibold tracking-tight" title={`${fmtNum(Math.round(savings.tokens))} exactly`}>{compact(savings.tokens)}</p>
          </div>
          <div>
            <p className="text-sm text-muted-foreground">Share of input</p>
            <p className="text-3xl font-semibold tracking-tight">{share}%</p>
            <p className="text-xs text-muted-foreground">{compact(savings.tokens)} left out, {compact(savings.sent)} still sent</p>
          </div>
          <div>
            <p className="text-sm text-muted-foreground">Estimated money saved</p>
            <p className="text-3xl font-semibold tracking-tight">{fmtUsd(savings.usd)}</p>
            <p className="text-xs text-muted-foreground">at least; free models count as $0</p>
          </div>
        </div>

        <div className="space-y-3">
          {STEPS.map((s) => (
            <div key={s.key} title={s.hint}>
              <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
                <span>
                  {s.label}
                  {s.key === "cache" && savings.cacheHits > 0 && <span className="text-muted-foreground"> · {fmtNum(savings.cacheHits)} requests</span>}
                </span>
                <span className="tabular-nums text-muted-foreground">{compact(savings[s.key])}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-muted">
                <div className={`h-full rounded-full ${s.color}`} style={{ width: `${Math.max(savings[s.key] > 0 ? 2 : 0, (savings[s.key] / top) * 100)}%` }} />
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{s.hint}</p>
            </div>
          ))}
        </div>

        {savings.keys.length > 0 && (
          <div>
            <p className="mb-2 text-sm font-medium">By gateway key (editor or app)</p>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Key</TableHead>
                  <TableHead className="text-right">Saved</TableHead>
                  <TableHead className="text-right">Share</TableHead>
                  <TableHead className="text-right">Money</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">Tool output</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">Tool lists</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">Repeats</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">Compressed</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">Memory</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paged.rows.map((k) => (
                    <TableRow key={k.id ?? "none"}>
                      <TableCell className="font-medium">{k.name}</TableCell>
                      <TableCell className="text-right tabular-nums">{compact(k.tokens)}</TableCell>
                      <TableCell className="text-right tabular-nums">{pct(k.tokens, k.tokensIn)}%</TableCell>
                      <TableCell className="text-right tabular-nums">{fmtUsd(k.usd)}</TableCell>
                      <TableCell className="hidden text-right tabular-nums sm:table-cell">{compact(k.toolOutput)}</TableCell>
                      <TableCell className="hidden text-right tabular-nums sm:table-cell">{compact(k.tools)}</TableCell>
                      <TableCell className="hidden text-right tabular-nums sm:table-cell">{compact(k.repeats)}</TableCell>
                      <TableCell className="hidden text-right tabular-nums sm:table-cell">{compact(k.compression ?? 0)}</TableCell>
                      <TableCell className="hidden text-right tabular-nums sm:table-cell">{compact(k.cache)}</TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
            <Pager {...paged.pager} />
          </div>
        )}
      </CardContent>
    </Card>
  )
}
