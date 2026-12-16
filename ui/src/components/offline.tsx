import { motion } from "framer-motion"
import { WifiOff } from "lucide-react"
import { useEffect, useState } from "react"
import { Logo } from "@/components/logo"
import { ScanBar } from "@/components/loader"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { EASE } from "@/lib/motion"

/** The whole-page screen for "nothing can be reached". It keeps trying, so it goes away by itself. */
export function OfflineScreen({ title, hint, onRetry }: { title: string; hint: string; onRetry: () => void }) {
  useEffect(() => {
    const timer = setInterval(onRetry, 4000)
    window.addEventListener("online", onRetry)
    return () => {
      clearInterval(timer)
      window.removeEventListener("online", onRetry)
    }
  }, [onRetry])
  return (
    <div className="grid min-h-svh place-items-center p-4">
      <motion.div className="w-full max-w-md" initial={{ opacity: 0, y: 18, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.45, ease: EASE }}>
        <Card className="glass bg-card/80 shadow-2xl">
          <CardContent className="flex flex-col items-center gap-3 py-6 text-center">
            <Logo busy className="h-16" />
            <h1 className="text-2xl font-semibold">{title}</h1>
            <p className="max-w-sm text-sm text-muted-foreground">{hint}</p>
            <ScanBar />
            <Button size="lg" className="mt-2" onClick={onRetry}>
              Try again
            </Button>
          </CardContent>
        </Card>
      </motion.div>
    </div>
  )
}

/** The app itself runs on this computer, but the providers don't: say so when the internet is gone. */
export function InternetBanner() {
  const [online, setOnline] = useState(navigator.onLine)
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener("online", update)
    window.addEventListener("offline", update)
    return () => {
      window.removeEventListener("online", update)
      window.removeEventListener("offline", update)
    }
  }, [])
  if (online) return null
  return (
    <div role="status" className="flex items-center justify-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-center text-xs text-amber-700 dark:text-amber-300">
      <WifiOff aria-hidden className="size-3.5 shrink-0" />
      <span>No internet connection. Providers in the cloud can't be reached until it is back.</span>
    </div>
  )
}
