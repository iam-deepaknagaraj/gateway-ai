import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowDown, ArrowUp, ChevronRight, Copy, Plus, Trash2, X } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { copy } from "@/components/common"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { api } from "@/lib/api"
import type { RankedModel } from "@/lib/api-types"
import { niceName } from "@/lib/model-name"
import { cn } from "@/lib/utils"

type Entry = { providerId: number; providerName: string; model: string; enabled: boolean }
type Profile = { id: number; name: string; description: string; active: boolean; alias: string; models: Entry[] }

const asBody = (m: Entry[]) => m.map(({ providerId, model, enabled }) => ({ providerId, model, enabled }))

function ProfileRow({ p, ranked }: { p: Profile; ranked: RankedModel[] }) {
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(p.name)
  const done = () => qc.invalidateQueries({ queryKey: ["profiles"] })
  const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : "Could not save")
  const update = useMutation({ mutationFn: (b: object) => api(`/api/profiles/${p.id}`, { method: "PUT", json: b }), onSuccess: done, onError: fail })
  const remove = useMutation({ mutationFn: () => api(`/api/profiles/${p.id}`, { method: "DELETE" }), onSuccess: done, onError: fail })
  const move = (i: number, by: number) => {
    const next = [...p.models]
    const [item] = next.splice(i, 1)
    next.splice(i + by, 0, item!)
    update.mutate({ models: asBody(next) })
  }
  const have = new Set(p.models.map((m) => `${m.providerId}:${m.model}`))
  const options = ranked.filter((m) => !have.has(`${m.providerId}:${m.model}`))
  return (
    <li>
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <Button type="button" variant="ghost" size="icon-sm" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={open ? "Hide models" : "Show models"}>
          <ChevronRight className={cn("size-4 transition-transform", open && "rotate-90")} />
        </Button>
        <span className="font-semibold">{p.name}</span>
        <Badge variant="outline" className="cursor-pointer font-mono" onClick={() => void copy(p.alias, `Copied ${p.alias}`)}>
          {p.alias} <Copy className="size-3" />
        </Badge>
        {p.active && <Badge>Used by “auto”</Badge>}
        <span className="text-xs text-muted-foreground">{p.models.length} models</span>
        <div className="ml-auto flex items-center gap-1">
          <Button variant="outline" size="sm" disabled={update.isPending} onClick={() => update.mutate({ active: !p.active })}>
            {p.active ? "Stop using for auto" : "Use for auto"}
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label={`Delete ${p.name}`} disabled={remove.isPending} onClick={() => remove.mutate()}>
            <Trash2 className="size-4" />
          </Button>
        </div>
      </div>
      {open && (
        <div className="grid gap-3 border-t bg-muted/20 px-4 py-3">
          <div className="flex items-center gap-2">
            <Input value={name} onChange={(e) => setName(e.target.value)} aria-label="Chain name" className="max-w-56" />
            <Button variant="outline" size="sm" disabled={!name.trim() || name === p.name || update.isPending} onClick={() => update.mutate({ name: name.trim() })}>
              Rename
            </Button>
          </div>
          <ol className="grid gap-1 text-sm">
            {p.models.length === 0 && <li className="text-muted-foreground">Empty. Add models below, in the order they should be tried.</li>}
            {p.models.map((m, i) => (
              <li key={`${m.providerId}:${m.model}`} className="flex items-center gap-2">
                <span className="w-5 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate" title={`${m.providerName}/${m.model}`}>
                  {niceName(m.model)} <span className="text-xs text-muted-foreground">{m.providerName}</span>
                </span>
                <Button variant="ghost" size="icon-sm" aria-label="Move up" disabled={i === 0 || update.isPending} onClick={() => move(i, -1)}>
                  <ArrowUp className="size-4" />
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label="Move down" disabled={i === p.models.length - 1 || update.isPending} onClick={() => move(i, 1)}>
                  <ArrowDown className="size-4" />
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label="Remove from chain" disabled={update.isPending} onClick={() => update.mutate({ models: asBody(p.models.filter((_, j) => j !== i)) })}>
                  <X className="size-4" />
                </Button>
              </li>
            ))}
          </ol>
          <Select
            items={options.map((m) => ({ value: m.name, label: `${niceName(m.model)} · ${m.providerName}` }))}
            value={null}
            onValueChange={(v) => {
              const m = options.find((o) => o.name === v)
              if (m) update.mutate({ models: [...asBody(p.models), { providerId: m.providerId, model: m.model, enabled: true }] })
            }}
          >
            <SelectTrigger className="w-full max-w-sm" aria-label="Add a model">
              <SelectValue placeholder="Add a model…" />
            </SelectTrigger>
            <SelectContent>
              {options.slice(0, 300).map((m) => (
                <SelectItem key={m.name} value={m.name}>
                  {niceName(m.model)} · {m.providerName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </li>
  )
}

/** Named chains: send `auto:<name>` and those models are tried in that order. One of them can be the chain plain “auto” follows. */
export function ChainsCard({ ranked }: { ranked: RankedModel[] }) {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ["profiles"], queryFn: () => api<{ profiles: Profile[] }>("/api/profiles") })
  const [name, setName] = useState("")
  const create = useMutation({
    mutationFn: () => api("/api/profiles", { method: "POST", json: { name: name.trim() } }),
    onSuccess: () => {
      setName("")
      void qc.invalidateQueries({ queryKey: ["profiles"] })
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not create"),
  })
  const profiles = list.data?.profiles ?? []
  return (
    <section className="mb-4 border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
        <div>
          <h2 className="font-semibold">Chains</h2>
          <p className="text-sm text-muted-foreground">Your own ordered lists of models. Use one by sending <code>auto:name</code> as the model.</p>
        </div>
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim()) create.mutate()
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="New chain name" aria-label="New chain name" className="w-44" />
          <Button type="submit" size="sm" disabled={!name.trim() || create.isPending}>
            <Plus /> Create
          </Button>
        </form>
      </div>
      {profiles.length > 0 && <ul className="divide-y border-t">{profiles.map((p) => <ProfileRow key={p.id} p={p} ranked={ranked} />)}</ul>}
    </section>
  )
}
