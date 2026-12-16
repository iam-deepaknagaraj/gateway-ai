import { useMemo, useState } from "react"
import { Controller } from "react-hook-form"
import { Check, ChevronsUpDown, Search, Plug } from "lucide-react"
import { ProviderLogo } from "@/components/provider-logo"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

type Option = { value: string; label: string }

/** Provider chooser with logos and a search box (the plain Select can't filter hundreds of entries). */
export function ProviderSelectField({
  control,
  name,
  label = "Provider",
  options,
  placeholder = "Choose a provider",
  description,
  required,
}: {
  control: any // react-hook-form control
  name: string
  label?: string
  options: Option[]
  placeholder?: string
  description?: string
  required?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState("")
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase()
    return n ? options.filter((o) => o.label.toLowerCase().includes(n)) : options
  }, [options, q])

  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => {
        const current = options.find((o) => o.value === field.value)
        return (
          <Field data-invalid={fieldState.invalid}>
            <FieldLabel htmlFor={name} required={required}>{label}</FieldLabel>
            <Button id={name} type="button" variant="outline" className="h-9 w-full justify-between font-normal" aria-invalid={fieldState.invalid} onClick={() => setOpen(true)}>
              <span className="flex min-w-0 items-center gap-2">
                {current ? <ProviderLogo name={current.label} className="size-5" /> : null}
                <span className={cn("truncate", !current && "text-muted-foreground")}>{current?.label ?? placeholder}</span>
              </span>
              <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
            </Button>
            {description && <FieldDescription>{description}</FieldDescription>}
            {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
            <Dialog
              open={open}
              onOpenChange={(o) => {
                setOpen(o)
                if (!o) setQ("")
              }}
            >
              <DialogContent className="max-h-[80vh] gap-3 sm:max-w-md">
                <DialogHeader icon={<Plug />}>
                  <DialogTitle>{label}</DialogTitle>
                  <DialogDescription>{options.length} configured</DialogDescription>
                </DialogHeader>
                <div className="relative">
                  <Search className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                  <Input aria-label="Search providers" placeholder="Search providers" value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" autoFocus />
                </div>
                <div className="-mx-1 max-h-[55vh] overflow-y-auto px-1">
                  {shown.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No providers match</p>}
                  {shown.map((o) => (
                    <Button
                      key={o.value}
                      type="button"
                      variant="ghost"
                      className={cn("h-auto w-full justify-between gap-2 py-1.5 font-normal", o.value === field.value && "bg-muted")}
                      onClick={() => {
                        field.onChange(o.value)
                        setOpen(false)
                        setQ("")
                      }}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <ProviderLogo name={o.label} className="size-6" />
                        <span className="truncate">{o.label}</span>
                      </span>
                      {o.value === field.value && <Check className="size-4" />}
                    </Button>
                  ))}
                </div>
              </DialogContent>
            </Dialog>
          </Field>
        )
      }}
    />
  )
}
