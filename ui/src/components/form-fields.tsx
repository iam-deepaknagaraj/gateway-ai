// Reusable react-hook-form fields. Built ONLY from shadcn/ui components (no raw HTML form elements).
import { Controller } from "react-hook-form"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Switch } from "@/components/ui/switch"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

type AnyControl = any
type Base = { control: AnyControl; name: string; label: string; description?: string; required?: boolean }

export function TextField({ control, name, label, description, required, ...rest }: Base & Omit<React.ComponentProps<typeof Input>, "name" | "value" | "onChange" | "onBlur" | "ref">) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <Field data-invalid={fieldState.invalid}>
          <FieldLabel htmlFor={name} required={required}>{label}</FieldLabel>
          <Input aria-required={required} {...rest} {...field} id={name} value={field.value ?? ""} aria-invalid={fieldState.invalid} />
          {description && <FieldDescription>{description}</FieldDescription>}
          {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
        </Field>
      )}
    />
  )
}

export function TextareaField({ control, name, label, description, required, ...rest }: Base & { placeholder?: string; rows?: number }) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <Field data-invalid={fieldState.invalid}>
          <FieldLabel htmlFor={name} required={required}>{label}</FieldLabel>
          <Textarea aria-required={required} {...rest} {...field} id={name} value={field.value ?? ""} aria-invalid={fieldState.invalid} />
          {description && <FieldDescription>{description}</FieldDescription>}
          {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
        </Field>
      )}
    />
  )
}

export type Option = { value: string; label: string }

export function SelectField({ control, name, label, description, required, options, placeholder = "Select…" }: Base & { options: Option[]; placeholder?: string }) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <Field data-invalid={fieldState.invalid}>
          <FieldLabel htmlFor={name} required={required}>{label}</FieldLabel>
          <Select items={options} value={field.value ?? null} onValueChange={(v) => field.onChange(v ?? "")}>
            <SelectTrigger id={name} className="w-full" aria-required={required} aria-invalid={fieldState.invalid}>
              <SelectValue placeholder={placeholder} />
            </SelectTrigger>
            <SelectContent>
              {options.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {description && <FieldDescription>{description}</FieldDescription>}
          {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
        </Field>
      )}
    />
  )
}

export function SwitchField({ control, name, label, description }: Base) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <Field orientation="horizontal">
          <div className="flex-1 space-y-0.5">
            <FieldLabel htmlFor={name}>{label}</FieldLabel>
            {description && <FieldDescription>{description}</FieldDescription>}
          </div>
          <Switch id={name} checked={!!field.value} onCheckedChange={(v) => field.onChange(v)} />
        </Field>
      )}
    />
  )
}

/** Empty string -> undefined, otherwise a number. Use with string-typed form fields. */
export const optNum = (s: string) => (s.trim() === "" ? undefined : Number(s))
export const posIntOrEmpty = (s: string) => s === "" || /^[1-9]\d*$/.test(s)
