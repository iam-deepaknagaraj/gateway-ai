import { Children, isValidElement, useEffect, useRef, useState } from "react"
import { animate, motion, useReducedMotion, type Variants } from "framer-motion"
import { EASE, item } from "@/lib/motion"

const container: Variants = { hidden: {}, show: { transition: { staggerChildren: 0.05, delayChildren: 0.04 } } }

/** Its StaggerItems arrive one after another. With `each`, every child is made into one. */
export function Stagger({ children, className, each }: { children: React.ReactNode; className?: string; each?: boolean }) {
  return (
    <motion.div className={className} variants={container} initial="hidden" animate="show">
      {each
        ? Children.toArray(children).map((child, i) => (
            <StaggerItem key={isValidElement(child) ? child.key : i} className="min-w-0 *:h-full *:w-full">
              {child}
            </StaggerItem>
          ))
        : children}
    </motion.div>
  )
}

export function StaggerItem({ children, className, lift }: { children: React.ReactNode; className?: string; lift?: boolean }) {
  return (
    <motion.div className={className} variants={item} whileHover={lift ? { y: -3, transition: { duration: 0.2, ease: EASE } } : undefined}>
      {children}
    </motion.div>
  )
}

export function FadeIn({ children, className, delay = 0 }: { children: React.ReactNode; className?: string; delay?: number }) {
  return (
    <motion.div className={className} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE, delay }}>
      {children}
    </motion.div>
  )
}

/** A number that counts from what it was to what it is. */
export function CountUp({ value, format = (n) => Math.round(n).toLocaleString() }: { value: number; format?: (n: number) => string }) {
  const still = useReducedMotion()
  const [shown, setShown] = useState(0)
  const from = useRef(0)
  useEffect(() => {
    if (still) return
    const run = animate(from.current, value, {
      duration: 0.7,
      ease: EASE,
      onUpdate: (v) => {
        from.current = v
        setShown(v)
      },
    })
    return () => run.stop()
  }, [value, still])
  return <>{format(still ? value : shown)}</>
}
