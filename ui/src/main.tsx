import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ThemeProvider } from "next-themes"
import { MotionConfig } from "framer-motion"
import { RouterProvider } from "@tanstack/react-router"
import { Toaster } from "@/components/ui/sonner"
import { AuthGate } from "@/components/auth-gate"
import { router } from "./router"
import "./index.css"
import { language } from "@/i18n"

document.documentElement.lang = language

// keeps Gateway's own offline screen ready for when the page itself can't be fetched
if ("serviceWorker" in navigator) window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").catch(() => {}))

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } })

// scriptProps: next-themes adds a <script> for server rendering; this app renders in the browser only, so it is marked as data
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider scriptProps={{ type: "application/json" }} attribute="class" defaultTheme="system" enableSystem storageKey="ai-routes-theme" disableTransitionOnChange>
    <MotionConfig reducedMotion="user">
    <QueryClientProvider client={queryClient}>
      <AuthGate>
        <RouterProvider router={router} />
      </AuthGate>
      <Toaster richColors position="bottom-right" />
    </QueryClientProvider>
    </MotionConfig>
    </ThemeProvider>
  </StrictMode>,
)
