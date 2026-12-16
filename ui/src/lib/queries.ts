import { useQuery, useQueryClient } from "@tanstack/react-query"
import { api } from "./api"
import type { AppAlert, WorkingModel, Account, GatewayKey, LogRow, Preset, Provider, Route, Settings, Stats } from "./api-types"

export const useProviders = () => useQuery({ queryKey: ["providers"], queryFn: () => api<Provider[]>("/api/providers") })
export const usePresets = () => useQuery({ queryKey: ["presets"], queryFn: () => api<Preset[]>("/api/provider-presets"), staleTime: Infinity })
export const useAccounts = (refetchInterval?: number) =>
  useQuery({ queryKey: ["accounts"], queryFn: () => api<Account[]>("/api/accounts"), refetchInterval })
export const useRoutes = () => useQuery({ queryKey: ["routes"], queryFn: () => api<Route[]>("/api/routes") })
export const useKeys = () => useQuery({ queryKey: ["keys"], queryFn: () => api<GatewayKey[]>("/api/keys") })
export const useStats = () => useQuery({ queryKey: ["stats"], queryFn: () => api<Stats>("/api/stats"), refetchInterval: 5000 })
export const useModels = () => useQuery({ queryKey: ["models"], queryFn: () => api<string[]>("/api/models") })
export const useWorkingModels = () => useQuery({ queryKey: ["working-models"], queryFn: () => api<WorkingModel[]>("/api/models/working"), refetchInterval: 15_000 })
export const useAlerts = () => useQuery({ queryKey: ["alerts"], queryFn: () => api<AppAlert[]>("/api/alerts"), refetchInterval: 15_000 })
export const useSettings = () => useQuery({ queryKey: ["settings"], queryFn: () => api<Settings>("/api/settings") })
export const useLogs = (outcome: string, model: string, live: boolean) =>
  useQuery({
    queryKey: ["logs", outcome, model],
    queryFn: () => api<LogRow[]>(`/api/logs?limit=200${outcome !== "all" ? `&outcome=${outcome}` : ""}${model ? `&model=${encodeURIComponent(model)}` : ""}`),
    refetchInterval: live ? 4000 : false,
  })

/** Invalidate one or more query keys, e.g. invalidate("providers", "accounts"). */
export function useInvalidate() {
  const qc = useQueryClient()
  return (...keys: string[]) => keys.forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
}
