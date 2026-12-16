import { useEffect } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { toast } from "sonner"
import { CalendarDays, Laptop, LogOut, Save, ShieldCheck, Smartphone } from "lucide-react"
import { PageHeader } from "@/components/common"
import { TextField } from "@/components/form-fields"
import { HashTabs } from "@/components/hash-tabs"
import { LanguagePicker } from "@/components/language-picker"
import { GatewayLoader } from "@/components/loader"
import { Stagger } from "@/components/motion"
import { ThemeToggle } from "@/components/theme-toggle"
import { TwoFactorCard } from "@/components/two-factor-card"
import { UserAvatar } from "@/components/user-avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { api, fmtTime, getToken, onError } from "@/lib/api"
import type { Me, SessionRow } from "@/lib/api-types"
import { useInvalidate } from "@/lib/queries"

const details = z.object({
  displayName: z.string().trim().max(60, "At most 60 characters"),
  username: z.string().trim().regex(/^[A-Za-z0-9._-]{3,32}$/, "3-32 characters: letters, numbers, dot, dash or underscore"),
})
const changePw = z
  .object({ currentPassword: z.string().min(1, "Enter your current password"), newPassword: z.string().min(8, "At least 8 characters"), confirm: z.string() })
  .refine((v) => v.newPassword === v.confirm, { path: ["confirm"], message: "Passwords don't match" })

function Details({ me }: { me: Me }) {
  const invalidate = useInvalidate()
  const form = useForm({ resolver: zodResolver(details), defaultValues: { displayName: me.displayName ?? "", username: me.username } })
  useEffect(() => form.reset({ displayName: me.displayName ?? "", username: me.username }), [form, me.displayName, me.username])
  const save = useMutation({
    mutationFn: (v: z.infer<typeof details>) => api("/api/users/me", { method: "PATCH", json: v }),
    onSuccess: () => {
      invalidate("me", "users")
      toast.success("Profile saved")
    },
    onError,
  })
  return (
    <Card>
      <CardHeader>
        <CardTitle>Your details</CardTitle>
        <CardDescription>The name shown in the app, and the username you sign in with.</CardDescription>
      </CardHeader>
      <CardContent className="flex max-w-sm flex-col gap-4">
        <TextField control={form.control} name="displayName" label="Display name" autoComplete="name" description="Leave empty to show your username" />
        <TextField control={form.control} name="username" label="Username" required autoComplete="username" />
        <Button className="self-start" disabled={save.isPending} onClick={form.handleSubmit((v) => save.mutate(v))}>
          <Save /> Save
        </Button>
      </CardContent>
    </Card>
  )
}

function ChangePassword() {
  const invalidate = useInvalidate()
  const form = useForm({ resolver: zodResolver(changePw), defaultValues: { currentPassword: "", newPassword: "", confirm: "" } })
  const save = useMutation({
    mutationFn: (v: z.infer<typeof changePw>) => api("/api/users/me/password", { method: "POST", json: { currentPassword: v.currentPassword, newPassword: v.newPassword } }),
    onSuccess: () => {
      invalidate("my-sessions")
      toast.success("Password changed. Other devices were signed out.")
      form.reset()
    },
    onError,
  })
  return (
    <Card>
      <CardHeader>
        <CardTitle>Change your password</CardTitle>
        <CardDescription>Signs you out everywhere else.</CardDescription>
      </CardHeader>
      <CardContent className="flex max-w-sm flex-col gap-4">
        <TextField control={form.control} name="currentPassword" label="Current password" required type="password" autoComplete="current-password" />
        <TextField control={form.control} name="newPassword" label="New password" required type="password" autoComplete="new-password" />
        <TextField control={form.control} name="confirm" label="Confirm new password" required type="password" autoComplete="new-password" />
        <Button className="self-start" disabled={save.isPending} onClick={form.handleSubmit((v) => save.mutate(v))}>
          Change password
        </Button>
      </CardContent>
    </Card>
  )
}

/** "Chrome on Windows", from what the browser said about itself when it signed in. */
function device(ua: string) {
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : null
  const system = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : null
  return { name: [browser, system].filter(Boolean).join(" · ") || null, phone: system === "Android" || system === "iOS" }
}

