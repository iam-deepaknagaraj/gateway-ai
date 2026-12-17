import { useMutation } from "@tanstack/react-query"
import { ArrowUpRight, CircleCheck, CircleDot, Copy, RefreshCw } from "lucide-react"
import { toast } from "sonner"
import { api, fmtTime, onError } from "@/lib/api"
import { copy } from "@/components/common"
import { Spinner } from "@/components/loader"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"

/** Where Gateway lives on the web: the landing page first, since it is the name people should remember. */
export const LINKS = {
  website: "https://gateway-ai.pages.dev",
  docs: "https://gateway-ai.pages.dev/docs/",
  versions: "https://gateway-ai.pages.dev/versions/",
  source: "https://github.com/iam-deepaknagaraj/gateway-ai",
  npm: "https://www.npmjs.com/package/gateway-ai",
  docker: "https://hub.docker.com/r/thedeepaknagaraj/gateway-ai",
}

type Update = { current: string; latest: string | null; newer: boolean; via: "docker" | "npm"; commands: string[]; checkedAt: string; error?: string }

/** The installed version, a button that asks npm for the newest one (only when pressed), and links. */
export function AboutCard() {
  const check = useMutation({
    mutationFn: () => api<Update>("/api/update/check", { method: "POST" }),
    onSuccess: (u) => {
      if (u.error) toast.error(`Could not check: ${u.error}`)
      else if (u.newer) toast.success(`Version ${u.latest} is available`)
      else toast.success("You are on the newest version")
    },
    onError,
  })
  const u = check.data
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          About Gateway <Badge variant="outline" className="font-mono">v{__APP_VERSION__}</Badge>
        </CardTitle>
        <CardDescription>
          Gateway never checks for updates on its own, so nothing leaves this computer unless you ask. Press the button to see whether a newer version has been published.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" disabled={check.isPending} onClick={() => check.mutate()}>
            {check.isPending ? <Spinner /> : <RefreshCw />} Check for updates
          </Button>
          {u && !u.error && (
            <span className="flex items-center gap-2 text-sm">
              {u.newer ? <CircleDot className="size-4 text-amber-500" aria-hidden /> : <CircleCheck className="size-4 text-emerald-500" aria-hidden />}
              {u.newer ? (
                <>
                  <b>Version {u.latest}</b> is available (you have {u.current})
                </>
              ) : (
                <>You are up to date ({u.current}). Checked {fmtTime(u.checkedAt)}.</>
              )}
            </span>
          )}
          {u?.error && <span className="text-sm text-destructive">Could not reach npm: {u.error}</span>}
        </div>

        {u?.newer && (
          <div className="space-y-2 rounded-xl border bg-muted/30 p-3">
            <p className="text-sm font-medium">{u.via === "docker" ? "Update the Docker container" : "Update with npm"}</p>
            <ol className="space-y-1.5">
              {u.commands.map((cmd) => (
                <li key={cmd} className="flex items-start gap-2">
                  <code className="min-w-0 flex-1 rounded-md bg-background px-2 py-1 text-xs break-all">{cmd}</code>
                  <Button size="icon-sm" variant="ghost" aria-label="Copy the command" onClick={() => copy(cmd, "Copied")}>
                    <Copy />
                  </Button>
                </li>
              ))}
            </ol>
            <p className="text-xs text-muted-foreground">Your data is kept outside the program, so updating keeps everything. Take a backup first if you like (Settings, Download backup).</p>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {[
            ["Website", LINKS.website],
            ["Docs", LINKS.docs],
            ["Versions", LINKS.versions],
            ["Source code", LINKS.source],
            ["npm", LINKS.npm],
            ["Docker Hub", LINKS.docker],
          ].map(([label, href]) => (
            <a key={label} href={href} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "outline", size: "sm" })}>
              {label} <ArrowUpRight />
            </a>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
