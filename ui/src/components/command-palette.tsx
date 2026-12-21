import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { useEffect, useMemo, useState } from "react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { api } from "@/lib/api"
import type { Account, Ranking } from "@/lib/api-types"
import { niceName } from "@/lib/model-name"
import { cn } from "@/lib/utils"

type Item = { id: string; label: string; hint: string; go: () => void }

/** Ctrl+K (or Cmd+K): jump to a page, a model or a key by typing a few letters. Nothing here changes anything. */
export function CommandPalette() {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState("")
  const [at, setAt] = useState(0)
  const navigate = useNavigate()
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        setOpen((v) => !v)
      }
    }
    window.addEventListener("keydown", on)
    return () => window.removeEventListener("keydown", on)
  }, [])
  const ranking = useQuery({ queryKey: ["ranking"], queryFn: () => api<Ranking>("/api/ranking"), enabled: open, staleTime: 30_000 })
  const accounts = useQuery({ queryKey: ["accounts"], queryFn: () => api<Account[]>("/api/accounts"), enabled: open, staleTime: 30_000 })
  const items = useMemo<Item[]>(() => {
    const close = (fn: () => void) => () => {
      setOpen(false)
      fn()
    }
    const pages: [string, string, string][] = [
      ["Models", "/models/chat", "Ranked models and routing"],
      ["Playground", "/playground", "Try a model"],
      ["Keys", "/keys", "Provider and gateway keys"],
      ["Agents", "/agents", "Connect coding tools"],
      ["Analytics", "/analytics", "Usage, logs and sessions"],
      ["Settings", "/settings", "Account, routing, catalog, backups"],
    ]
    return [
      ...pages.map<Item>(([label, to, hint]) => ({ id: `p:${to}`, label, hint, go: close(() => void navigate({ to })) })),
      ...(ranking.data?.models ?? []).slice(0, 400).map<Item>((m) => ({ id: `m:${m.name}`, label: niceName(m.model), hint: `${m.providerName} model`, go: close(() => void navigate({ to: "/models/$kind", params: { kind: "chat" } })) })),
      ...(accounts.data ?? []).map<Item>((a) => ({ id: `k:${a.id}`, label: `${a.providerName} · ${a.label}`, hint: "Provider key", go: close(() => void navigate({ to: "/keys" })) })),
    ]
  }, [ranking.data, accounts.data, navigate])
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    return items.filter((i) => words.every((w) => `${i.label} ${i.hint}`.toLowerCase().includes(w))).slice(0, 30)
  }, [items, q])
  useEffect(() => setAt(0), [q, open])
  return (
    <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) setQ("") }}>
      <DialogContent className="gap-3 p-3 sm:max-w-lg">
        <DialogTitle className="sr-only">Jump to</DialogTitle>
        <DialogDescription className="sr-only">Type to find a page, a model or a key. Enter opens it.</DialogDescription>
        <Input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Jump to a page, model or key…"
          aria-label="Jump to"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setAt((v) => Math.min(v + 1, shown.length - 1)) }
            else if (e.key === "ArrowUp") { e.preventDefault(); setAt((v) => Math.max(v - 1, 0)) }
            else if (e.key === "Enter") shown[at]?.go()
          }}
        />
        <ul className="max-h-80 overflow-y-auto" role="listbox" aria-label="Results">
          {shown.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted-foreground">Nothing matches.</li>}
          {shown.map((i, n) => (
            <li key={i.id} role="option" aria-selected={n === at} onMouseEnter={() => setAt(n)} onClick={i.go} className={cn("flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm", n === at && "bg-muted")}>
              <span className="min-w-0 truncate">{i.label}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{i.hint}</span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">Ctrl+K opens and closes this. Arrow keys move, Enter opens.</p>
      </DialogContent>
    </Dialog>
  )
}
