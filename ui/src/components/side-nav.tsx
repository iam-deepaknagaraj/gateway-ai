import { useQuery } from "@tanstack/react-query"
import { Link, useRouterState } from "@tanstack/react-router"
import { motion } from "framer-motion"
import { GitFork, LayoutDashboard, MessageSquare, PanelLeftClose, PanelLeftOpen, Plug, ScrollText, Settings, Terminal, UserRound } from "lucide-react"
import { Logo, Wordmark } from "@/components/logo"
import { Button } from "@/components/ui/button"
import { API } from "@/lib/api"
import { cn } from "@/lib/utils"

// One entry per job. `also` lists the other pages that belong to an entry (they are reached by tabs at the top of the page).
export const NAV = [
  {
    group: "Overview",
    items: [
      { to: "/", label: "Dashboard", icon: LayoutDashboard, also: [] },
      { to: "/logs", label: "Activity", icon: ScrollText, also: ["/usage", "/sessions"] },
    ],
  },
  {
    group: "Gateway",
    items: [
      { to: "/providers", label: "Providers", icon: Plug, also: ["/models", "/accounts"] },
      { to: "/routes", label: "Routes", icon: GitFork, also: [] },
      { to: "/connect", label: "Connect", icon: Terminal, also: [] },
      { to: "/playground", label: "Playground", icon: MessageSquare, also: [] },
    ],
  },
  {
    group: "Account",
    items: [
      { to: "/profile", label: "Profile", icon: UserRound, also: [] },
      { to: "/settings", label: "Settings", icon: Settings, also: ["/setup"] },
    ],
  },
] as const

export const within = (path: string, base: string) => path === base || (base !== "/" && path.startsWith(`${base}/`))

/** Is the api answering, and how quickly. */
function useHealth() {
  return useQuery({
    queryKey: ["health"],
    queryFn: async () => {
      const from = performance.now()
      const r = await fetch(`${API}/health`)
      if (!r.ok) throw new Error("down")
      return Math.max(1, Math.round(performance.now() - from))
    },
    refetchInterval: 15_000,
    retry: false,
  })
}

function Status({ rail }: { rail?: boolean }) {
  const h = useHealth()
  const state = h.isError ? "down" : h.data === undefined ? "wait" : "up"
  const text = state === "down" ? "Offline" : state === "up" ? "Online" : "Connecting…"
  const dot = (
    <span className={cn("relative flex size-2 shrink-0 rounded-full", state === "down" ? "bg-destructive" : state === "up" ? "bg-emerald-500" : "bg-amber-500")}>
      {state === "up" && <span className="animate-beat absolute inset-0 rounded-full bg-emerald-500" />}
    </span>
  )
  if (rail) return <span className="grid size-8 place-items-center" title={`API ${text.toLowerCase()}${state === "up" ? `, ${h.data} ms` : ""}`}>{dot}<span className="sr-only">API {text}</span></span>
  return (
    <div className="flex items-center gap-2 px-2 py-1">
      {dot}
      <span className="min-w-0 flex-1 truncate text-xs font-medium">API {text.toLowerCase()}</span>
      {state === "up" && <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground tabular-nums" title="Time the API took to answer">{h.data} ms</span>}
    </div>
  )
}

/** Connection, version and the collapse button in one small card. */
function Footer({ rail, onToggle }: { rail?: boolean; onToggle?: () => void }) {
  const label = rail ? "Expand the menu" : "Collapse the menu"
  const toggle = onToggle && (
    <Button variant="ghost" size="icon-sm" className="text-muted-foreground" onClick={onToggle} aria-label={label} title={label}>
      {rail ? <PanelLeftOpen /> : <PanelLeftClose />}
    </Button>
  )
  return (
    <div className="shrink-0 border-t border-sidebar-border p-3">
      <div className={cn("rounded-xl border border-sidebar-border bg-card/60", rail ? "flex flex-col items-center gap-1 p-1" : "p-1.5")}>
        <Status rail={rail} />
        {rail ? (
          toggle
        ) : (
          <div className="mt-1 flex items-center justify-between border-t border-sidebar-border/70 pt-1.5 pr-0.5 pl-2">
            <a href="https://gateway-ai.pages.dev" target="_blank" rel="noreferrer" className="font-mono text-[11px] text-muted-foreground tabular-nums transition-colors hover:text-foreground" title="Open the Gateway website">{`Gateway v${__APP_VERSION__}`}</a>
            {toggle}
          </div>
        )}
      </div>
    </div>
  )
}

/** The menu, used as the fixed sidebar on wide screens and inside the sliding panel on narrow ones. */
export function SideNav({ rail, onToggle, pill }: { rail?: boolean; onToggle?: () => void; pill: string }) {
  const path = useRouterState({ select: (st) => st.location.pathname })
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={cn("flex h-15 shrink-0 items-center border-b border-sidebar-border px-4", rail && "justify-center px-0")}>
        <Link to="/" aria-label="Gateway" className="rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          {rail ? <Logo className="h-5" /> : <Wordmark />}
        </Link>
      </div>

      <nav className="flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto px-3 py-4" aria-label="Main">
        {NAV.map(({ group, items }) => (
          <div key={group} className="flex flex-col gap-1">
            {rail ? <div aria-hidden className="mx-3 mb-1 border-t border-sidebar-border" /> : <div className="px-3 pb-0.5 text-[10px] font-semibold tracking-[0.18em] text-muted-foreground/80 uppercase">{group}</div>}
            {items.map(({ to, label, icon: Icon, also }) => {
              const active = [to, ...also].some((base) => within(path, base))
              return (
                <Link
                  key={to}
                  to={to}
                  title={rail ? label : undefined}
                  aria-current={active ? "page" : undefined}
                  className={cn("group relative flex items-center gap-3 rounded-xl px-2 py-1.5 text-sm text-muted-foreground transition-colors outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50", rail && "justify-center px-0", active && "font-medium text-sidebar-accent-foreground hover:bg-transparent")}
                >
                  {active && (
                    <motion.span layoutId={pill} className="absolute inset-0 rounded-xl bg-sidebar-accent ring-1 ring-primary/30" transition={{ type: "spring", stiffness: 420, damping: 36 }}>
                      <span className="bg-brand absolute inset-y-2 -left-px w-[3px] rounded-full" />
                    </motion.span>
                  )}
                  <span className={cn("relative grid size-7 shrink-0 place-items-center rounded-lg transition-all duration-200 group-hover:scale-105", active && "bg-action text-white")}>
                    <Icon aria-hidden className="size-4" />
                  </span>
                  <span className={rail ? "sr-only" : "relative truncate"}>{label}</span>
                </Link>
              )
            })}
          </div>
        ))}
      </nav>

      <Footer rail={rail} onToggle={onToggle} />
    </div>
  )
}
