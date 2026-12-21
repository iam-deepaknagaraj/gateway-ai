import { Link, useRouterState } from "@tanstack/react-router"
import { Boxes, ChartColumn, KeyRound, MessageSquare, Plug, Settings } from "lucide-react"
import { Logo, Wordmark } from "@/components/logo"
import { cn } from "@/lib/utils"

/**
 * The new, flat navigation: six places, one job each. `to` is where it goes today; `also` lists the existing pages that
 * belong under it until later phases fold them in (the old pages are removed phase by phase, see the redesign plan).
 */
const within = (path: string, base: string) => path === base || (base !== "/" && path.startsWith(`${base}/`))

export const TOP_NAV = [
  { to: "/models", label: "Models", icon: Boxes, also: [] },
  { to: "/playground", label: "Playground", icon: MessageSquare, also: [] },
  { to: "/keys", label: "Keys", icon: KeyRound, also: [] },
  { to: "/agents", label: "Agents", icon: Plug, also: [] },
  { to: "/analytics", label: "Analytics", icon: ChartColumn, also: [] },
  { to: "/settings", label: "Settings", icon: Settings, also: [] },
] as const

/** Which top-bar item owns this page. Where two items could claim a page, the earlier one in the list wins its own `to`. */
export function topNavActive(path: string) {
  const first = `/${path.split("/")[1]}`
  const exact = TOP_NAV.find((i) => within(first, i.to))
  if (exact) return exact.to
  return TOP_NAV.find((i) => i.also.some((base) => within(first, base)))?.to
}

/** The menu as a column. `compact` shows the icons only; `onNavigate` lets the phone drawer close itself. */
export function SideNav({ compact, onNavigate }: { compact?: boolean; onNavigate?: () => void }) {
  const path = useRouterState({ select: (st) => st.location.pathname })
  const active = topNavActive(path)
  return (
    <nav aria-label="Main" className="flex flex-col">
      {TOP_NAV.map(({ to, label, icon: Icon }) => {
        const here = to === active
        return (
          <Link
            key={label}
            to={to}
            onClick={onNavigate}
            aria-current={here ? "page" : undefined}
            title={compact ? label : undefined}
            className={cn(
              "flex h-11 items-center gap-3 border-l-2 border-l-transparent px-4 text-sm text-muted-foreground transition-colors outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
              compact && "justify-center px-0",
              here && "border-l-primary bg-muted font-medium text-foreground",
            )}
          >
            <Icon aria-hidden className={cn("size-4 shrink-0", here && "text-primary")} />
            <span className={cn("truncate", compact && "sr-only")}>{label}</span>
          </Link>
        )
      })}
    </nav>
  )
}

export function TopNavBrand({ compact }: { compact?: boolean }) {
  return (
    <Link to="/" aria-label="Gateway" className="flex min-w-0 shrink-0 items-center outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
      {compact ? <Logo className="h-4" /> : <Wordmark className="h-6" />}
    </Link>
  )
}
