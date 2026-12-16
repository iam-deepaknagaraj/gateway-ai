import { useMemo } from "react"
import { useModels, useRoutes } from "@/lib/queries"
import type { PickerOption } from "@/components/search-picker"

/** Routes and provider models, as entries for SearchPicker. */
export function useModelOptions(): PickerOption[] {
  const models = useModels()
  const routes = useRoutes()
  return useMemo(() => {
    const aliases = new Set(routes.data?.filter((r) => r.enabled).map((r) => r.alias))
    return (models.data ?? []).map((m) => (aliases.has(m) ? { value: m, label: m, hint: "route" } : !m.includes("/") ? { value: m, label: m, hint: "picks a route for each request" } : { value: m, label: m.slice(m.indexOf("/") + 1), hint: m.slice(0, m.indexOf("/")), logo: m.slice(0, m.indexOf("/")) }))
  }, [models.data, routes.data])
}
