import { useMemo, useState, type ReactNode } from "react"
import { Check, ChevronsUpDown, Search, ListFilter } from "lucide-react"
import { ProviderLogo } from "@/components/provider-logo"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

export type PickerOption = { value: string; label: string; /** shown under the label and searchable */ hint?: string; /** provider name: its logo is drawn */ logo?: string; icon?: ReactNode }

/** A searchable list in a dialog, with provider logos. Use it where a plain Select would hold dozens of entries. */
export function SearchPicker({ options, value, values, onChange, title, description, ariaLabel, placeholder }: { options: PickerOption[]; value: string; /** set to pick several: onChange then toggles one, and the list stays open */ values?: string[]; onChange: (v: string) => void; title: string; description?: string; ariaLabel?: string; /** button text while nothing is chosen */ placeholder?: string }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState("")
  const current = options.find((o) => o.value === value)
  const isOn = (v: string) => (values ? values.includes(v) : v === value)
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase()
    return n ? options.filter((o) => `${o.label} ${o.hint ?? ""}`.toLowerCase().includes(n)) : options
  }, [options, q])
  const lead = (o?: PickerOption) => (o?.logo ? <ProviderLogo name={o.logo} className="size-5" /> : (o?.icon ?? null))

  return (
    <>
      <Button type="button" variant="outline" className="h-9 w-full justify-between font-normal" aria-label={ariaLabel ?? title} onClick={() => setOpen(true)}>
        <span className="flex min-w-0 items-center gap-2">
          {lead(current)}
          <span className="truncate">{values && values.length > 1 ? `${values.length} selected` : (current?.label ?? placeholder ?? "Choose…")}</span>
          {current?.hint && !(values && values.length > 1) && <span className="hidden truncate text-xs text-muted-foreground sm:inline">{current.hint}</span>}
        </span>
        <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
      </Button>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o)
          if (!o) setQ("")
        }}
      >
        <DialogContent className="max-h-[80vh] gap-3 sm:max-w-lg">
          <DialogHeader icon={<ListFilter />}>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description ?? `${options.length} to choose from`}</DialogDescription>
          </DialogHeader>
          <div className="relative">
            <Search className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input aria-label={`Search ${title}`} placeholder="Search by model or provider" value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" autoFocus />
          </div>
          <div className="-mx-1 max-h-[55vh] overflow-y-auto px-1">
            {shown.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">Nothing matches</p>}
            {shown.map((o) => (
              <Button
                key={o.value}
                type="button"
                variant="ghost"
                className={cn("h-auto w-full justify-between gap-2 py-1.5 text-left font-normal", isOn(o.value) && "bg-muted")}
                aria-pressed={values ? isOn(o.value) : undefined}
                onClick={() => {
                  onChange(o.value)
                  if (values) return
                  setOpen(false)
                  setQ("")
                }}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <span className="flex size-6 shrink-0 items-center justify-center">{lead(o)}</span>
                  <span className="min-w-0">
                    <span className="block truncate font-mono text-xs">{o.label}</span>
                    {o.hint && <span className="block truncate text-xs text-muted-foreground">{o.hint}</span>}
                  </span>
                </span>
                {isOn(o.value) && <Check className="size-4 shrink-0" />}
              </Button>
            ))}
          </div>
          {values && <Button type="button" onClick={() => setOpen(false)}>Done ({values.length} selected)</Button>}
        </DialogContent>
      </Dialog>
    </>
  )
}
