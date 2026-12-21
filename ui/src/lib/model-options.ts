import { useMemo } from "react"
import { useModels } from "@/lib/queries"
import type { PickerOption } from "@/components/search-picker"

const HINTS: Record<string, string> = { "auto:smart": "strongest models first", "auto:fast": "quickest first", "auto:cheap": "free and cheap first", "auto:reliable": "steadiest first", "auto:balanced": "a mix" }

/** The auto model, older named lists and provider models, as entries for SearchPicker. */
export function useModelOptions(): PickerOption[] {
  const models = useModels()
  return useMemo(() => {
    return (models.data ?? []).map((m) => (!m.includes("/") ? { value: m, label: m, hint: m === "auto" ? "the best model for each request" : m.startsWith("auto:") ? (HINTS[m] ?? "your chain") : "a named fallback list" } : { value: m, label: m.slice(m.indexOf("/") + 1), hint: m.slice(0, m.indexOf("/")), logo: m.slice(0, m.indexOf("/")) }))
  }, [models.data])
}
