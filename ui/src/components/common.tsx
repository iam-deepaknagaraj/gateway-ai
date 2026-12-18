import { v } from "@/i18n"
import { KindBadges } from "@/components/kind-badges"
import { useState } from "react"
import { Copy, Sparkles, TriangleAlert } from "lucide-react"
import { motion } from "framer-motion"
import { EASE } from "@/lib/motion"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { toast } from "sonner"

/** A short line of context with the view's controls beside it, for views that sit inside a tab. */
export function SubHeader({ description, children }: { description?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      {description ? <p className="max-w-2xl text-sm text-muted-foreground">{description}</p> : <span />}
      <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2 [&>button]:h-auto [&>button]:min-h-8 [&>button]:max-w-full [&>button]:whitespace-normal">{children}</div>
    </div>
  )
}

export function PageHeader({ title, description, children }: { title: string; description?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <h1 className="text-[1.75rem] leading-tight font-semibold tracking-tight">{title}</h1>
        <motion.span aria-hidden className="bg-brand mt-2 block h-[3px] rounded-full shadow-glow" initial={{ width: 0 }} animate={{ width: 56 }} transition={{ duration: 0.7, ease: EASE, delay: 0.1 }} />
        {description && <p className="mt-2.5 max-w-2xl text-sm text-muted-foreground">{description}</p>}
      </div>
      <div className="flex max-w-full shrink-0 flex-wrap gap-2 [&>button]:h-auto [&>button]:min-h-8 [&>button]:max-w-full [&>button]:whitespace-normal">{children}</div>
    </div>
  )
}

export function StatCard({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardDescription className="text-[0.7rem] font-medium tracking-[0.08em] uppercase">{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </CardHeader>
    </Card>
  )
}

export function EmptyState({ title, hint, children }: { title: string; hint?: string; children?: React.ReactNode }) {
  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-2 py-12 text-center">
        <motion.span className="bg-action mb-1 flex size-12 items-center justify-center rounded-2xl text-white shadow-glow" initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: "spring", stiffness: 300, damping: 20 }}>
          <Sparkles className="size-5" />
        </motion.span>
        <p className="font-medium">{title}</p>
        {hint && <p className="max-w-md text-sm text-muted-foreground">{hint}</p>}
        {children}
      </CardContent>
    </Card>
  )
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Delete",
  onConfirm,
  pending,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  title: string
  description: string
  confirmLabel?: string
  onConfirm: () => void
  pending?: boolean
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader icon={<TriangleAlert />} tone="danger">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={pending} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export async function copy(text: string, what = "Copied") {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(v(what))
  } catch {
    toast.error("Copy failed: select and copy manually")
  }
}

export type ModelDetail = { id: string; free: boolean | null }
export type Access = "any" | "free" | "paid"

/** Free if the provider says so; if it doesn't, a free-plan account is assumed to be on its free tier. */
export const effectiveFree = (m: ModelDetail, planKind: string) => m.free ?? planKind === "free"

/**
 * Searchable list of models with an All / Free / Paid switch. Clicking copy gives the name to use in requests
 * (`prefix` + id). `filter` can be controlled so it stays in sync with an account's "models to allow" setting.
 */
export function ModelList({
  models,
  planKind,
  prefix = "",
  max = "max-h-80",
  filter,
  onFilterChange,
}: {
  models: ModelDetail[]
  planKind: string
  prefix?: string
  max?: string
  filter?: Access
  onFilterChange?: (f: Access) => void
}) {
  const [q, setQ] = useState("")
  const [own, setOwn] = useState<Access>("any")
  const f = filter ?? own
  const setF = (v: Access) => (onFilterChange ? onFilterChange(v) : setOwn(v))
  const counts = { any: models.length, free: models.filter((m) => effectiveFree(m, planKind)).length, paid: models.filter((m) => !effectiveFree(m, planKind)).length }
  const shown = models.filter((m) => (f === "any" || (f === "free") === effectiveFree(m, planKind)) && m.id.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <div className="flex flex-col gap-2">
      <Tabs value={f} onValueChange={(v) => setF(v as Access)}>
        <TabsList>
          <TabsTrigger value="any">All ({counts.any})</TabsTrigger>
          <TabsTrigger value="free">Free ({counts.free})</TabsTrigger>
          <TabsTrigger value="paid">Paid ({counts.paid})</TabsTrigger>
        </TabsList>
      </Tabs>
      <div className="flex items-center justify-between gap-2">
        <Input aria-label="Search models" placeholder={`Search models`} value={q} onChange={(e) => setQ(e.target.value)} className="max-w-xs" />
        <span className="text-xs text-muted-foreground tabular-nums">
          {shown.length} of {models.length}
        </span>
      </div>
      <ul className={`${max} divide-y overflow-y-auto rounded-lg border`}>
        {shown.length === 0 && <li className="p-3 text-center text-sm text-muted-foreground">No models match</li>}
        {shown.map((m) => (
          <li key={m.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
            <span className="flex min-w-0 items-center gap-2">
              <code className="min-w-0 truncate text-xs" title={m.id}>
                {m.id}
              </code>
              <Badge variant={effectiveFree(m, planKind) ? "secondary" : "outline"} title={m.free === null ? "The provider doesn't publish pricing; assumed from the account's plan" : undefined}>
                {effectiveFree(m, planKind) ? "Free" : "Paid"}
                {m.free === null ? "*" : ""}
              </Badge>
              <KindBadges id={m.id} className="hidden sm:flex" />
            </span>
            <Button variant="ghost" size="icon-sm" aria-label={`Copy ${prefix}${m.id}`} title={`Copy ${prefix}${m.id}`} onClick={() => copy(`${prefix}${m.id}`, "Model name copied")}>
              <Copy />
            </Button>
          </li>
        ))}
      </ul>
      {models.some((m) => m.free === null) && <p className="text-xs text-muted-foreground">* This provider doesn't publish pricing, so free/paid is assumed from the account's plan.</p>}
    </div>
  )
}

/** A provider's error often says where to go ("add a card at https://..."): make that address clickable. */
export function Linkified({ text }: { text: string }) {
  return (
    <>
      {text.split(/(https:\/\/[^\s"')]*[^\s"').,])/).map((part, i) =>
        i % 2 ? (
          <a key={i} href={part} target="_blank" rel="noreferrer noopener" className="underline underline-offset-2">
            {part}
          </a>
        ) : (
          part
        )
      )}
    </>
  )
}
