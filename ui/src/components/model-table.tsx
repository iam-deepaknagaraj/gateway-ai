import { Link } from "@tanstack/react-router"
import { ArrowDown, ArrowUp, Eye, GripVertical, TriangleAlert, Wrench } from "lucide-react"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { Pager, usePaged } from "@/components/pager"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { api } from "@/lib/api"
import type { Pressure, RankedModel } from "@/lib/api-types"
import { ctxLabel, niceName } from "@/lib/model-name"
import { cn } from "@/lib/utils"

const COLUMNS = "grid-cols-[2rem_minmax(0,1fr)_3rem] md:grid-cols-[2rem_minmax(0,1fr)_6rem_6rem_6rem_7rem_4rem_5rem_3.5rem_3rem]"

export type SortKey = "rank" | "name" | "reliability" | "speed" | "intelligence" | "context" | "score"
const VALUE: Record<SortKey, (m: RankedModel) => number | string> = {
  rank: (m) => (m.enabled ? m.rank : Number.MAX_SAFE_INTEGER),
  name: (m) => niceName(m.model).toLowerCase(),
  reliability: (m) => m.reliability,
  speed: (m) => m.speed,
  intelligence: (m) => m.intelligence,
  context: (m) => m.contextWindow ?? 0,
  score: (m) => m.score,
}

/** The list sorted by one column. Rank is the order requests follow; every other column is for looking, and never changes it. */
export function sortModels(list: RankedModel[], key: SortKey, desc: boolean): RankedModel[] {
  const get = VALUE[key]
  const sign = desc ? -1 : 1
  return [...list].sort((a, b) => {
    const x = get(a)
    const y = get(b)
    const c = typeof x === "string" || typeof y === "string" ? String(x).localeCompare(String(y)) : x - y
    return c * sign || a.rank - b.rank
  })
}

function Meter({ value, label, tone }: { value: number; label: string; tone: string }) {
  return (
    <div className="flex items-center gap-2 max-md:hidden" title={`${label}: ${value} out of 100`}>
      <div className="h-1.5 w-12 overflow-hidden rounded-full bg-muted">
        <div className={cn("h-full rounded-full", tone)} style={{ width: `${value}%` }} />
      </div>
      <span className="w-6 text-xs text-muted-foreground tabular-nums">{value}</span>
    </div>
  )
}

const WINDOWS = [
  ["rpm", "RPM", "requests a minute"],
  ["rpd", "RPD", "requests a day"],
  ["tpm", "TPM", "tokens a minute"],
  ["tpd", "TPD", "tokens a day"],
] as const

