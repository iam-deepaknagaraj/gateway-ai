import { Link, useRouterState } from "@tanstack/react-router"
import { motion } from "framer-motion"
import { Wordmark } from "@/components/logo"
import { cn } from "@/lib/utils"

/**
 * The new, flat navigation: six places, one job each. `to` is where it goes today; `also` lists the existing pages that
 * belong under it until later phases fold them in (the old pages are removed phase by phase, see the redesign plan).
 */
const within = (path: string, base: string) => path === base || (base !== "/" && path.startsWith(`${base}/`))

export const TOP_NAV = [
  { to: "/routes", label: "Models", also: ["/models"] },
  { to: "/playground", label: "Playground", also: [] },
  { to: "/keys", label: "Keys", also: ["/providers", "/accounts"] },
  { to: "/connect", label: "Agents", also: ["/setup"] },
  { to: "/", label: "Analytics", also: ["/logs", "/usage", "/sessions"] },
  { to: "/settings", label: "Settings", also: ["/profile"] },
] as const

/** Which top-bar item owns this page. Where two items could claim a page, the earlier one in the list wins its own `to`. */
export function topNavActive(path: string) {
  const first = `/${path.split("/")[1]}`
  const exact = TOP_NAV.find((i) => within(first, i.to) && i.to !== "/")
  if (exact) return exact.to
  if (path === "/") return "/"
  return TOP_NAV.find((i) => i.also.some((base) => within(first, base)))?.to
}

export function TopNav({ className }: { className?: string }) {
  const path = useRouterState({ select: (st) => st.location.pathname })
  const active = topNavActive(path)
  return (
    <nav aria-label="Main" className={cn("flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden", className)}>
      {TOP_NAV.map(({ to, label }) => {
        const here = to === active
        return (
          <Link
            key={label}
            to={to}
            aria-current={here ? "page" : undefined}
            className={cn("relative shrink-0 rounded-lg px-3 py-2 text-sm whitespace-nowrap text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50", here && "font-medium text-foreground")}
          >
            {label}
            {here && <motion.span layoutId="top-nav-line" className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-action" transition={{ type: "spring", stiffness: 500, damping: 40 }} />}
          </Link>
        )
      })}
    </nav>
  )
}

export function TopNavBrand() {
  return (
    <Link to="/" aria-label="Gateway" className="shrink-0 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
      <Wordmark className="h-6" />
    </Link>
  )
}
