import type { Variants } from "framer-motion"

/** The one easing used everywhere: quick to start, gentle to land. */
export const EASE = [0.22, 1, 0.36, 1] as const

/** One entry of a staggered group (or a row or tile that rises into place). */
export const item: Variants = { hidden: { opacity: 0, y: 12 }, show: { opacity: 1, y: 0, transition: { duration: 0.4, ease: EASE } } }
