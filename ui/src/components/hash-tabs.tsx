import type { ReactNode } from "react"
import { useLocation, useNavigate } from "@tanstack/react-router"
import { motion } from "framer-motion"
import { EASE } from "@/lib/motion"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"

type Tab = { id: string; label: ReactNode; content: ReactNode }

/**
 * Tabs within one page, kept in the address (#id) so each can be linked to. The first is the default.
 * All stay mounted, so nothing is lost when you switch: a running chat, or a key shown only once.
 */
export function HashTabs({ tabs }: { tabs: Tab[] }) {
  const navigate = useNavigate()
  const hash = useLocation({ select: (l) => l.hash })
  const current = tabs.find((t) => t.id === hash) ?? tabs[0]

  return (
    <>
      <Tabs value={current.id} onValueChange={(v) => void navigate({ to: ".", hash: v === tabs[0].id ? "" : String(v), replace: true })} className="mb-3">
        <TabsList>
          {tabs.map((t) => (
            <TabsTrigger key={t.id} value={t.id}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {tabs.map((t) => (
        <div key={t.id} hidden={t.id !== current.id}>
          <motion.div initial={false} animate={t.id === current.id ? { opacity: 1, y: 0 } : { opacity: 0, y: 10 }} transition={t.id === current.id ? { duration: 0.32, ease: EASE } : { duration: 0 }}>
            {t.content}
          </motion.div>
        </div>
      ))}
    </>
  )
}
