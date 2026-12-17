import { Zap } from "lucide-react"
import { fmtNum } from "@/lib/api"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

export type Speed = {
  n: number
  streamed: number
  ttft: number | null
  total: number | null
  routes: { model: string; n: number; streamed: number; ttft: number | null; total: number | null }[]
}

const secs = (ms: number | null) => (ms == null ? "-" : ms < 950 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`)

/** How quickly answers start and finish. Cached answers are left out, since they would make everything look instant. */
export function SpeedCard({ speed }: { speed: Speed }) {
  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Zap className="size-5 text-primary" aria-hidden /> Speed
        </CardTitle>
        <CardDescription>
          Time to the first words is what you feel in an editor. It is measured for streamed answers, which is what most editors use. The "fastest" strategy ranks models by it.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <p className="text-sm text-muted-foreground">Average time to first words</p>
            <p className="text-3xl font-semibold tracking-tight">{secs(speed.ttft)}</p>
            <p className="text-xs text-muted-foreground">{fmtNum(speed.streamed)} streamed answers</p>
          </div>
          <div>
            <p className="text-sm text-muted-foreground">Average total time</p>
            <p className="text-3xl font-semibold tracking-tight">{secs(speed.total)}</p>
            <p className="text-xs text-muted-foreground">until the answer was complete</p>
          </div>
          <div>
            <p className="text-sm text-muted-foreground">Answers measured</p>
            <p className="text-3xl font-semibold tracking-tight">{fmtNum(speed.n)}</p>
            <p className="text-xs text-muted-foreground">from a provider, not from memory</p>
          </div>
        </div>
        {speed.routes.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Route or model</TableHead>
                <TableHead className="text-right">Answers</TableHead>
                <TableHead className="text-right">First words</TableHead>
                <TableHead className="text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {speed.routes.map((r) => (
                <TableRow key={r.model}>
                  <TableCell className="max-w-56 truncate font-medium" title={r.model}>{r.model}</TableCell>
                  <TableCell className="text-right tabular-nums">{fmtNum(r.n)}</TableCell>
                  <TableCell className="text-right tabular-nums">{secs(r.ttft)}</TableCell>
                  <TableCell className="text-right tabular-nums">{secs(r.total)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}
