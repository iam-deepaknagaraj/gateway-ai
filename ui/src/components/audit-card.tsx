import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { api, fmtTime } from "@/lib/api"
import type { AuditRow } from "@/lib/api-types"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

const PAGE = 15
const ok = (s: number) => s >= 200 && s < 300

/** Every change made through the admin API: who, what, when, from where, and whether it worked. Request contents are never kept. */
export function AuditCard() {
  const [page, setPage] = useState(0)
  const q = useQuery({ queryKey: ["audit", page], queryFn: () => api<{ rows: AuditRow[]; total: number }>(`/api/audit?limit=${PAGE}&offset=${page * PAGE}`), placeholderData: (p) => p })
  const total = q.data?.total ?? 0
  return (
    <Card>
      <CardHeader>
        <CardTitle>Admin activity</CardTitle>
        <CardDescription>Changes and sign-ins, newest first. Request contents (keys, passwords) are never recorded. Kept for 180 days.</CardDescription>
      </CardHeader>
      <CardContent className="px-1 sm:px-4">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Who</TableHead>
              <TableHead>Action</TableHead>
              <TableHead className="hidden sm:table-cell">From</TableHead>
              <TableHead className="w-16">Result</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {q.data?.rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="text-xs whitespace-nowrap text-muted-foreground">{fmtTime(r.ts)}</TableCell>
                <TableCell className="font-medium">{r.actor}</TableCell>
                <TableCell className="max-w-[16rem] truncate font-mono text-xs" title={`${r.method} ${r.path}`}>
                  {r.method} {r.path.replace(/^\/api\//, "")}
                </TableCell>
                <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">{r.ip}</TableCell>
                <TableCell>
                  <Badge variant={ok(r.status) ? "secondary" : "destructive"}>{r.status}</Badge>
                </TableCell>
              </TableRow>
            ))}
            {q.data && q.data.rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="py-6 text-center text-sm text-muted-foreground">
                  Nothing recorded yet.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        {total > PAGE && (
          <div className="flex items-center justify-between px-3 pt-3 text-xs text-muted-foreground">
            <span>
              {page * PAGE + 1}-{Math.min(total, (page + 1) * PAGE)} of {total}
            </span>
            <span className="flex gap-2">
              <Button size="xs" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>
                Newer
              </Button>
              <Button size="xs" variant="outline" disabled={(page + 1) * PAGE >= total} onClick={() => setPage(page + 1)}>
                Older
              </Button>
            </span>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
