import { Stagger } from "@/components/motion"
import { Link } from "@tanstack/react-router"
import { ArrowRight } from "lucide-react"
import { useQuery } from "@tanstack/react-query"
import { HashTabs } from "@/components/hash-tabs"
import { UsersPanel } from "@/components/users-panel"
import { AuditCard } from "@/components/audit-card"
import { BackupCard } from "@/components/backup-card"
import { AboutCard } from "@/components/about-card"
import { SaverCard } from "@/components/saver-card"
import { SecurityCard } from "@/components/security-card"
import { api } from "@/lib/api"
import type { Me } from "@/lib/api-types"
import { useSettings } from "@/lib/queries"
import { PageHeader } from "@/components/common"
import { ReplayCard } from "@/components/replay"
import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

export function SettingsPage() {
  const s = useSettings().data
  const me = useQuery({ queryKey: ["me"], queryFn: () => api<Me>("/api/auth/me") })
  const isAdmin = me.data?.role === "admin"
  return (
    <>
      <PageHeader title="Settings" description="Who can sign in, backups, network access, activity log and server information." />
      <HashTabs
        tabs={[
          { id: "general", label: "General", content: (
          <Stagger each className="grid gap-4">
            <Card>
              <CardContent className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">Connect your apps</div>
                  <p className="text-sm text-muted-foreground">Ready-made setup for Cursor, Cline, Continue, Open WebUI, Aider, Python, Node and curl.</p>
                </div>
                <Link to="/connect" className={buttonVariants({ variant: "outline" })}>
                  Open <ArrowRight />
                </Link>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">Setup guide</div>
                  <p className="text-sm text-muted-foreground">The two steps from nothing to a working endpoint.</p>
                </div>
                <Link to="/setup" className={buttonVariants({ variant: "outline" })}>
                  Open <ArrowRight />
                </Link>
              </CardContent>
            </Card>

            {isAdmin && <SaverCard />}
            <AboutCard />
            {isAdmin && <ReplayCard />}
            {isAdmin && <BackupCard />}
            {isAdmin && <SecurityCard />}
            {isAdmin && <AuditCard />}

            <Card>
              <CardHeader>
                <CardTitle>Server</CardTitle>
              </CardHeader>
              <CardContent>
                <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-3 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-x-4 gap-y-2 text-sm">
                  <dt className="text-muted-foreground">Version</dt>
                  <dd>{s?.version ?? "-"}</dd>
                  <dt className="text-muted-foreground">Port</dt>
                  <dd>{s?.port ?? "-"}</dd>
                  <dt className="text-muted-foreground">Database</dt>
                  <dd className="font-mono text-xs break-all">PGlite at {s?.dataDir ?? "-"}</dd>
                  <dt className="text-muted-foreground">Encryption key from</dt>
                  <dd className="break-words">{s?.masterKeySource ?? "-"}</dd>
                  <dt className="text-muted-foreground">Admin login</dt>
                  <dd>{s ? (s.authDisabled ? <Badge variant="outline">Disabled (AUTH_DISABLED=1)</Badge> : <Badge variant="secondary">Enabled{s.adminProtected ? " + ADMIN_TOKEN" : ""}</Badge>) : "-"}</dd>
                  <dt className="text-muted-foreground">Log retention</dt>
                  <dd>{s ? (s.logRetentionDays > 0 ? `${s.logRetentionDays} days` : "Forever") : "-"}</dd>
                  <dt className="text-muted-foreground">Adapters</dt>
                  <dd className="flex flex-wrap gap-1">{s?.adapters.map((a) => <Badge key={a} variant="secondary">{a}</Badge>)}</dd>
                </dl>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Security notes</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm text-muted-foreground">
                <p>The admin UI needs a signed-in account (created on first run). By default the server listens on 127.0.0.1. To reach it from other machines set HOST and ADMIN_TOKEN: the server refuses to listen on a network address without a token, and the token is required to create the first account.</p>
                <p>Back up the encryption key together with the database. Without it, stored provider keys cannot be decrypted.</p>
              </CardContent>
            </Card>
          </Stagger>
          ) },
          { id: "users", label: "Users", content: <UsersPanel /> },
        ]}
      />
    </>
  )
}
