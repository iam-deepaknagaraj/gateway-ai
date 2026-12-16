import { motion } from "framer-motion"
import { useId } from "react"
import { EASE } from "@/lib/motion"
import { cn } from "@/lib/utils"

/** The Gateway mark: three paths come in, pass through the gate, and leave as one. */
const PATHS = [
  { d: "M168 540H305C365 540 385 603 455 603", width: 52 },
  { d: "M168 647H470", width: 52 },
  { d: "M168 754H305C365 754 385 694 455 694", width: 52 },
  { d: "M476 782V613A163 163 0 0 1 802 613V782", width: 68 },
  { d: "M803 651H1088", width: 52 },
]

/** `busy` keeps light running along the paths, for loading states. */
export function Logo({ className, busy }: { className?: string; busy?: boolean }) {
  const id = useId()
  return (
    <svg viewBox="135 410 990 415" className={cn("h-7 w-auto shrink-0", className)} fill="none" strokeLinecap="round" aria-hidden>
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="400" x2="900" y1="0" y2="0">
          <stop offset="0" stopColor="#8250fb" />
          <stop offset="1" stopColor="#f94ba8" />
        </linearGradient>
      </defs>
      {PATHS.map((p, i) => (
        <motion.path key={p.d} d={p.d} stroke={`url(#${id})`} strokeWidth={p.width} opacity={busy ? 0.3 : 1} initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.6, ease: EASE, delay: i * 0.08 }} />
      ))}
      {busy &&
        PATHS.map((p, i) => (
          <path key={`flow-${p.d}`} d={p.d} stroke={`url(#${id})`} strokeWidth={p.width} pathLength={100} strokeDasharray="34 100" className="animate-flow" style={{ animationDelay: `${i < 3 ? i * 0.09 : i === 3 ? 0.35 : 0.7}s`, strokeDashoffset: 112 }} />
        ))}
    </svg>
  )
}

/** The mark with the name beside it: the artwork for light and for dark backgrounds. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <>
      <img src="/brand/logo-light.webp" alt="Gateway" className={cn("h-7 w-auto shrink-0 dark:hidden", className)} />
      <img src="/brand/logo-dark.webp" alt="Gateway" className={cn("hidden h-7 w-auto shrink-0 dark:block", className)} />
    </>
  )
}
