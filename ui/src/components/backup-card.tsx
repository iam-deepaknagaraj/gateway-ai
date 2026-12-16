import { tx } from "@/i18n"
import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Download, History, Upload } from "lucide-react"
import { toast } from "sonner"
import { API, api, authHeaders, fmtTime, onError } from "@/lib/api"
import { ConfirmDialog } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { FilePicker } from "@/components/ui/file-picker"

type Backups = { dir: string; keep: number; files: { name: string; size: number; createdAt: string }[] }
type Parsed = { app?: string; createdAt?: string; data?: Record<string, unknown[]> }

/** Save a file the server produced (needs the sign-in header, so a plain link won't do). */
async function download(path: string, filename: string) {
  const r = await fetch(`${API}${path}`, { headers: authHeaders() })
  if (!r.ok) throw new Error(tx("Download failed (HTTP {0})", [r.status]))
  const url = URL.createObjectURL(await r.blob())
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

/** Export / import of providers, accounts, routes and keys, plus the automatic daily copies. */
export function BackupCard() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ["backups"], queryFn: () => api<Backups>("/api/backups") })
  const [pending, setPending] = useState<{ name: string; body: Parsed } | null>(null)

  const now = useMutation({
    mutationFn: () => api<{ name: string }>("/api/backups", { method: "POST" }),
    onSuccess: (r) => {
      toast.success(`Saved ${r.name}`)
      void qc.invalidateQueries({ queryKey: ["backups"] })
    },
    onError,
  })
  const restore = useMutation({
    mutationFn: (body: Parsed) => api<{ restored: Record<string, number> }>("/api/restore", { method: "POST", json: body }),
    onSuccess: (r) => {
      toast.success(`Restored ${r.restored.providers} providers, ${r.restored.accounts} accounts, ${r.restored.routes} routes, ${r.restored.gatewayKeys} keys`)
      setPending(null)
      void qc.invalidateQueries() // everything on screen may have changed
    },
    onError: (e) => {
      onError(e)
      setPending(null)
    },
  })

  async function pick(files: File[]) {
    try {
      const body = JSON.parse(await files[0].text()) as Parsed
      if (body.app !== "ai-routes" || !body.data) throw new Error("That file is not a Gateway backup")
      setPending({ name: files[0].name, body })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not read that file")
    }
  }

  const counts = pending?.body.data
  return (
    <Card>
      <CardHeader>
        <CardTitle>Backup and restore</CardTitle>
        <CardDescription>Save your providers, accounts, models, routes and gateway keys to a file, and load them back later or on another computer. Logs are not included.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => download("/api/backup", `ai-routes-backup-${new Date().toISOString().slice(0, 10)}.json`).catch(onError)}>
            <Download /> Download backup
          </Button>
          <FilePicker variant="outline" accept=".json,application/json" onFiles={(f) => void pick(f)}>
            <Upload /> Restore from file…
          </FilePicker>
          <Button variant="outline" disabled={now.isPending} onClick={() => now.mutate()}>
            <History /> Save a copy on the server now
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          API keys are saved encrypted. To restore on another computer, also copy the encryption key (data/master.key, or your MASTER_KEY value), or the keys can't be read.
        </p>
        <div>
          <div className="mb-1 text-sm font-medium">Automatic daily copies</div>
          {list.data && list.data.keep > 0 ? (
            <p className="mb-2 text-xs text-muted-foreground">
              One a day, saved to <code>{list.data.dir}</code>, for the last {list.data.keep} days.
            </p>
          ) : (
            <p className="mb-2 text-xs text-muted-foreground">Turned off (BACKUP_KEEP=0).</p>
          )}
          {list.data?.files.length ? (
            <ul className="divide-y rounded-lg border text-sm">
              {list.data.files.map((f) => (
                <li key={f.name} className="flex items-center gap-3 px-3 py-1.5">
                  <span className="min-w-0 flex-1 truncate">{fmtTime(f.createdAt)}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">{kb(f.size)}</span>
                  <Button variant="ghost" size="icon-sm" aria-label={`Download ${f.name}`} title="Download" onClick={() => download(`/api/backups/${f.name}`, f.name).catch(onError)}>
                    <Download />
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">No copies yet. The first one is made a minute after the server starts.</p>
          )}
        </div>
      </CardContent>
      <ConfirmDialog
        open={!!pending}
        onOpenChange={(o) => !o && setPending(null)}
        title="Replace everything with this backup?"
        description={`${pending?.name ?? ""}${pending?.body.createdAt ? ` (made ${fmtTime(pending.body.createdAt)})` : ""} has ${counts?.providers?.length ?? 0} providers, ${counts?.accounts?.length ?? 0} accounts, ${counts?.routes?.length ?? 0} routes and ${counts?.gatewayKeys?.length ?? 0} gateway keys. Your current providers, accounts, routes and gateway keys will be replaced. If anything goes wrong nothing is changed. Tip: download a backup of the current setup first.`}
        confirmLabel="Replace"
        pending={restore.isPending}
        onConfirm={() => pending && restore.mutate(pending.body)}
      />
    </Card>
  )
}