function Sessions() {
  const invalidate = useInvalidate()
  const q = useQuery({ queryKey: ["my-sessions"], queryFn: () => api<SessionRow[]>("/api/users/me/sessions") })
  const end = useMutation({
    mutationFn: (id?: number) => api(`/api/users/me/sessions${id === undefined ? "" : `/${id}`}`, { method: "DELETE" }),
    onSuccess: () => {
      invalidate("my-sessions")
      toast.success("Signed out")
    },
    onError,
  })
  const others = q.data?.filter((s) => !s.current).length ?? 0
  return (
    <Card>
      <CardHeader>
        <CardTitle>Where you're signed in</CardTitle>
        <CardDescription>End any sign-in you don't recognise, then change your password.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {q.isPending ? (
          <GatewayLoader className="py-6" />
        ) : (
          <ul className="max-h-96 divide-y overflow-y-auto rounded-xl border">
            {q.data?.map((s) => {
              const d = device(s.userAgent)
              const Icon = d.phone ? Smartphone : Laptop
              return (
                <li key={s.id} className="flex items-center gap-3 px-3 py-2.5">
                  <Icon aria-hidden className="size-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{d.name ?? "Unknown device"}</span>
                    <span className="block text-xs text-muted-foreground">Signed in {fmtTime(s.createdAt)}</span>
                  </span>
                  {s.current ? (
                    <Badge variant="secondary">This one</Badge>
                  ) : (
                    <Button variant="ghost" size="sm" disabled={end.isPending} onClick={() => end.mutate(s.id)}>
                      Sign out
                    </Button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {others > 0 && (
          <Button variant="outline" className="self-start" disabled={end.isPending} onClick={() => end.mutate(undefined)}>
            <LogOut /> Sign out everywhere else
          </Button>
        )}
      </CardContent>
    </Card>
  )
}

function Preferences() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Preferences</CardTitle>
        <CardDescription>Remembered in this browser.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col divide-y">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
          <div>
            <div className="text-sm font-medium">Theme</div>
            <div className="text-xs text-muted-foreground">Light, dark, or the same as your computer.</div>
          </div>
          <ThemeToggle />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3">
          <div>
            <div className="text-sm font-medium">Language</div>
            <div className="text-xs text-muted-foreground">The page reloads in the language you pick.</div>
          </div>
          <LanguagePicker className="w-40" />
        </div>
      </CardContent>
    </Card>
  )
}

export function ProfilePage() {
  const me = useQuery({ queryKey: ["me"], queryFn: () => api<Me>("/api/auth/me") })
  if (!me.data) return <GatewayLoader />
  // no account behind the request: signed in with ADMIN_TOKEN, or sign-in is switched off
  const account = !!getToken() && me.data.id > 0
  const name = me.data.displayName || me.data.username
  return (
    <>
      <PageHeader title="Profile" description="Your account, how it is protected, and how the app looks for you." />
      <Card className="mb-4">
        <CardContent className="flex flex-wrap items-center gap-x-6 gap-y-4">
          <div className="flex min-w-0 flex-1 basis-60 items-center gap-4">
            <UserAvatar name={name} className="size-16 text-xl ring-4" />
            <div className="min-w-0">
              <div className="truncate text-xl font-semibold">{name}</div>
              <div className="truncate text-sm text-muted-foreground">@{me.data.username}</div>
              <Badge variant="secondary" className="mt-1.5">
                {me.data.role === "viewer" ? "Viewer: read-only" : "Administrator"}
              </Badge>
            </div>
          </div>
          {/* the account at a glance */}
          {account && (
            <dl className="grid w-full grid-cols-2 gap-3 sm:w-auto sm:grid-cols-[auto_auto]">
              <div className="rounded-xl border bg-background/50 px-4 py-2.5">
                <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <ShieldCheck aria-hidden className="size-3.5" />
                  <span>Two-factor</span>
                </dt>
                <dd className={me.data.totpEnabled ? "mt-0.5 text-sm font-medium text-emerald-700 dark:text-emerald-400" : "mt-0.5 text-sm font-medium text-amber-700 dark:text-amber-400"}>{me.data.totpEnabled ? "On" : "Off"}</dd>
              </div>
              <div className="rounded-xl border bg-background/50 px-4 py-2.5">
                <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <CalendarDays aria-hidden className="size-3.5" />
                  <span>Member since</span>
                </dt>
                <dd className="mt-0.5 text-sm font-medium">{me.data.createdAt ? new Date(me.data.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "-"}</dd>
              </div>
            </dl>
          )}
        </CardContent>
      </Card>
      {account ? (
        <HashTabs
          tabs={[
            { id: "details", label: "Details", content: <Details me={me.data} /> },
            {
              id: "security",
              label: "Security",
              content: (
                <Stagger each className="grid gap-4">
                  <TwoFactorCard />
                  <ChangePassword />
                  <Sessions />
                </Stagger>
              ),
            },
            { id: "preferences", label: "Preferences", content: <Preferences /> },
          ]}
        />
      ) : (
        <Preferences />
      )}
    </>
  )
}
