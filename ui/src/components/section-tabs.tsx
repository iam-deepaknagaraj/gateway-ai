import { Link } from "@tanstack/react-router"
import { cn } from "@/lib/utils"

const SECTIONS = {
  activity: { label: "Activity", pages: [{ to: "/logs", label: "Requests" }, { to: "/sessions", label: "Sessions" }, { to: "/usage", label: "Token usage" }] },
  providers: { label: "Providers", pages: [{ to: "/providers", label: "Providers" }, { to: "/models", label: "All models" }] },
} as const

/** The pages that share one menu entry. These are links, so each keeps its own address. */
export function SectionTabs({ section }: { section: keyof typeof SECTIONS }) {
  const { label, pages } = SECTIONS[section]
  return (
    <nav aria-label={`${label} pages`} className="mb-4 flex w-fit max-w-full gap-1 overflow-x-auto rounded-xl bg-muted/80 p-1 ring-1 ring-border/60">
      {pages.map((p) => (
        <Link
          key={p.to}
          to={p.to}
          className={cn("shrink-0 rounded-lg px-3 py-1.5 text-sm text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50")}
          activeProps={{ className: "bg-card font-medium text-foreground! shadow-sm ring-1 ring-primary/35" }}
        >
          {p.label}
        </Link>
      ))}
    </nav>
  )
}
