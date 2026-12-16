import { Spinner } from "@/components/loader"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Bot } from "lucide-react"
import { useEffect, useRef } from "react"
import { toast } from "sonner"
import { api } from "@/lib/api"
import { Button } from "@/components/ui/button"

type State = { running: boolean; total: number; done: number; ok: number; failed: number }

/** Tests the models your routes use for coding-agent work: tool calls, tool history and a large conversation. */
export function AgentTestButton() {
  const qc = useQueryClient()
  const state = useQuery({ queryKey: ["agent-check"], queryFn: () => api<State>("/api/agent-check"), refetchInterval: (q) => (q.state.data?.running ? 2000 : false) })
  const start = useMutation({
    mutationFn: () => api<State>("/api/agent-check", { method: "POST" }),
    onSuccess: (s) => qc.setQueryData(["agent-check"], s),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not start the test"),
  })
  const s = state.data
  const ran = useRef(false)
  useEffect(() => {
    if (s?.running) ran.current = true
    else if (ran.current && s) {
      ran.current = false
      void qc.invalidateQueries({ queryKey: ["routes"] })
      toast.success(`Agent test done: ${s.ok} ready, ${s.failed} not suitable, ${s.total - s.ok - s.failed} could not be tested just now`)
    }
  }, [s, qc])
  return (
    <Button variant="outline" disabled={!s || s.running || start.isPending} onClick={() => start.mutate()} title="One request of about 12,000 tokens for each model in your routes">
      {s?.running ? <Spinner className="animate-spin" /> : <Bot />} {s?.running ? `Testing ${s.done}/${s.total}` : "Test for agents"}
    </Button>
  )
}
