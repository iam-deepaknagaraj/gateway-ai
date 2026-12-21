import { AlertsCard } from "@/components/alerts"
import { MaskingCard } from "@/components/masking-card"
import { Stagger } from "@/components/motion"
import { useQuery } from "@tanstack/react-query"
import { HashTabs } from "@/components/hash-tabs"
import { AccountPanel, SecurityPanel } from "@/pages/profile"
import { UsersPanel } from "@/components/users-panel"
import { AuditCard } from "@/components/audit-card"
import { BackupCard } from "@/components/backup-card"
import { AboutCard } from "@/components/about-card"
import { CatalogCard } from "@/components/catalog-card"
import { CompressionCard } from "@/components/compression-card"
import { QualityCard } from "@/components/quality-card"
import { RoutingCard } from "@/components/routing-card"
import { SaverCard } from "@/components/saver-card"
import { SecurityCard } from "@/components/security-card"
import { api } from "@/lib/api"
import type { Me } from "@/lib/api-types"
import { useSettings } from "@/lib/queries"
import { PageHeader } from "@/components/common"
import { ReplayCard } from "@/components/replay"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

export function SettingsPage() {
  const s = useSettings().data
  const me = useQuery({ queryKey: ["me"], queryFn: () => api<Me>("/api/auth/me") })
  const isAdmin = me.data?.role === "admin"
  return (
    <>
      <PageHeader title="Settings" description="How requests are routed, your data and backups, the server, and who can sign in." />
      <HashTabs
        tabs={[
          // the first two are the admin's; everyone else starts on Server
          ...(isAdmin
            ? [
                {
                  id: "general",
                  label: "Routing",
                  content: (
                    <Stagger each className="grid gap-4">
                      <AlertsCard />
                      <SaverCard />
                      <MaskingCard />
                      <RoutingCard />
                      <QualityCard />
                      <CompressionCard />
                      <CatalogCard />
                    </Stagger>
                  ),
                },
                {
                  id: "data",
                  label: "Data and history",
                  content: (
                    <Stagger each className="grid gap-4">
                      <BackupCard />
                      <ReplayCard />
                      <AuditCard />
                    </Stagger>
                  ),
                },
              ]
            : []),
          {
            id: "server",
            label: "Server",
            content: (
              <Stagger each className="grid gap-4">
                <AboutCard />
                {isAdmin && <SecurityCard />}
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
            ),
          },
          { id: "account", label: "Account", content: <AccountPanel /> },
          { id: "security", label: "Security", content: <SecurityPanel /> },
          { id: "users", label: "Users", content: <UsersPanel /> },
        ]}
      />
    </>
  )
}