/** Small bars for every window the provider publishes a limit for. A window with no published limit is left out, never guessed. */
function Limits({ p }: { p?: Pressure }) {
  const rows = p ? WINDOWS.filter(([k]) => p.limits[k] != null) : []
  if (!rows.length) return <span className="text-xs text-muted-foreground max-md:hidden">{p ? "No published limit" : "–"}</span>
  return (
    <div className="grid gap-0.5 max-md:hidden">
      {rows.map(([k, label, long]) => {
        const v = Math.round((p![k] ?? 0) * 100)
        return (
          <div key={k} className="flex items-center gap-1.5" title={`${long}: ${v}% of ${p!.limits[k]!.toLocaleString()} used`}>
            <span className="w-7 text-[10px] text-muted-foreground">{label}</span>
            <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
              <div className={cn("h-full rounded-full", v >= 90 ? "bg-red-500" : v >= 70 ? "bg-amber-500" : "bg-emerald-500")} style={{ width: `${v}%` }} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

type DragProps = { onDragStart: () => void; onDropOn: () => void; onStep: (by: -1 | 1) => void; over: boolean }

function Row({ m, p, onToggle, drag }: { m: RankedModel; p?: Pressure; onToggle: (m: RankedModel, on: boolean) => void; drag?: DragProps }) {
  const room = p?.used == null ? null : Math.round((1 - p.used) * 100)
  return (
    <li
      className={cn("grid items-center gap-3 px-4 py-3", COLUMNS, !m.enabled && "opacity-55", drag?.over && "bg-primary/10")}
      data-name={m.name}
      draggable={!!drag}
      onDragStart={drag?.onDragStart}
      onDragOver={drag ? (e) => e.preventDefault() : undefined}
      onDrop={drag ? (e) => (e.preventDefault(), drag.onDropOn()) : undefined}
    >
      <span className="flex items-center justify-end gap-0.5 text-xs text-muted-foreground tabular-nums">
        {drag && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-6 cursor-grab"
            aria-label={`Move ${m.name}: drag, or press the up and down arrow keys`}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp" || e.key === "ArrowDown") (e.preventDefault(), drag.onStep(e.key === "ArrowUp" ? -1 : 1))
            }}
          >
            <GripVertical className="size-4" />
          </Button>
        )}
        {m.enabled ? m.rank : "–"}
      </span>
      <div className="flex min-w-0 items-center gap-3">
        <ProviderLogo name={m.providerName} className="size-8 shrink-0" />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Link to="/models/detail" search={{ providerId: String(m.providerId), model: m.model }} className="truncate text-sm font-semibold hover:underline" title={`${m.name}: details`}>
              {niceName(m.model)}
            </Link>
            <span className="text-xs text-muted-foreground">{m.providerName}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {m.free && <Badge variant="secondary">Free</Badge>}
            {m.rpm != null && <Badge variant="outline">{m.rpm} RPM</Badge>}
            {m.contextWindow ? <Badge variant="outline">{ctxLabel(m.contextWindow)}</Badge> : null}
            {m.tools && (
              <Badge variant="secondary" className="gap-1 text-violet-600 dark:text-violet-300">
                <Wrench className="size-3" /> Tools
              </Badge>
            )}
            {m.vision && (
              <Badge variant="secondary" className="gap-1 text-cyan-600 dark:text-cyan-300">
                <Eye className="size-3" /> Vision
              </Badge>
            )}
            {m.status === "untested" && <Badge variant="outline">Not tested yet</Badge>}
            {m.notes?.length ? (
              <Badge variant="outline" className="gap-1 text-amber-600 dark:text-amber-400" title={m.notes.join("\n")}>
                <TriangleAlert className="size-3" /> {m.notes.length === 1 ? "Note" : `${m.notes.length} notes`}
              </Badge>
            ) : null}
          </div>
        </div>
      </div>
      <Meter value={m.reliability} label="Reliability" tone="bg-emerald-500" />
      <Meter value={m.speed} label="Speed" tone="bg-blue-500" />
      <Meter value={m.intelligence} label="Intelligence" tone="bg-violet-500" />
      <Limits p={p} />
      <span className={cn("text-right text-xs tabular-nums max-md:hidden", room == null ? "text-muted-foreground" : room < 10 ? "text-red-600 dark:text-red-400" : room < 30 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400")} title="Room left in the tightest published limit, on the freest key">
        {room == null ? "–" : `${room}%`}
      </span>
      <span className="text-right text-xs text-muted-foreground tabular-nums max-md:hidden">{m.contextWindow ? ctxLabel(m.contextWindow) : "–"}</span>
      <span className="text-right font-mono text-sm font-semibold tabular-nums max-md:hidden" title="Overall score for the chosen order">
        {(m.score / 100).toFixed(3)}
      </span>
      <Switch checked={m.enabled} onCheckedChange={(v) => onToggle(m, v)} aria-label={`Use ${m.name}`} />
    </li>
  )
}

function Head({ id, label, sort, desc, onSort, dot, className }: { id: SortKey; label: string; sort: SortKey; desc: boolean; onSort: (k: SortKey) => void; dot?: string; className?: string }) {
  const here = sort === id
  return (
    <Button type="button" variant="ghost" size="sm" onClick={() => onSort(id)} aria-label={`Sort by ${label}`} className={cn("h-7 justify-start gap-1.5 px-1 text-xs font-medium text-muted-foreground", here && "text-foreground", className)}>
      {dot && <span className={cn("size-2 rounded-full", dot)} />}
      {label}
      {here && (desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
    </Button>
  )
}

/** The ranked models. Click a column to sort by it; "#" puts the list back in the order requests follow. */
export function ModelTable({ models, loaded, onToggle, onMove }: { models: RankedModel[]; loaded: boolean; onToggle: (m: RankedModel, on: boolean) => void; onMove?: (from: RankedModel, to: RankedModel) => void }) {
  const [dragging, setDragging] = useState<RankedModel | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const [sort, setSort] = useState<SortKey>("rank")
  const [desc, setDesc] = useState(false)
  const pick = (k: SortKey) => {
    if (k === sort) setDesc(!desc)
    else {
      setSort(k)
      setDesc(k !== "rank" && k !== "name") // numbers start with the best on top
    }
  }
  const rows = sortModels(models, sort, desc)
  // which models are listed and in what column order: a new filter or sort starts at page 1, a reorder stays put
  const paged = usePaged(rows, `${sort}:${desc}:${models.length}`)
  const canMove = !!onMove && sort === "rank" && !desc // dragging only makes sense in the order requests follow
  const pressure = useQuery({ queryKey: ["ranking-pressure"], queryFn: () => api<{ models: Record<string, Pressure> }>("/api/ranking/pressure"), refetchInterval: 15_000 })
  return (
    <div className="overflow-hidden border bg-card">
      <div className={cn("grid items-center gap-3 border-b px-2 py-1.5 pr-4", COLUMNS)}>
        <Head id="rank" label="#" sort={sort} desc={desc} onSort={pick} className="justify-end" />
        <Head id="name" label="Model" sort={sort} desc={desc} onSort={pick} />
        <Head id="reliability" label="Reliability" sort={sort} desc={desc} onSort={pick} dot="bg-emerald-500" className="max-md:hidden" />
        <Head id="speed" label="Speed" sort={sort} desc={desc} onSort={pick} dot="bg-blue-500" className="max-md:hidden" />
        <Head id="intelligence" label="Intelligence" sort={sort} desc={desc} onSort={pick} dot="bg-violet-500" className="max-md:hidden" />
        <span className="text-xs font-medium text-muted-foreground max-md:hidden">Limits used</span>
        <span className="text-right text-xs font-medium text-muted-foreground max-md:hidden">Room</span>
        <Head id="context" label="Context" sort={sort} desc={desc} onSort={pick} className="justify-end max-md:hidden" />
        <Head id="score" label="Score" sort={sort} desc={desc} onSort={pick} className="justify-end max-md:hidden" />
        <span className="text-right text-xs font-medium text-muted-foreground">On</span>
      </div>
      {canMove && <p className="border-b px-4 py-1.5 text-xs text-muted-foreground">Manual order: drag a row by its handle, or focus the handle and press the up or down arrow key. The first switched-on, tested models become “auto”.</p>}
      <ul className="divide-y" onDragEnd={() => (setDragging(null), setOver(null))} onDragEnter={(e) => setOver(e.target instanceof HTMLElement ? (e.target.closest("li")?.getAttribute("data-name") ?? null) : null)}>
        {paged.rows.map((m) => (
          <Row
            key={m.name}
            m={m}
            p={pressure.data?.models[m.name]}
            onToggle={onToggle}
            drag={
              canMove
                ? {
                    over: over === m.name && dragging?.name !== m.name,
                    onDragStart: () => setDragging(m),
                    onDropOn: () => {
                      if (dragging && dragging.name !== m.name) onMove!(dragging, m)
                      setDragging(null)
                      setOver(null)
                    },
                    onStep: (by) => {
                      const to = rows[rows.indexOf(m) + by]
                      if (to) onMove!(m, to)
                    },
                  }
                : undefined
            }
          />
        ))}
        {loaded && rows.length === 0 && <li className="px-4 py-10 text-center text-sm text-muted-foreground">No model matches these filters.</li>}
      </ul>
      <div className={cn(paged.pager.total > 25 && "border-t")}>
        <Pager {...paged.pager} />
      </div>
    </div>
  )
}
