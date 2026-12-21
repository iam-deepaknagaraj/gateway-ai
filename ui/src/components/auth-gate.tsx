import { useCallback, useEffect, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { GitFork, KeyRound, ShieldCheck } from "lucide-react"
import { motion } from "framer-motion"
import { GatewayLoader, Spinner } from "@/components/loader"
import { GateScene } from "@/components/gate-scene"
import { FadeIn, Stagger, StaggerItem } from "@/components/motion"
import { OfflineScreen } from "@/components/offline"
import { toast } from "sonner"
import { api, AUTH_EVENT, getToken, setToken } from "@/lib/api"
import type { AuthStatus } from "@/lib/api-types"
import { SwitchField, TextField } from "@/components/form-fields"
import { ThemeToggle } from "@/components/theme-toggle"
import { Button } from "@/components/ui/button"

const username = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._-]{3,32}$/, "3-32 characters: letters, numbers, dot, dash or underscore")

const setupSchema = z
  .object({ username, password: z.string().min(8, "At least 8 characters"), confirm: z.string(), setupToken: z.string().optional(), freeProviders: z.boolean() })
  .refine((v) => v.password === v.confirm, { path: ["confirm"], message: "Passwords don't match" })
const loginSchema = z.object({ username: z.string().trim().min(1, "Enter your username"), password: z.string().min(1, "Enter your password"), code: z.string().optional() })
const NEEDS_CODE = "Enter the 6-digit code"

const POINTS = [
  { icon: GitFork, text: "Moves to another model when one is busy" },
  { icon: KeyRound, text: "One key for your editor and apps" },
  { icon: ShieldCheck, text: "Provider keys stored encrypted on your computer" },
]

