import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router"
import { motion } from "framer-motion"
import { useEffect, useState } from "react"
import { LayoutTemplate, LogOut, Menu, Settings, UserRound } from "lucide-react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ApiProgress } from "@/components/loader"
import { Wordmark } from "@/components/logo"
import { InternetBanner } from "@/components/offline"
import { NAV, SideNav, within } from "@/components/side-nav"
import { TopNav, TopNavBrand } from "@/components/top-nav"
import { ThemeToggle } from "@/components/theme-toggle"
import { setNewNav, useNewNav } from "@/lib/new-nav"
import { LanguagePicker } from "@/components/language-picker"
import { UserAvatar } from "@/components/user-avatar"
import { t } from "@/i18n"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Sheet } from "@/components/ui/sheet"
import { api, AUTH_EVENT, getToken } from "@/lib/api"
import type { Me } from "@/lib/api-types"
import { EASE } from "@/lib/motion"
import { cn } from "@/lib/utils"

const TITLES: Record<string, string> = { "/usage": "Token usage", "/logs": "Requests", "/sessions": "Sessions", "/models": "All models", "/setup": "Setup guide", "/accounts": "Account" }
const ENTRIES = NAV.flatMap((g) => g.items.map((i) => ({ ...i, group: g.group })))

/** Which page this is, and which part of the menu it sits under. */
function where(path: string) {
  const first = `/${path.split("/")[1]}`
  const entry = ENTRIES.find((i) => [i.to, ...i.also].some((base) => within(first, base)))
  return { group: entry?.group, name: TITLES[first] ?? entry?.label }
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

function UserMenu() {
  const signOut = useSignOut()
  const navigate = useNavigate()
  const me = useMe()
  const newNav = useNewNav()
  if (!getToken()) return null
  const name = me.data?.displayName || me.data?.username || ""
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" className="h-10 gap-2 rounded-full px-1 sm:pr-3" aria-label="Your account" />}>
        <UserAvatar name={name} />
        <span className="max-w-32 truncate text-sm max-sm:hidden">{name}</span>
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
        <DropdownMenuItem onClick={() => void navigate({ to: "/profile" })}>
          <UserRound /> Profile
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => void navigate({ to: "/settings" })}>
          <Settings /> Settings
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => setNewNav(!newNav)}>
          <LayoutTemplate /> {newNav ? "Use the classic menu" : "Try the new top menu"}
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

const RAIL_KEY = "gateway-menu-rail"

/** The redesigned shell: a flat top bar with six places and no side menu (opt-in with ?newnav=1 until the redesign is done). */
function TopBarLayout() {
  const path = useRouterState({ select: (st) => st.location.pathname })
  usePageTitle(path)
  return (
    <div className="flex min-h-svh flex-col">
      <ApiProgress />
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
      <header className="glass sticky top-0 z-30 border-b bg-background/70">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-3 px-3 sm:gap-6 sm:px-6 lg:px-8">
          <TopNavBrand />
          <TopNav className="max-xl:hidden" />
          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            <LanguagePicker compact />
            <ThemeToggle className="max-sm:hidden" />
            <UserMenu />
          </div>
        </div>
        {/* narrow screens: the same six places on a second row that scrolls sideways */}
        <div className="border-t px-3 xl:hidden">
          <TopNav />
        </div>
      </header>
      <InternetBanner />
      <ViewerBanner />
      <main id="main" tabIndex={-1} className="min-w-0 flex-1 p-4 outline-none sm:p-6 lg:p-8">
        <motion.div key={path} className="mx-auto max-w-6xl" initial={{ opacity: 0, y: 14, filter: "blur(6px)" }} animate={{ opacity: 1, y: 0, filter: "blur(0px)", transitionEnd: { filter: "none" } }} transition={{ duration: 0.42, ease: EASE }}>
          <Outlet />
        </motion.div>
      </main>
    </div>
  )
}

export function Layout() {
  return useNewNav() ? <TopBarLayout /> : <SideLayout />
}

function SideLayout() {
  const path = useRouterState({ select: (st) => st.location.pathname })
  const [menu, setMenu] = useState(false)
  // narrow laptop screens start with the icons-only menu until the person chooses
  const [rail, setRail] = useState(() => (localStorage.getItem(RAIL_KEY) ?? (window.innerWidth < 1180 ? "1" : "0")) === "1")
  const toggle = () => {
    localStorage.setItem(RAIL_KEY, rail ? "0" : "1")
    setRail(!rail)
  }
  usePageTitle(path)
  useEffect(() => setMenu(false), [path])
  const here = where(path)

  return (
    <div className="flex min-h-svh">
      <ApiProgress />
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

      {/* wide screens: the menu stays at the side */}
      <aside className={cn("glass sticky top-0 hidden h-svh shrink-0 border-r border-sidebar-border bg-sidebar transition-[width] duration-300 md:block", rail ? "w-[4.75rem]" : "w-64")}>
        <SideNav pill="nav-side" rail={rail} onToggle={toggle} />
      </aside>

      {/* narrow screens: the same menu slides in from the side */}
      <Sheet open={menu} onOpenChange={setMenu} title="Menu" edgeClassName="top-15 md:hidden">
        <SideNav pill="nav-drawer" />
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="glass sticky top-0 z-30 flex h-15 shrink-0 items-center gap-2 border-b bg-background/70 px-3 sm:px-6 lg:px-8">
          <Button variant="ghost" size="icon-lg" className="md:hidden" onClick={() => setMenu(true)} aria-label="Open the menu" aria-expanded={menu}>
            <Menu />
          </Button>
          <Link to="/" className="min-w-0 md:hidden" aria-label="Gateway">
            <Wordmark className="h-6 max-[360px]:h-5" />
          </Link>
          <div className="hidden min-w-0 items-center gap-2 text-sm md:flex">
            <span className="truncate text-muted-foreground">{here.group}</span>
            <span aria-hidden className="text-muted-foreground/50">/</span>
            <motion.span key={here.name} className="truncate font-medium" initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.3, ease: EASE }}>
              {here.name}
            </motion.span>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            <LanguagePicker compact />
            <ThemeToggle className="max-sm:hidden" />
            <UserMenu />
          </div>
        </header>
        <InternetBanner />
        <ViewerBanner />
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
