import { Spinner } from "@/components/loader"
import { motion } from "framer-motion"
import { EASE } from "@/lib/motion"
import { useMemo, useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ArrowRight, Check, CircleCheck, KeyRound, Search } from "lucide-react"
import { API, api, onError } from "@/lib/api"
import type { Preset, Provider, Ranking } from "@/lib/api-types"
import { useInvalidate, usePresets, useProviders } from "@/lib/queries"
import { ConnectDialog } from "@/components/connect-dialog"
import { copy, PageHeader } from "@/components/common"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

const STEPS = ["Connect a provider", "Your key"] as const

/** First-run guide: connect a provider (in the same window as on the Providers page), then get a gateway key and a snippet. */
export function SetupPage() {
  const presets = usePresets()
  const providers = useProviders()
  const invalidate = useInvalidate()
  const [step, setStep] = useState(0)
  const [q, setQ] = useState("")
  const [preset, setPreset] = useState<Preset | null>(null)
  const [connecting, setConnecting] = useState<Provider | null>(null)
  const [connected, setConnected] = useState(false)
  const [gwKey, setGwKey] = useState<string | null>(null)

  // Easy starting points: providers with a free tier or no key, and nothing that needs extra URL parts.
  const choices = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return (presets.data ?? [])
      .filter((p) => !p.params?.length && (p.freeTier || !p.requiresKey) && p.category !== "local")
      .filter((p) => !needle || p.name.toLowerCase().includes(needle) || (p.description ?? "").toLowerCase().includes(needle))
      .sort((a, b) => Number(!!b.popular) - Number(!!a.popular) || a.name.localeCompare(b.name))
  }, [presets.data, q])

  const open = useMutation({
    mutationFn: async () => {
      if (!preset) throw new Error("Pick a provider first")
      return providers.data?.find((p) => p.name.toLowerCase() === preset.name.toLowerCase()) ?? (await api<Provider>("/api/providers", { method: "POST", json: { preset: preset.id } }))
    },
    onSuccess: (p) => {
      invalidate("providers")
      setConnected(false)
      setConnecting(p)
    },
    onError,
  })

  // The models appear once the gateway has tested them, so keep looking until some arrive.
  const ranking = useQuery({ queryKey: ["ranking"], queryFn: () => api<Ranking>("/api/ranking"), enabled: step === 1, refetchInterval: (query) => (query.state.data?.models.length ? false : 3000) })
  const ready = ranking.data?.models.filter((m) => m.enabled && m.status === "ok").length ?? 0

  const makeKey = useMutation({
    mutationFn: () => api<{ key: string }>("/api/keys", { method: "POST", json: { name: "my-app" } }),
    onSuccess: (r) => {
      invalidate("keys")
      setGwKey(r.key)
    },
    onError,
  })

  const model = ready ? "auto" : preset ? `${preset.name}/<model>` : "auto"
  const base = `${API || window.location.origin}/v1`
  const snippet = `curl ${base}/chat/completions \\\n  -H "Authorization: Bearer ${gwKey ?? "YOUR_KEY"}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model": "${model}", "messages": [{"role": "user", "content": "Hello"}]}'`

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Setup guide" description="Two short steps from nothing to a working endpoint. You can leave and come back; whatever you finished stays." />

      <ol className="mb-6 flex items-center gap-2 overflow-x-auto" aria-label="Progress">
        {STEPS.map((label, i) => (
          <li key={label} className="flex items-center gap-2">
            <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium", i < step && "border-primary bg-primary text-primary-foreground", i === step && "border-primary text-primary")}>
              {i < step ? <Check className="size-3.5" /> : i + 1}
            </span>
            <span className={cn("text-sm whitespace-nowrap", i === step ? "font-medium" : "text-muted-foreground")}>{label}</span>
            {i < STEPS.length - 1 && <span className="mx-1 h-px w-6 bg-border" />}
          </li>
        ))}
      </ol>

      <motion.div key={step} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.35, ease: EASE }}>
      {step === 0 && (
        <Card>
          <CardHeader>
            <CardTitle>1. Connect a provider</CardTitle>
            <CardDescription>These have a free tier or need no key. You can add more later from the Providers page.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input aria-label="Search providers" placeholder="Search providers" className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <div className="grid max-h-[26rem] gap-2 overflow-y-auto sm:grid-cols-2">
              {choices.map((p) => (
                <Button key={p.id} variant={preset?.id === p.id ? "default" : "outline"} className="h-auto justify-start gap-3 px-3 py-2 text-left whitespace-normal" aria-pressed={preset?.id === p.id} onClick={() => setPreset(p)}>
                  <ProviderLogo name={p.name} className="size-8 shrink-0" />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 font-medium">
                      {p.name}
                      {!p.requiresKey && <Badge variant="secondary">no key</Badge>}
                    </span>
                    <span className="line-clamp-2 text-xs font-normal opacity-80">{p.description ?? p.note}</span>
                  </span>
                </Button>
              ))}
              {choices.length === 0 && <p className="col-span-full py-6 text-center text-sm text-muted-foreground">No provider matches "{q}".</p>}
            </div>
            <div className="flex justify-end">
              <Button disabled={!preset || open.isPending} onClick={() => open.mutate()}>
                {open.isPending && <Spinner className="animate-spin" />} Connect <ArrowRight />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {step === 1 && (
        <Card>
          <CardHeader>
            <CardTitle>2. Your gateway key</CardTitle>
            <CardDescription>Your apps use this key instead of the provider's. It is shown once, so copy it now. Limits can be added on the Connect page, under Your keys.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {gwKey ? (
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 rounded-md border bg-muted/40 px-3 py-2 text-sm break-all">{gwKey}</code>
                <Button variant="outline" onClick={() => copy(gwKey, "Key copied")}>
                  Copy
                </Button>
              </div>
            ) : (
              <Button disabled={makeKey.isPending} onClick={() => makeKey.mutate()}>
                {makeKey.isPending ? <Spinner className="animate-spin" /> : <KeyRound />} Create my key
              </Button>
            )}
            {ready > 0 && (
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <CircleCheck className="size-4 text-emerald-500" />
                {ready} {ready === 1 ? "model is" : "models are"} ready. Use the model name <Badge variant="secondary">auto</Badge>
              </p>
            )}
            <div>
              <div className="mb-1 flex items-center justify-between text-sm font-medium">
                Try it from a terminal
                <Button variant="ghost" size="xs" onClick={() => copy(snippet, "Copied")}>
                  Copy
                </Button>
              </div>
              <pre className="overflow-x-auto rounded-lg border bg-muted/40 p-3 text-xs">{snippet}</pre>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <Button variant="ghost" onClick={() => setStep(0)}>
                Back
              </Button>
              <span className="flex gap-2">
                <Link to="/agents" className={buttonVariants({ variant: "outline" })}>
                  Set up Cursor, Cline…
                </Link>
                <Link to="/models" className={buttonVariants()}>
                  Finish <ArrowRight />
                </Link>
              </span>
            </div>
          </CardContent>
        </Card>
      )}
      </motion.div>

      {connecting && (
        <ConnectDialog
          provider={connecting}
          onConnected={() => setConnected(true)}
          onClose={() => {
            setConnecting(null)
            if (connected) setStep(1)
          }}
        />
      )}
    </div>
  )
}
