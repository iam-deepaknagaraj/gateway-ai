import { useQuery } from "@tanstack/react-query"
import { API } from "@/lib/api"
import { cn } from "@/lib/utils"

/** Is the api answering, and how quickly. */
function useHealth() {
  return useQuery({
    queryKey: ["health"],
    queryFn: async () => {
      const from = performance.now()
      const r = await fetch(`${API}/health`)
      if (!r.ok) throw new Error("down")
      return Math.max(1, Math.round(performance.now() - from))
    },
    refetchInterval: 15_000,
    retry: false,
  })
}

/** A small dot in the top bar: green when the gateway answers, red when it does not. */
export function ApiStatus({ className }: { className?: string }) {
  const h = useHealth()
  const state = h.isError ? "down" : h.data === undefined ? "wait" : "up"
  const text = state === "down" ? "offline" : state === "up" ? "online" : "connecting"
  return (
    <span className={cn("grid size-8 place-items-center", className)} title={`API ${text}${state === "up" ? `, ${h.data} ms` : ""}`}>
      <span className={cn("relative flex size-2 rounded-full", state === "down" ? "bg-destructive" : state === "up" ? "bg-emerald-500" : "bg-amber-500")}>
        {state === "up" && <span className="animate-beat absolute inset-0 rounded-full bg-emerald-500" />}
      </span>
      <span className="sr-only">API {text}</span>
    </span>
  )
}