/** The sign-in pages: what Gateway is on one side, what you came to do on the other. */
function AuthShell({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  useEffect(() => {
    document.title = "Gateway"
  }, [])
  return (
    <div className="grid min-h-svh overflow-x-hidden lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <aside className="hidden flex-col justify-between gap-8 border-r bg-muted/40 p-10 lg:flex">
        <p className="text-lg font-semibold tracking-tight">Gateway</p>
        <div>
          <h1 className="text-4xl leading-tight font-semibold tracking-tight">
            One address.
            <br />
            <span className="text-brand">Every model you have.</span>
          </h1>
          <GateScene className="my-8 h-40" />
          <ul className="divide-y border bg-card">
            {POINTS.map(({ icon: Icon, text }) => (
              <li key={text} className="flex items-center gap-3 px-4 py-3 text-sm">
                <Icon aria-hidden className="size-4 shrink-0 text-primary" />
                <span>{text}</span>
              </li>
            ))}
          </ul>
        </div>
        <p className="font-mono text-[11px] text-muted-foreground tabular-nums">{`v${__APP_VERSION__}`}</p>
      </aside>

      <div className="flex min-w-0 flex-col">
        <div className="flex items-center justify-between gap-2 p-4">
          <p className="font-semibold tracking-tight lg:invisible">Gateway</p>
          <div className="flex gap-2">
            <ThemeToggle />
          </div>
        </div>
        <main className="flex flex-1 flex-col items-center justify-center px-4 pb-16">
          <Stagger className="w-full max-w-sm">
            <StaggerItem>
              <h2 className="text-2xl font-semibold tracking-tight">{title}</h2>
              <p className="mt-1 mb-6 text-sm text-muted-foreground">{description}</p>
            </StaggerItem>
            <StaggerItem>
              <div className="flex flex-col gap-4 border bg-card p-6">{children}</div>
            </StaggerItem>
          </Stagger>
        </main>
      </div>
    </div>
  )
}

/** A wrong password shakes its head. */
function FormError({ text }: { text: string }) {
  return (
    <motion.p key={text} role="alert" className="text-sm text-destructive" initial={{ opacity: 0, x: 0 }} animate={{ opacity: 1, x: [-10, 8, -5, 3, 0] }} transition={{ duration: 0.45 }}>
      {text}
    </motion.p>
  )
}

function SetupScreen({ needToken, askFree, onDone }: { needToken: boolean; askFree: boolean; onDone: () => void }) {
  const [error, setError] = useState("")
  const form = useForm({ resolver: zodResolver(setupSchema), defaultValues: { username: "", password: "", confirm: "", setupToken: "", freeProviders: false } })
  const submit = form.handleSubmit(async (v) => {
    setError("")
    try {
      const r = await api<{ token: string }>("/api/auth/setup", { method: "POST", json: { username: v.username, password: v.password, setupToken: v.setupToken || undefined, freeProviders: askFree ? v.freeProviders : undefined } })
      setToken(r.token)
      toast.success("Account created")
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  })
  return (
    <AuthShell title="Create your admin account" description="First run: this account manages your keys, models and apps. You can add more users later.">
      <TextField control={form.control} name="username" label="Username" required autoComplete="username" autoFocus />
      <TextField control={form.control} name="password" label="Password" required type="password" autoComplete="new-password" description="At least 8 characters" />
      <TextField control={form.control} name="confirm" label="Confirm password" required type="password" autoComplete="new-password" />
      {needToken && <TextField control={form.control} name="setupToken" label="Setup token" required type="password" description="The ADMIN_TOKEN value the server was started with" />}
      {askFree && <SwitchField control={form.control} name="freeProviders" label="Use the free providers that need no key" description="Pollinations, Kilo, OVHcloud, AI Horde, APILLMFree and LLM7. Your prompts are sent to them. You can change this later under Keys." />}
      {error && <FormError text={error} />}
      <Button size="lg" disabled={form.formState.isSubmitting} onClick={submit}>
        {form.formState.isSubmitting && <Spinner />}
        Create account
      </Button>
    </AuthShell>
  )
}

function LoginScreen({ onDone }: { onDone: () => void }) {
  const [error, setError] = useState("")
  const [needCode, setNeedCode] = useState(false) // the password was right and this account has two-factor on
  const form = useForm({ resolver: zodResolver(loginSchema), defaultValues: { username: "", password: "", code: "" } })
  const submit = form.handleSubmit(async (v) => {
    setError("")
    try {
      const r = await api<{ token: string }>("/api/auth/login", { method: "POST", json: { ...v, code: v.code?.trim() || undefined } })
      setToken(r.token)
      onDone()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (msg.startsWith(NEEDS_CODE)) {
        setNeedCode(true)
        setError("")
        return
      }
      setError(msg)
      if (needCode) form.setValue("code", "")
      else form.setValue("password", "")
    }
  })
  return (
    <AuthShell title="Sign in" description={needCode ? "Two-factor is on for this account." : "Enter your Gateway admin account."}>
      <TextField control={form.control} name="username" label="Username" required autoComplete="username" autoFocus={!needCode} onKeyDown={(e) => e.key === "Enter" && void submit()} />
      <TextField control={form.control} name="password" label="Password" required type="password" autoComplete="current-password" onKeyDown={(e) => e.key === "Enter" && void submit()} />
      {needCode && (
        <FadeIn>
          <TextField control={form.control} name="code" label="Authenticator code" required autoComplete="one-time-code" inputMode="numeric" autoFocus description="From your authenticator app, or one of your recovery codes" onKeyDown={(e) => e.key === "Enter" && void submit()} />
        </FadeIn>
      )}
      {error && <FormError text={error} />}
      <Button size="lg" disabled={form.formState.isSubmitting} onClick={submit}>
        {form.formState.isSubmitting && <Spinner />}
        Sign in
      </Button>
    </AuthShell>
  )
}

/** Decides what to show: first-run setup, sign-in, or the app. Any 401 from the api drops back to sign-in. */
export function AuthGate({ children }: { children: React.ReactNode }) {
  const qc = useQueryClient()
  const [signedIn, setSignedIn] = useState(!!getToken())
  const status = useQuery({ queryKey: ["auth-status"], queryFn: () => api<AuthStatus>("/api/auth/status"), retry: 1, staleTime: 0 })
  const { refetch } = status
  const retry = useCallback(() => void refetch(), [refetch])

  useEffect(() => {
    const on = () => {
      setToken(null)
      // Forget what this account saw, but keep the "is anyone set up" answer: several requests fail at once,
      // and removing that one while it was reloading left the app on the loader for good.
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "auth-status" })
      setSignedIn(false)
    }
    window.addEventListener(AUTH_EVENT, on)
    return () => window.removeEventListener(AUTH_EVENT, on)
  }, [qc])

  const done = () => {
    setSignedIn(true)
    qc.invalidateQueries()
  }

  // once it has failed, stay on the offline screen while it tries again, instead of flickering to the loader
  if (!status.data && status.errorUpdatedAt > 0) return <OfflineScreen title="Can't reach the Gateway server" hint="Make sure the api is running. This screen goes away by itself when it answers." onRetry={retry} />
  if (!status.data) return <GatewayLoader full label="Starting Gateway…" />
  if (status.data.authDisabled) return <>{children}</>
  if (status.data.setupRequired) return <SetupScreen needToken={status.data.setupTokenRequired} askFree={status.data.askFreeProviders} onDone={done} />
  if (!signedIn) return <LoginScreen onDone={done} />
  return <>{children}</>
}
