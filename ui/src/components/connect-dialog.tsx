import { Spinner } from "@/components/loader"
import { motion } from "framer-motion"
import { item } from "@/lib/motion"
import { useState } from "react"
import { Link } from "@tanstack/react-router"
import { useMutation, useQuery } from "@tanstack/react-query"
import { CircleCheck, CircleX, ExternalLink, KeyRound, Plug } from "lucide-react"
import { api, onError } from "@/lib/api"
import type { AuthOption, PlanKind, Route } from "@/lib/api-types"
import { useAccounts, useInvalidate, usePresets } from "@/lib/queries"
import { startOpenRouterSignIn } from "@/lib/oauth"
import { AuthPicker } from "@/components/auth-picker"
import { ProviderLogo } from "@/components/provider-logo"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { cn } from "@/lib/utils"

export type ConnectTarget = { id: number; name: string; requiresKey?: boolean; auth?: AuthOption[] }

const PLANS = [
  { value: "free", label: "Free tier" },
  { value: "subscription", label: "Subscription" },
  { value: "paid", label: "Pay as you go" },
]

type TestResult = { ok: boolean; ms: number; message: string; models: string[] }

const limit = (v: string) => {
  const n = Number(v.trim())
  return v.trim() && Number.isInteger(n) && n > 0 ? n : undefined
}

type StepState = "waiting" | "working" | "done" | "failed"

function Step({ state, title, detail }: { state: StepState; title: string; detail?: string }) {
  return (
    <motion.li variants={item} className="flex items-start gap-3">
      {state === "working" ? (
        <Spinner className="mt-0.5 size-4 shrink-0 animate-spin" />
      ) : state === "failed" ? (
        <CircleX className="mt-0.5 size-4 shrink-0 text-destructive" />
      ) : (
        <CircleCheck className={cn("mt-0.5 size-4 shrink-0", state === "done" ? "text-emerald-500" : "text-muted-foreground/30")} />
      )}
      <div className="min-w-0">
        <p className={cn("text-sm", state === "waiting" && "text-muted-foreground")}>
          {title}
          <span className="sr-only">: {state}</span>
        </p>
        {detail && <p className={cn("text-xs break-words", state === "failed" ? "text-destructive" : "text-muted-foreground")}>{detail}</p>}
      </div>
    </motion.li>
  )
}

