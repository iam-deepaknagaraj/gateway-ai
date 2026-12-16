import type { AuthOption } from "@/lib/api-types"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"

/** Which way to sign in to a provider. Shows nothing when there is only one way. */
export function AuthPicker({ options, value, onChange }: { options: AuthOption[]; value: string; onChange: (id: string) => void }) {
  const current = options.find((o) => o.id === value) ?? options[0]
  return (
    <div className="flex flex-col gap-2">
      {options.length > 1 && (
        <Tabs value={current?.id} onValueChange={onChange}>
          <TabsList className="h-auto flex-wrap justify-start">
            {options.map((o) => (
              <TabsTrigger key={o.id} value={o.id}>
                {o.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}
      {current?.hint && <p className="text-sm text-muted-foreground">{current.hint}</p>}
    </div>
  )
}

/** Short label for how this provider signs in. */
export const authBadge = (auth: AuthOption[] | undefined, requiresKey: boolean) => {
  if (!auth || auth.length < 2) return requiresKey ? (auth?.[0]?.secretLabel ?? "API key") : "No auth"
  if (auth.some((o) => o.method === "none")) return "No auth or key"
  return auth.some((o) => o.oauth) ? "Key or sign-in" : "Multiple sign-in options"
}

