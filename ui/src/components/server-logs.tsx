import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { EmptyState } from "@/components/common"
import { Pager, usePaged } from "@/components/pager"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { api } from "@/lib/api"
import { cn } from "@/lib/utils"

type Row = { id: number; level: string; source: string | null; event: string | null; model: string | null; message: string; createdAt: string }

/** What the server itself noticed: models put to rest, unexpected failures. Kept 30 days, never holds a request or a key. */
export function ServerLogsView() {
  const [level, setLevel] = useState<"all" | "warn" | "error">("all")
  const q = useQuery({ queryKey: ["server-logs", level], queryFn: () => api<Row[]>(`/api/server-logs?limit=200${level === "all" ? "" : `&level=${level}`}`), refetchInterval: 5000 })
  const paged = usePaged(q.data ?? [], level)
  return (
    <div>
      <Tabs value={level} onValueChange={(v) => setLevel(v as typeof level)} className="mb-3">
        <TabsList>
          <TabsTrigger value="all">All</TabsTrigger>
          <TabsTrigger value="warn">Warnings</TabsTrigger>
          <TabsTrigger value="error">Errors</TabsTrigger>
        </TabsList>
      </Tabs>
      {q.data && q.data.length === 0 ? (
        <EmptyState title="Nothing to report" hint="Warnings and errors from the server appear here, for 30 days." />
      ) : (
        <ul className="divide-y overflow-hidden border bg-card text-sm">
          {paged.rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
              <Badge variant="outline" className={cn(r.level === "error" ? "text-red-600 dark:text-red-400" : "text-amber-600 dark:text-amber-400")}>
                {r.level}
              </Badge>
              <span className="min-w-0 flex-1 break-words">{r.message}</span>
              <span className="text-xs text-muted-foreground tabular-nums">{new Date(r.createdAt).toLocaleString()}</span>
            </li>
          ))}
        </ul>
      )}
      <Pager {...paged.pager} />
    </div>
  )
}
