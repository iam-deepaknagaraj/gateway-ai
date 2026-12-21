import type { Account, Preset, Provider } from "@/lib/api-types"

/** What can be written down about a provider key. The key itself is stored encrypted and is never sent to the browser, so it is never in an export. */
export type ExportRow = { provider: string; label: string; plan: string; enabled: boolean; hint: string; rpm: number | null; rpd: number | null; monthlyBudgetUsd: number | null }

export function exportRows(providers: Provider[], accounts: Account[]): ExportRow[] {
  const name = new Map(providers.map((p) => [p.id, p.name]))
  return accounts.map((a) => ({ provider: name.get(a.providerId) ?? a.providerName, label: a.label, plan: a.planKind, enabled: a.enabled, hint: a.keyHint ?? "", rpm: a.rpm, rpd: a.rpd, monthlyBudgetUsd: a.monthlyBudgetUsd }))
}

const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`

export const toJson = (rows: ExportRow[]) => JSON.stringify({ exportedAt: new Date().toISOString(), note: "Provider keys are not included.", keys: rows }, null, 2)

export function toCsv(rows: ExportRow[]): string {
  const head = ["provider", "label", "plan", "enabled", "hint", "rpm", "rpd", "monthlyBudgetUsd"]
  return [head.join(","), ...rows.map((r) => head.map((h) => q((r as Record<string, unknown>)[h])).join(","))].join("\n") + "\n"
}

/** A .env file with one empty line per provider you have a key for, to fill in on another machine. The values are left blank on purpose. */
export function toEnvTemplate(rows: ExportRow[], presets: Preset[]): string {
  const seen = new Set<string>()
  const lines: string[] = ["# Fill in the keys, then use Keys → Import .env"]
  for (const r of rows) {
    const preset = presets.find((p) => p.name.toLowerCase() === r.provider.toLowerCase())
    const name = `${(preset?.id ?? r.provider).toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`
    if (!seen.has(name)) {
      seen.add(name)
      lines.push(`${name}=`)
    }
  }
  return lines.join("\n") + "\n"
}

export function download(filename: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
