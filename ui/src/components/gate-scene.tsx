import { motion, useReducedMotion } from "framer-motion"
import { useId } from "react"
import { EASE } from "@/lib/motion"
import { cn } from "@/lib/utils"

/**
 * The logo, alive and as wide as the page: requests come in along the three paths, pass through the gate and
 * leave as one. The middle is drawn; the parts that reach the screen's edges are plain bars lined up with it.
 */

// the drawing's own coordinates (the same as the logo), chosen so the gate sits exactly in the middle
const VIEW = { x: 305, y: 410, w: 668, h: 415 }
const up = (y: number) => `${((y - VIEW.y) / VIEW.h) * 100}%`
const BAR = 52

const CURVES = ["M305 540C365 540 385 603 470 603", "M305 647H470", "M305 754C365 754 385 694 470 694"]
const ROWS = [540, 647, 754]
const GATE = "M476 782V613A163 163 0 0 1 802 613V782"
const EXIT = "M803 651H973"

// one request: along the bar, down the curve, through the gate, away. Three are under way at any time.
const EVERY = 3.6
const BAR_TIME = 0.9
const CURVE_TIME = 0.4
const GATE_TIME = 0.55
const START = 1.1

const loop = (duration: number, delay: number, every = EVERY) => ({ duration, delay, repeat: Infinity, repeatDelay: every - duration, ease: "linear" as const })

/** A spark running along a bar. */
function Spark({ delay, every, tone }: { delay: number; every?: number; tone: "in" | "out" }) {
  return (
    <motion.span
      className={cn("absolute inset-y-[18%] w-16 rounded-full bg-linear-to-r from-transparent", tone === "in" ? "to-[#d8ccff]" : "to-[#ffd1e8]")}
      initial={{ left: "-25%", opacity: 0 }}
      animate={{ left: "100%", opacity: [0, 1, 1, 0] }}
      transition={{ left: loop(BAR_TIME, delay, every), opacity: { ...loop(BAR_TIME, delay, every), times: [0, 0.2, 0.8, 1] } }}
    />
  )
}

/** A spark running along a drawn path. */
function Pulse({ d, delay, time, every, width }: { d: string; delay: number; time: number; every?: number; width: number }) {
  return (
    <motion.path
      d={d}
      stroke="#fff"
      strokeWidth={width}
      pathLength={100}
      strokeDasharray="26 200"
      initial={{ strokeDashoffset: 26, opacity: 0 }}
      animate={{ strokeDashoffset: -100, opacity: [0, 0.85, 0.85, 0] }}
      transition={{ strokeDashoffset: loop(time, delay, every), opacity: { ...loop(time, delay, every), times: [0, 0.15, 0.85, 1] } }}
    />
  )
}

export function GateScene({ className }: { className?: string }) {
  const id = useId()
  const still = useReducedMotion()
  const grow = { initial: { scaleX: 0, opacity: 0 }, animate: { scaleX: 1, opacity: 1 } }
  return (
    <div aria-hidden className={cn("flex w-full", className)}>
      {/* the three paths coming in from the left edge */}
      <div className="relative min-w-0 flex-1">
        {ROWS.map((y, i) => (
          <motion.span key={y} {...grow} transition={{ duration: 0.8, ease: EASE, delay: i * 0.1 }} className="absolute inset-x-0 -mr-px origin-left overflow-hidden" style={{ top: up(y - BAR / 2), height: `${(BAR / VIEW.h) * 100}%` }}>
            <span className="absolute inset-0 bg-linear-to-r from-transparent to-[#8250fb]" />
            {!still && <Spark tone="in" delay={START + i * (EVERY / 3)} />}
          </motion.span>
        ))}
      </div>

      <motion.svg viewBox={`${VIEW.x} ${VIEW.y} ${VIEW.w} ${VIEW.h}`} className="h-full w-auto shrink-0" fill="none">
        <defs>
          <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="400" x2="900" y1="0" y2="0">
            <stop offset="0" stopColor="#8250fb" />
            <stop offset="1" stopColor="#f94ba8" />
          </linearGradient>
        </defs>
        {/* a ring leaves the gate each time a request goes through */}
        {!still && (
          <motion.path d={GATE} stroke={`url(#${id})`} strokeWidth="14" strokeLinecap="round" style={{ transformBox: "fill-box", transformOrigin: "50% 100%" }} initial={{ scale: 1, opacity: 0 }} animate={{ scale: 1.32, opacity: [0.55, 0] }} transition={loop(1, START + BAR_TIME + CURVE_TIME, EVERY / 3)} />
        )}
        {CURVES.map((d, i) => (
          <motion.path key={d} d={d} stroke={`url(#${id})`} strokeWidth={BAR} initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.45, ease: EASE, delay: 0.55 + i * 0.1 }} />
        ))}
        <motion.path d={GATE} stroke={`url(#${id})`} strokeWidth="68" strokeLinecap="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.8, ease: EASE, delay: 0.75 }} />
        <motion.path d={EXIT} stroke={`url(#${id})`} strokeWidth={BAR} initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.35, ease: EASE, delay: 1.35 }} />
        {!still && (
          <g strokeLinecap="round">
            {CURVES.map((d, i) => (
              <Pulse key={d} d={d} width={24} time={CURVE_TIME} delay={START + BAR_TIME + i * (EVERY / 3)} />
            ))}
            <Pulse d={GATE} width={28} time={GATE_TIME} every={EVERY / 3} delay={START + BAR_TIME + CURVE_TIME} />
            <Pulse d={EXIT} width={24} time={0.3} every={EVERY / 3} delay={START + BAR_TIME + CURVE_TIME + GATE_TIME} />
          </g>
        )}
      </motion.svg>

      {/* and the one path going out to the right edge */}
      <div className="relative min-w-0 flex-1">
        <motion.span {...grow} transition={{ duration: 0.8, ease: EASE, delay: 1.5 }} className="absolute inset-x-0 -ml-px origin-left overflow-hidden" style={{ top: up(651 - BAR / 2), height: `${(BAR / VIEW.h) * 100}%` }}>
          <span className="absolute inset-0 bg-linear-to-r from-[#f94ba8] to-transparent" />
          {!still && <Spark tone="out" every={EVERY / 3} delay={START + BAR_TIME + CURVE_TIME + GATE_TIME + 0.3} />}
        </motion.span>
      </div>
    </div>
  )
}
