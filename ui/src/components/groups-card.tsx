import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronRight, Copy, Plus, Trash2, X } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { copy } from "@/components/common"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { api } from "@/lib/api"
import type { RankedModel } from "@/lib/api-types"
import { niceName } from "@/lib/model-name"
import { cn } from "@/lib/utils"

type Member = { providerId: number; providerName: string; model: string }
type Group = { id: number; slug: string; displayName: string; enabled: boolean; members: Member[] }

const asBody = (m: Member[]) => m.map(({ providerId, model }) => ({ providerId, model }))
const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : "Could not save")

function GroupRow({ g, ranked }: { g: Group; ranked: RankedModel[] }) {
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const done = () => qc.invalidateQueries({ queryKey: ["groups"] })
  const update = useMutation({ mutationFn: (b: object) => api(`/api/groups/${g.id}`, { method: "PUT", json: b }), onSuccess: done, onError: fail })
  const remove = useMutation({ mutationFn: () => api(`/api/groups/${g.id}`, { method: "DELETE" }), onSuccess: done, onError: fail })
  const have = new Set(g.members.map((m) => `${m.providerId}:${m.model.toLowerCase()}`))
  const options = ranked.filter((m) => !have.has(`${m.providerId}:${m.model.toLowerCase()}`))
  return (
    <li>
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <Button type="button" variant="ghost" size="icon-sm" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={open ? "Hide members" : "Show members"}>
          <ChevronRight className={cn("size-4 transition-transform", open && "rotate-90")} />
        </Button>
        <Badge variant="outline" className="cursor-pointer font-mono" onClick={() => void copy(g.slug, `Copied ${g.slug}`)}>
          {g.slug} <Copy className="size-3" />
        </Badge>
        <span className="text-xs text-muted-foreground">{g.members.length === 1 ? "1 provider" : `${g.members.length} providers`}</span>
        <div className="ml-auto flex items-center gap-2">
          <Switch checked={g.enabled} onCheckedChange={(v) => update.mutate({ enabled: v })} aria-label={`${g.slug} on or off`} />
          <Button variant="ghost" size="icon-sm" aria-label={`Delete ${g.slug}`} disabled={remove.isPending} onClick={() => remove.mutate()}>
            <Trash2 className="size-4" />
          </Button>
        </div>
      </div>
      {open && (
        <div className="grid gap-3 border-t bg-muted/20 px-4 py-3">
          <ul className="grid gap-1 text-sm">
            {g.members.length === 0 && <li className="text-muted-foreground">Empty. Add the same model from each provider that serves it.</li>}
            {g.members.map((m, i) => (
              <li key={`${m.providerId}:${m.model}`} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate" title={`${m.providerName}/${m.model}`}>
                  {niceName(m.model)} <span className="text-xs text-muted-foreground">{m.providerName}</span>
                </span>
                <Button variant="ghost" size="icon-sm" aria-label="Remove from group" disabled={update.isPending} onClick={() => update.mutate({ members: asBody(g.members.filter((_, j) => j !== i)) })}>
                  <X className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
          <Select
            items={options.map((m) => ({ value: m.name, label: `${niceName(m.model)} · ${m.providerName}` }))}
            value={null}
            onValueChange={(v) => {
              const m = options.find((o) => o.name === v)
              if (m) update.mutate({ members: [...asBody(g.members), { providerId: m.providerId, model: m.model }] })
            }}
          >
            <SelectTrigger className="w-full max-w-sm" aria-label="Add a model to the group">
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

/** Unified groups: one model name that several providers serve. A request for it is answered by a member of the group, never by another model. Adaptive engine only. */
export function GroupsCard({ ranked }: { ranked: RankedModel[] }) {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ["groups"], queryFn: () => api<{ groups: Group[] }>("/api/groups") })
  const [slug, setSlug] = useState("")
  const create = useMutation({
    mutationFn: () => api("/api/groups", { method: "POST", json: { slug: slug.trim() } }),
    onSuccess: () => {
      setSlug("")
      void qc.invalidateQueries({ queryKey: ["groups"] })
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not create"),
  })
  const groups = list.data?.groups ?? []
  return (
    <section className="mb-4 border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
        <div>
          <h2 className="font-semibold">Groups</h2>
          <p className="text-sm text-muted-foreground">One model name served by several providers, for example the same open model on two hosts. A request for it only fails over inside the group. Needs the Adaptive engine.</p>
        </div>
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (slug.trim()) create.mutate()
          }}
        >
          <Input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="Model name, e.g. glm-4.7" aria-label="New group model name" className="w-52" />
          <Button type="submit" size="sm" disabled={!slug.trim() || create.isPending}>
            <Plus /> Create
          </Button>
        </form>
      </div>
      {groups.length > 0 && <ul className="divide-y border-t">{groups.map((g) => <GroupRow key={g.id} g={g} ranked={ranked} />)}</ul>}
    </section>
  )
}