/** Connecting a provider from start to finish: paste the key, then watch it get tested and put into routes. */
export function ConnectDialog({ provider, onClose, onConnected }: { provider: ConnectTarget; onClose: () => void; onConnected?: () => void }) {
  const invalidate = useInvalidate()
  const presets = usePresets()
  const accounts = useAccounts()
  const preset = presets.data?.find((p) => p.name.toLowerCase() === provider.name.toLowerCase())
  const auth = provider.auth ?? preset?.auth ?? []
  const requiresKey = provider.requiresKey !== false
  const [apiKey, setApiKey] = useState("")
  const [planChoice, setPlan] = useState<PlanKind | null>(null)
  const plan: PlanKind = planChoice ?? (preset?.freeTier || !requiresKey ? "free" : "paid")
  const [rpd, setRpd] = useState("")
  const [tpd, setTpd] = useState("")
  const [optionId, setOptionId] = useState("")
  const [accountId, setAccountId] = useState<number | null>(null)
  const option = auth.find((o) => o.id === optionId) ?? auth[0]
  const noSecret = option?.method === "none"
  const secretLabel = option?.secretLabel ?? "API key"
  const secret = noSecret ? "" : apiKey.trim()
  const needKey = !noSecret && requiresKey && !secret

  const connect = useMutation({
    mutationFn: async () => {
      const t = await api<TestResult>("/api/accounts/test", { method: "POST", json: { providerId: provider.id, apiKey: secret, authMethod: option?.method } })
      if (!t.ok) throw new Error(t.message)
      const taken = new Set((accounts.data ?? []).map((a) => a.label.toLowerCase()))
      let label = provider.name
      for (let n = 2; taken.has(label.toLowerCase()); n++) label = `${provider.name} ${n}`
      return api<{ id: number }>("/api/accounts", {
        method: "POST",
        json: { providerId: provider.id, label, apiKey: secret, authMethod: option?.method, planKind: plan, modelAccess: requiresKey || secret ? "any" : "free", rpd: limit(rpd), tpd: limit(tpd) },
      })
    },
    onSuccess: (a) => {
      setAccountId(a.id)
      onConnected?.()
      setApiKey("")
      invalidate("accounts", "models")
    },
    // the message is shown in the steps below
    onError: () => {},
  })

  // Once the account exists, the gateway tests its models and rebuilds routes by itself; this only watches.
  const watching = accountId != null
  const auto = useQuery({
    queryKey: ["connect-auto", accountId],
    queryFn: () => api<{ busy: boolean; step: string; config: { enabled: boolean; testNew: "off" | "free" | "all" }; state: { note: string | null } }>("/api/auto-routes"),
    enabled: watching,
    refetchInterval: 2500,
  })
  const models = useQuery({
    queryKey: ["connect-models", accountId],
    queryFn: () => api<{ details: { testStatus: "ok" | "fail" | null }[]; syncError: string | null }>(`/api/accounts/${accountId}/models`),
    enabled: watching,
    refetchInterval: 2500,
  })
  const routes = useQuery({ queryKey: ["connect-routes", accountId], queryFn: () => api<Route[]>("/api/routes"), enabled: watching, refetchInterval: 2500 })
  const testNow = useMutation({
    mutationFn: () => api("/api/auto-routes/run", { method: "POST" }),
    onSuccess: () => auto.refetch(),
    onError,
  })

  const total = models.data?.details.length ?? 0
  const working = models.data?.details.filter((d) => d.testStatus === "ok").length ?? 0
  const failed = models.data?.details.filter((d) => d.testStatus === "fail").length ?? 0
  const testing = !!auto.data?.busy
  const used = (routes.data ?? []).filter((r) => r.targets.some((t) => t.providerId === provider.id)).map((r) => r.alias)
  const off = auto.data && !auto.data.config.enabled
  const started = connect.isPending || watching || connect.isError

  const close = () => {
    invalidate("providers", "accounts", "routes", "models")
    onClose()
  }

  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader icon={<ProviderLogo name={provider.name} />} tone="plain">
          <DialogTitle className="flex items-center gap-2">
            Connect {provider.name}
          </DialogTitle>
          <DialogDescription>
            {watching ? "You can close this: the work carries on in the background." : "The key is tested first and only saved if it works. It is stored encrypted and never shown again."}
          </DialogDescription>
        </DialogHeader>

        {!watching && (
          <div className="space-y-4">
            {preset?.setup && (
              <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
                <span className="font-medium">To make it work: </span>
                {preset.setup}
              </p>
            )}
            <AuthPicker options={auth} value={option?.id ?? ""} onChange={(id) => { setOptionId(id); connect.reset() }} />
            {option?.oauth ? (
              <Button onClick={() => void startOpenRouterSignIn(provider.id)}>
                <ExternalLink /> Sign in with OpenRouter
              </Button>
            ) : (
              <>
                {!noSecret && (
                  <Field>
                    <FieldLabel htmlFor="connect-key" required={requiresKey && !option?.optional}>{option?.optional || !requiresKey ? `${secretLabel} (optional)` : secretLabel}</FieldLabel>
                    <Input
                      id="connect-key"
                      type="password"
                      autoComplete="new-password"
                      data-1p-ignore
                      data-lpignore="true"
                      value={apiKey}
                      onChange={(e) => { setApiKey(e.target.value); connect.reset() }}
                      onKeyDown={(e) => e.key === "Enter" && !needKey && !connect.isPending && connect.mutate()}
                    />
                    {preset?.keyUrl && requiresKey && (
                      <FieldDescription>
                        <a href={preset.keyUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 underline underline-offset-4">
                          <KeyRound className="size-3" /> Get a key from {provider.name}
                        </a>
                      </FieldDescription>
                    )}
                  </Field>
                )}
                <Field>
                  <FieldLabel>Plan</FieldLabel>
                  <Select items={PLANS} value={plan} onValueChange={(v) => setPlan((v ?? "free") as PlanKind)}>
                    <SelectTrigger className="w-full" aria-label="Plan">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PLANS.map((p) => (
                        <SelectItem key={p.value} value={p.value}>
                          {p.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="connect-rpd">Requests per day</FieldLabel>
                    <Input id="connect-rpd" inputMode="numeric" placeholder="optional" value={rpd} onChange={(e) => setRpd(e.target.value)} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="connect-tpd">Tokens per day</FieldLabel>
                    <Input id="connect-tpd" inputMode="numeric" placeholder="optional" value={tpd} onChange={(e) => setTpd(e.target.value)} />
                  </Field>
                </div>
                <p className="text-xs text-muted-foreground">Copy the daily limits from your plan to see how much is left each day.</p>
              </>
            )}
          </div>
        )}

        {started && (
          <motion.ol className="space-y-3 rounded-lg border p-3" aria-live="polite" initial="hidden" animate="show" transition={{ staggerChildren: 0.09 }}>
            <Step state={connect.isError ? "failed" : watching ? "done" : "working"} title="Check the key" detail={connect.isError ? connect.error.message : undefined} />
            <Step state={!watching ? "waiting" : total ? "done" : models.data ? "failed" : "working"} title="Load its models" detail={total ? `${total} models` : (models.data?.syncError ?? (models.data ? "The provider returned no models" : undefined))} />
            <Step
              state={!watching ? "waiting" : testing ? "working" : working ? "done" : failed ? "failed" : "waiting"}
              title="Test which ones work"
              detail={
                !watching
                  ? undefined
                  : [working + failed ? `${working} working, ${failed} failed so far` : null, testing ? auto.data?.step : null, off ? "Automatic routes are switched off, so nothing is tested by itself." : auto.data?.config.testNew === "free" ? "Only free models are tested automatically." : null].filter(Boolean).join(" · ")
              }
            />
            <Step
              state={!watching ? "waiting" : used.length ? "done" : testing ? "working" : "waiting"}
              title="Add to routes"
              detail={used.length ? undefined : watching && !testing ? (auto.data?.state.note ?? "None of its models has made it into a route yet: routes keep only the best few.") : undefined}
            />
            {used.length > 0 && (
              <li className="flex flex-wrap gap-1 pl-7">
                {used.map((r) => (
                  <Badge key={r} variant="secondary">{r}</Badge>
                ))}
              </li>
            )}
          </motion.ol>
        )}

        <DialogFooter>
          {watching ? (
            <>
              <Button variant="outline" disabled={testNow.isPending || testing || !!off} onClick={() => testNow.mutate()}>
                Test more models
              </Button>
              <Link to="/providers/$id" params={{ id: String(provider.id) }} onClick={close} className={buttonVariants({ variant: "outline" })}>
                Choose models
              </Link>
              <Button onClick={close}>Done</Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={close}>
                Cancel
              </Button>
              {!option?.oauth && (
                <Button disabled={needKey || connect.isPending} onClick={() => connect.mutate()}>
                  {connect.isPending ? <Spinner className="animate-spin" /> : <Plug />} {connect.isPending ? "Checking…" : "Connect"}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
