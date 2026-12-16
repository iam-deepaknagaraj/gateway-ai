import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { TriangleAlert } from "lucide-react"
import { api } from "@/lib/api"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

type Health = { route: string; state: "ok" | "backup" | "blocked"; message: string }

/** Says before you start coding that a route cannot serve a large request right now. Nothing is shown when all is well. */
export function RouteHealth({ link }: { link?: boolean }) {
  const health = useQuery({ queryKey: ["route-health"], queryFn: () => api<Health[]>("/api/route-health"), refetchInterval: 30_000 })
  const bad = (health.data ?? []).filter((h) => h.state !== "ok")
  if (!bad.length) return null
  return (
    <div role="status" className="mb-4 space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3">
      <div className="flex items-center gap-2 text-sm font-medium">
        <TriangleAlert className="size-4 shrink-0 text-amber-700 dark:text-amber-400" /> Large coding requests may struggle right now
      </div>
      <ul className="space-y-1 text-sm text-muted-foreground">
        {bad.map((h) => (
          <li key={h.route}>
            <span className="font-medium text-foreground">{h.route}</span>: {h.message}
          </li>
        ))}
      </ul>
      {link && (
        <Link to="/routes" className={cn(buttonVariants({ size: "sm", variant: "outline" }))}>
          Open Routes
        </Link>
      )}
    </div>
  )
}
