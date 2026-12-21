import { Pager, usePaged } from "@/components/pager"
import { Zap } from "lucide-react"
import { fmtNum } from "@/lib/api"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

type Times = {
  n: number
  streamed: number
  ttft: number | null
  total: number | null
  ttft50: number | null
  ttft95: number | null
  total50: number | null
  total95: number | null
}
export type Speed = Times & { routes: (Times & { model: string })[] }

const secs = (ms: number | null) => (ms == null ? "-" : ms < 950 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`)

/** How quickly answers start and finish. Cached answers are left out, since they would make everything look instant. */
export function SpeedCard({ speed }: { speed: Speed }) {
  const paged = usePaged(speed.routes)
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
            <p className="text-sm text-muted-foreground">Time to first words (p50)</p>
            <p className="text-3xl font-semibold tracking-tight">{secs(speed.ttft50)}</p>
            <p className="text-xs text-muted-foreground">
              p95 {secs(speed.ttft95)} · average {secs(speed.ttft)} · {fmtNum(speed.streamed)} streamed
            </p>
          </div>
          <div>
            <p className="text-sm text-muted-foreground">Total time (p50)</p>
            <p className="text-3xl font-semibold tracking-tight">{secs(speed.total50)}</p>
            <p className="text-xs text-muted-foreground">
              p95 {secs(speed.total95)} · average {secs(speed.total)}
            </p>
          </div>
          <div>
            <p className="text-sm text-muted-foreground">Answers measured</p>
            <p className="text-3xl font-semibold tracking-tight">{fmtNum(speed.n)}</p>
            <p className="text-xs text-muted-foreground">from a provider, not from memory</p>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">p50 is the typical answer: half were quicker. p95 is the slow end: 95 in 100 were quicker.</p>
        {speed.routes.length > 0 && (
          <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Route or model</TableHead>
                <TableHead className="text-right">Answers</TableHead>
                <TableHead className="text-right">First words p50</TableHead>
                <TableHead className="text-right">p95</TableHead>
                <TableHead className="text-right">Total p50</TableHead>
                <TableHead className="text-right">p95</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paged.rows.map((r) => (
                <TableRow key={r.model}>
                  <TableCell className="max-w-56 truncate font-medium" title={r.model}>{r.model}</TableCell>
                  <TableCell className="text-right tabular-nums">{fmtNum(r.n)}</TableCell>
                  <TableCell className="text-right tabular-nums">{secs(r.ttft50)}</TableCell>
                  <TableCell className="text-right tabular-nums">{secs(r.ttft95)}</TableCell>
                  <TableCell className="text-right tabular-nums">{secs(r.total50)}</TableCell>
                  <TableCell className="text-right tabular-nums">{secs(r.total95)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Pager {...paged.pager} />
          </>
        )}
      </CardContent>
    </Card>
  )
}
