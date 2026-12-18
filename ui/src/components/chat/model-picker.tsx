import { useMemo, useState } from "react"
import { Check, ChevronDown, Route, Search, Sparkles } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { KIND_ICON, KindBadges } from "@/components/kind-badges"
import { KIND_LABEL, KIND_ORDER, modelKinds, type Kind } from "@/lib/model-kinds"
import { cn } from "@/lib/utils"

/** Searchable model chooser: auto first, then every provider/model, grouped by provider. */
export function ModelPicker({ models, value, onChange, className }: { models: string[]; value: string | null; onChange: (m: string) => void; className?: string }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState("")
  const [kind, setKind] = useState<Kind | "all">("all")
  // Auto (and older named lists) are chat models; for provider/model the kind comes from the model name.
  const kindsOf = (m: string): Kind[] => (m.includes("/") ? modelKinds(m.slice(m.indexOf("/") + 1)) : ["text"])
  const counts = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const c = new Map<Kind, number>()
    let all = 0
    for (const m of models) {
      if (needle && !m.toLowerCase().includes(needle)) continue
      all++
      for (const k of kindsOf(m)) c.set(k, (c.get(k) ?? 0) + 1)
    }
    return { all, c }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, q])
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const g = new Map<string, string[]>()
    for (const m of models) {
      if (needle && !m.toLowerCase().includes(needle)) continue
      if (kind !== "all" && !kindsOf(m).includes(kind)) continue
      const slash = m.indexOf("/")
      const key = slash < 0 ? "Auto" : m.slice(0, slash)
      g.set(key, [...(g.get(key) ?? []), m])
    }
    return [...g.entries()].sort(([a], [b]) => (a === "Auto" ? -1 : b === "Auto" ? 1 : a.localeCompare(b)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, q, kind])
  const short = value ? (value.includes("/") ? value.slice(value.indexOf("/") + 1) : value) : null

  return (
    <>
      <Button variant="ghost" className={cn("h-9 max-w-[18rem] gap-1.5 px-3 text-base font-medium", className)} onClick={() => setOpen(true)} aria-label="Choose model">
        <span className="truncate">{short ?? "Choose a model"}</span>
        <ChevronDown className="size-4 shrink-0 opacity-60" />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[80vh] gap-3 sm:max-w-lg">
          <DialogHeader icon={<Sparkles />}>
            <DialogTitle>Choose a model</DialogTitle>
            <DialogDescription>{models.length} available. Auto uses your ranked list and moves to the next model when one fails.</DialogDescription>
          </DialogHeader>
          <div className="relative">
            <Search className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input aria-label="Search models" placeholder="Search models" value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" autoFocus />
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant={kind === "all" ? "default" : "outline"} className="rounded-full" aria-pressed={kind === "all"} onClick={() => setKind("all")}>
              All <span className="tabular-nums opacity-70">{counts.all}</span>
            </Button>
            {KIND_ORDER.filter((k) => (counts.c.get(k) ?? 0) > 0 || kind === k).map((k) => {
              const Icon = KIND_ICON[k]
              return (
                <Button key={k} size="sm" variant={kind === k ? "default" : "outline"} className="rounded-full" aria-pressed={kind === k} onClick={() => setKind(k)}>
                  <Icon /> {KIND_LABEL[k]} <span className="tabular-nums opacity-70">{counts.c.get(k) ?? 0}</span>
                </Button>
              )
            })}
          </div>
          {["image", "video", "audio", "embedding"].includes(kind) && <p className="text-xs text-muted-foreground">The Playground sends chat messages, so these models will likely return an error here.</p>}
          <div className="-mx-1 max-h-[55vh] overflow-y-auto px-1">
            {groups.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No models match</p>}
            {groups.map(([group, list]) => (
              <div key={group} className="mb-2">
                <div className="sticky top-0 z-10 flex items-center gap-1.5 bg-popover py-1 text-xs font-medium text-muted-foreground">
                  {group === "Auto" && <Route className="size-3" />} {group} <span className="tabular-nums">({list.length})</span>
                </div>
                {list.map((m) => (
                  <Button
                    key={m}
                    variant="ghost"
                    className={cn("h-auto w-full justify-between gap-2 py-1.5 text-left font-normal", m === value && "bg-muted")}
                    onClick={() => {
                      onChange(m)
                      setOpen(false)
                      setQ("")
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-xs">{group === "Auto" ? m : m.slice(group.length + 1)}</span>
                    {group !== "Routes" && <KindBadges id={m.slice(group.length + 1)} className="hidden shrink-0 sm:flex" />}
                    {m === value && <Check className="size-4" />}
                  </Button>
                ))}
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
