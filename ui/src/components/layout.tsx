import { AlertsBanner } from "@/components/alerts"
import { CommandPalette } from "@/components/command-palette"
import { Outlet, useNavigate, useRouterState } from "@tanstack/react-router"
import { motion } from "framer-motion"
import { useEffect, useState } from "react"
import { LogOut, Menu, PanelLeftClose, PanelLeftOpen, Settings, UserRound } from "lucide-react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ApiProgress } from "@/components/loader"
import { InternetBanner } from "@/components/offline"
import { ApiStatus } from "@/components/api-status"
import { TOP_NAV, SideNav, TopNavBrand, topNavActive } from "@/components/top-nav"
import { Sheet } from "@/components/ui/sheet"
import { ThemeToggle } from "@/components/theme-toggle"
import { UserAvatar } from "@/components/user-avatar"
import { t } from "@/i18n"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { api, AUTH_EVENT, getToken } from "@/lib/api"
import type { Me } from "@/lib/api-types"
import { EASE } from "@/lib/motion"
import { cn } from "@/lib/utils"

const TITLES: Record<string, string> = {}

/** The name of this page, for the browser tab. */
function where(path: string) {
  const first = `/${path.split("/")[1]}`
  const to = topNavActive(path)
  return { name: TITLES[first] ?? TOP_NAV.find((i) => i.to === to)?.label }
}

/** The browser tab and screen readers are told which page this is. */
function usePageTitle(path: string) {
  useEffect(() => {
    const { name } = where(path)
    document.title = name ? `${t(name)} · Gateway` : "Gateway"
  }, [path])
}

function useSignOut() {
  const qc = useQueryClient()
  return async () => {
    // Revoke the session server-side (best effort), then drop to the sign-in screen.
    await api("/api/auth/logout", { method: "POST" }).catch(() => {})
    qc.clear()
    window.dispatchEvent(new Event(AUTH_EVENT))
  }
}

const useMe = () => useQuery({ queryKey: ["me"], queryFn: () => api<Me>("/api/auth/me"), enabled: !!getToken() })

function UserMenu({ compact }: { compact?: boolean }) {
  const signOut = useSignOut()
  const navigate = useNavigate()
  const me = useMe()
  if (!getToken()) return null
  const name = me.data?.displayName || me.data?.username || ""
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" className={compact ? "h-10 w-10 p-0" : "h-10 min-w-0 justify-start gap-2 px-1"} aria-label="Your account" />}>
        <UserAvatar name={name} />
        {!compact && <span className="truncate text-sm">{name}</span>}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <div className="flex items-center gap-2.5 px-2 py-2">
          <UserAvatar name={name} />
          <div className="min-w-0">
            <div className="truncate text-sm font-medium">{name}</div>
            <div className="truncate text-xs text-muted-foreground">{me.data?.role === "viewer" ? "Viewer: read-only" : "Administrator"}</div>
          </div>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => void navigate({ to: "/settings", hash: "account" })}>
          <UserRound /> Account
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => void navigate({ to: "/settings" })}>
          <Settings /> Settings
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={() => void signOut()}>
          <LogOut /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Shown to read-only accounts so a blocked action doesn't come as a surprise. */
function ViewerBanner() {
  const me = useMe()
  if (me.data?.role !== "viewer") return null
  return <div className="border-b bg-amber-500/10 px-4 py-1.5 text-center text-xs text-amber-700 dark:text-amber-300">You're signed in with a read-only account. You can look around and use the Playground, but not change anything.</div>
}

const COLLAPSED_KEY = "gateway-sidebar-collapsed"

/** The sidebar's choice between full and icons only, remembered in this browser. */
function useCollapsed() {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === "1")
  const toggle = () => {
    localStorage.setItem(COLLAPSED_KEY, collapsed ? "0" : "1")
    setCollapsed(!collapsed)
  }
  return [collapsed, toggle] as const
}

export function Layout() {
  const path = useRouterState({ select: (st) => st.location.pathname })
  usePageTitle(path)
  const [collapsed, toggleCollapsed] = useCollapsed()
  const [menu, setMenu] = useState(false) // the drawer on narrow screens
  return (
    <div className="flex min-h-svh">
      <ApiProgress />
      <CommandPalette />
      {/* first stop for the keyboard: past the menu to the page */}
      <a
        href="#main"
        onClick={(e) => {
          e.preventDefault()
          document.getElementById("main")?.focus()
        }}
        className="sr-only z-50 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <aside className={cn("sticky top-0 z-30 hidden h-svh shrink-0 flex-col border-r bg-card lg:flex", collapsed ? "w-16" : "w-56")}>
        <div className={cn("flex h-14 shrink-0 items-center border-b", collapsed ? "justify-center" : "justify-between gap-2 pr-2 pl-4")}>
          {!collapsed && <TopNavBrand />}
          <Button variant="ghost" size="icon-sm" aria-label={collapsed ? "Expand the menu" : "Collapse the menu"} aria-expanded={!collapsed} onClick={toggleCollapsed}>
            {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto py-2">
          <SideNav compact={collapsed} />
        </div>
        <div className={cn("flex shrink-0 flex-col gap-2 border-t p-2", collapsed && "items-center")}>
          <div className={cn("flex items-center justify-between gap-2", collapsed && "justify-center")}>
            {!collapsed && <ThemeToggle />}
            <ApiStatus />
          </div>
          <UserMenu compact={collapsed} />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
      <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b bg-card px-3 lg:hidden">
        <Button variant="ghost" size="icon" aria-label="Open the menu" aria-expanded={menu} onClick={() => setMenu(true)}>
          <Menu />
        </Button>
        <TopNavBrand />
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <ApiStatus />
          <UserMenu compact />
        </div>
      </header>
      <Sheet open={menu} onOpenChange={setMenu} title="Menu" className="rounded-none" edgeClassName="lg:hidden">
        <div className="flex h-14 shrink-0 items-center border-b px-4">
          <TopNavBrand />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto py-2">
          <SideNav onNavigate={() => setMenu(false)} />
        </div>
        <div className="border-t p-3">
          <ThemeToggle />
        </div>
      </Sheet>
      <InternetBanner />
      <ViewerBanner />
      <AlertsBanner />
      <main id="main" tabIndex={-1} className="min-w-0 flex-1 p-4 outline-none sm:p-6 lg:p-8">
        {/* each page comes into focus; switching tabs within one does not replay it */}
        <motion.div key={path} className="mx-auto max-w-6xl" initial={{ opacity: 0, y: 14, filter: "blur(6px)" }} animate={{ opacity: 1, y: 0, filter: "blur(0px)", transitionEnd: { filter: "none" } }} transition={{ duration: 0.42, ease: EASE }}>
          <Outlet />
        </motion.div>
      </main>
      </div>
    </div>
  )
}
