import { useIsFetching, useIsMutating } from "@tanstack/react-query"
import { AnimatePresence, motion } from "framer-motion"
import { useEffect, useId, useState } from "react"
import { Logo } from "@/components/logo"
import { cn } from "@/lib/utils"

/** The small spinner used inside buttons and lines of text: two arcs chasing each other. */
export function Spinner({ className }: { className?: string }) {
  const id = useId()
  return (
    <svg viewBox="0 0 24 24" className={cn("animate-spin", className)} fill="none" strokeWidth="2.8" strokeLinecap="round" aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stopColor="currentColor" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0.35" />
        </linearGradient>
      </defs>
      <circle cx="12" cy="12" r="9.5" stroke="currentColor" opacity="0.16" />
      <path d="M12 2.5A9.5 9.5 0 0 1 21.5 12" stroke={`url(#${id})`} />
      <path d="M12 21.5A9.5 9.5 0 0 1 2.5 12" stroke={`url(#${id})`} />
    </svg>
  )
}

/** A bar of light that runs from side to side. */
export function ScanBar({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn("block h-[3px] w-40 overflow-hidden rounded-full bg-primary/15", className)}>
      <span className="animate-sweep block h-full w-1/3 rounded-full bg-linear-to-r from-tech via-primary to-brand-2" />
    </span>
  )
}

/** The loader for a page or the whole app: requests flowing through the gateway. */
export function GatewayLoader({ label = "Loading…", full, className }: { label?: string; full?: boolean; className?: string }) {
  return (
    <div role="status" className={cn("flex flex-col items-center justify-center gap-4 text-sm text-muted-foreground", full ? "min-h-svh" : "py-16", className)}>
      <Logo busy className="h-14" />
      <ScanBar />
      <span>{label}</span>
    </div>
  )
}

/** A thin line across the top while the app is waiting on the api: a page's first data, or a change being saved. */
export function ApiProgress() {
  const first = useIsFetching({ predicate: (q) => q.state.data === undefined })
  const saving = useIsMutating()
  const busy = first + saving > 0
  const [shown, setShown] = useState(false)
  useEffect(() => {
    // quick answers shouldn't flash a bar
    const timer = setTimeout(() => setShown(busy), busy ? 160 : 250)
    return () => clearTimeout(timer)
  }, [busy])
  return (
    <AnimatePresence>
      {shown && (
        <motion.div role="progressbar" aria-label="Loading" className="fixed inset-x-0 top-0 z-[60]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <ScanBar className="w-full rounded-none shadow-glow" />
        </motion.div>
      )}
    </AnimatePresence>
  )
}
