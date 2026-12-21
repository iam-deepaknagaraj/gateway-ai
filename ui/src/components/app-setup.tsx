import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Spinner } from "@/components/loader"
import { t, tx } from "@/i18n"
import { useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { toast } from "sonner"
import { CircleCheck, CircleX, Copy, Download, ExternalLink, FlaskConical, Plus, TriangleAlert, Search } from "lucide-react"
import { BASE_ORIGIN, api, onError } from "@/lib/api"
import { useInvalidate } from "@/lib/queries"
import { copy } from "@/components/common"
import { SearchPicker } from "@/components/search-picker"
import { useModelOptions } from "@/lib/model-options"
import { ToolLogo } from "@/components/tool-logo"
import { CHECKED, META, TOOLS, type Block, type Vars, type Way } from "@/components/app-guides"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { cn } from "@/lib/utils"

const GROUPS = ["Editors", "Extensions", "Command line", "Code & apps", "Any tool"] as const

/** Tools whose settings are a file the setup script can edit. */
const SCRIPTED = ["continue", "claude-code", "codex", "aider", "opencode", "copilot", "zed", "goose", "qwen-code", "crush"]

/** The whole setup as one line to paste into a terminal on the computer running Gateway. */
function setupCommand(script: string, tool: string, v: Vars) {
  const url = v.origin === "http://localhost:3000" ? "" : ` --url "${v.origin}"`
  const sizes = tool === "copilot" || tool === "zed" ? `${v.ctx === 128000 ? "" : ` --context ${v.ctx}`}${v.out === 8192 ? "" : ` --reply ${v.out}`}` : ""
  return `node "${script}" ${tool} --key ${v.key} --model "${v.models.join(",")}"${url}${sizes}`
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }))
  const a = document.createElement("a")
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

function CodeBlock({ b }: { b: Block }) {
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium">
          {b.label}
          {b.where && <span className="ml-2 text-xs font-normal text-muted-foreground">{b.where}</span>}
        </div>
        <div className="flex gap-1.5">
          {b.file && (
            <Button size="xs" variant="outline" onClick={() => download(b.file!, b.code)}>
              <Download /> Download
            </Button>
          )}
          <Button size="xs" variant="outline" onClick={() => copy(b.code, "Copied")}>
            <Copy /> Copy
          </Button>
        </div>
      </div>
      <pre className="overflow-x-auto rounded-lg bg-muted p-3 text-xs leading-relaxed">{b.code}</pre>
    </div>
  )
}

/** Setup for editors, agents, SDKs and chat apps: pick yours and copy the exact config. */
export function AppSetup() {
  const invalidate = useInvalidate()
  const [origin, setOrigin] = useState(BASE_ORIGIN)
  const [key, setKey] = useState("")
  const [picked, setPicked] = useState<string[]>([])
  const [ctx, setCtx] = useState("128000")
  const [out, setOut] = useState("8192")
  const [toolId, setToolId] = useState<string | null>(null)
  const [find, setFind] = useState("")
  const [group, setGroup] = useState<string>("All")
  const [wayId, setWayId] = useState("") // which way of setting up is open; "" is the first
  const [advanced, setAdvanced] = useState(false)
  const [check, setCheck] = useState<{ ok: boolean; text: string } | null>(null)

  const options = useModelOptions()
  const chosenModels = picked.length ? picked : [options.find((o) => o.value === "auto")?.value || options[0]?.value || "auto"]
  const chosen = chosenModels[0]
  const toggle = (m: string) => setPicked(chosenModels.includes(m) ? (chosenModels.length > 1 ? chosenModels.filter((x) => x !== m) : chosenModels) : [...chosenModels, m])
  const cleanOrigin = origin.trim().replace(/\/+$/, "").replace(/\/v1$/, "") || BASE_ORIGIN
  const vars: Vars = { origin: cleanOrigin, base: `${cleanOrigin}/v1`, key: key.trim() || "ar-YOUR_GATEWAY_KEY", model: chosen, models: chosenModels, ctx: Number(ctx) || 128000, out: Number(out) || 8192 }
  const tool = TOOLS.find((t) => t.id === toolId) ?? null
  const needle = find.trim().toLowerCase()
  const shownTools = GROUPS.flatMap((g) => TOOLS.filter((t) => t.group === g)).filter((t) => (group === "All" || t.group === group) && (!needle || t.name.toLowerCase().includes(needle)))

  const script = useQuery({ queryKey: ["setup-script"], queryFn: () => api<{ path: string | null }>("/api/setup-script"), staleTime: Infinity })
  const command = script.data?.path && tool && SCRIPTED.includes(tool.id) ? setupCommand(script.data.path, tool.id, vars) : null
  const meta = tool ? META[tool.id] : undefined
  // every way of setting this tool up: the one-command script first when there is one, then the tool's own
  const ways: Way[] = !tool
    ? []
    : [
        ...(command
          ? [{ id: "auto", label: "Automatic", steps: [{ title: "Run one command", text: `${key.trim() ? "Run this" : "Press Create key first, then run this"} in a terminal on the computer where Gateway is installed. It adds the gateway to your ${tool.name} settings, keeps what is already there and saves a copy of the old file.`, blocks: () => [{ label: "Command", code: command }] }] }]
          : []),
        ...(tool.ways ?? [{ id: "manual", label: meta?.how === "Code" ? "Code" : "By hand", steps: tool.steps ?? [] }]),
      ]
  const way = ways.find((w) => w.id === wayId) ?? ways[0]

  const makeKey = useMutation({
    mutationFn: () =>
      api<{ key: string }>("/api/keys", {
        method: "POST",
        // limited to the models shown, so tools that list models show just those
        json: { name: `ide ${new Date().toISOString().slice(0, 10)}`, allowedModels: chosenModels },
      }),
    onSuccess: (r) => {
      setKey(r.key)
      invalidate("keys")
      toast.success("Key created and filled in. It is shown only here, so keep it.")
    },
    onError,
  })

  const test = useMutation({
    mutationFn: async () => {
      if (!key.trim()) throw new Error("Paste a gateway key first, or press Create a key.")
      // one small request per picked model, one after another so a free tier isn't hit all at once
      const lines: string[] = []
      let failed = 0
      for (const m of chosenModels) {
        const started = Date.now()
        const r = await fetch(`${vars.base}/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key.trim()}` }, body: JSON.stringify({ model: m, max_tokens: 64, messages: [{ role: "user", content: "Reply with the single word: ok" }] }) }).catch(() => {
          throw new Error("Could not reach that address from your browser. Check it is right, and that the server allows it (Settings, Network access).")
        })
        const prefix = chosenModels.length > 1 ? `${m}: ` : ""
        if (!r.ok) {
          failed++
          const body = await r.json().catch(() => null)
          lines.push(`${prefix}${body?.error?.message ?? `HTTP ${r.status}`}`)
          continue
        }
        const dec = (k: string) => decodeURIComponent(r.headers.get(k) ?? "")
        const who = dec("x-ai-routes-provider") ? tx("Answered by {0} · {1}", [dec("x-ai-routes-provider"), dec("x-ai-routes-model")]) : t("Answered")
        lines.push(`${prefix}${tx("Works. {0} in {1} ms.", [who, Date.now() - started])}`)
      }
      if (failed) throw new Error(lines.join("\n"))
      return lines.join("\n")
    },
    onSuccess: (text) => setCheck({ ok: true, text }),
    onError: (e) => setCheck({ ok: false, text: e instanceof Error ? e.message : String(e) }),
  })

  return (
    <>
      <section className="mb-6">
        <h2 className="mb-2 font-semibold">1. Get a gateway key</h2>
        <div className="space-y-4 border bg-card p-4">
          <div className="grid gap-4 md:grid-cols-[1fr_auto] md:items-end">
            <div className="space-y-1.5">
              <Label htmlFor="ide-key">Your gateway key</Label>
              <div className="flex gap-2">
                <Input id="ide-key" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Create one, or paste a key that starts with ar-" className="font-mono text-xs" autoComplete="off" />
                <Button disabled={makeKey.isPending} onClick={() => makeKey.mutate()}>
                  {makeKey.isPending ? <Spinner className="animate-spin" /> : <Plus />} Create key
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                It fills in every app below. Manage keys and limits under{" "}
                <Link to="/keys" hash="gateway" className="underline underline-offset-4">
                  Keys
                </Link>
                . Apps use the model name <span className="font-mono">{chosen}</span>.
              </p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setAdvanced(!advanced)} aria-expanded={advanced}>
              {advanced ? "Hide advanced" : "Advanced"}
            </Button>
          </div>
          {advanced && (
            <div className="space-y-4 border-t pt-4">
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="ide-origin">Server address</Label>
                  <Input id="ide-origin" value={origin} onChange={(e) => setOrigin(e.target.value)} className="font-mono text-xs" />
                  <p className="text-xs text-muted-foreground">Use a public address if the app runs somewhere else (some apps, like Cursor, can't reach localhost).</p>
                </div>
                <div className="space-y-1.5">
                  <Label>Model name</Label>
                  <SearchPicker options={options} value={chosen} values={chosenModels} onChange={toggle} title="Models" description="Pick one or several" ariaLabel="Models" />
                  <p className="text-xs text-muted-foreground">auto uses your ranked list. The first pick is the main one.</p>
                </div>
              </div>
              <div className="flex flex-wrap items-end gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="ide-ctx">Context window (tokens)</Label>
                  <Input id="ide-ctx" inputMode="numeric" value={ctx} onChange={(e) => setCtx(e.target.value)} className="w-36" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ide-out">Max reply (tokens)</Label>
                  <Input id="ide-out" inputMode="numeric" value={out} onChange={(e) => setOut(e.target.value)} className="w-36" />
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      <section>
        <h2 className="mb-2 font-semibold">2. Pick your app</h2>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search apps…" className="pl-9" aria-label="Search apps" />
          </div>
          <Tabs value={group} onValueChange={(v) => setGroup(String(v))} className="ml-auto max-w-full overflow-x-auto">
            <TabsList>
              {["All", ...GROUPS].map((g) => (
                <TabsTrigger key={g} value={g}>
                  {g}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
        {shownTools.length === 0 ? (
          <p className="border bg-card p-6 text-center text-sm text-muted-foreground">No app matches. "Any tool" works with anything that accepts a base URL and a key.</p>
        ) : (
          <ul className="grid grid-cols-1 border-t border-l bg-card sm:grid-cols-2 lg:grid-cols-4">
            {shownTools.map((t) => (
              <li key={t.id} className="border-r border-b">
                <Button variant="ghost" onClick={() => { setToolId(t.id); setWayId("") }} className="h-auto w-full justify-start gap-3 px-3 py-3 text-left font-normal">
                  <ToolLogo id={t.id} className="size-8" />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{t.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {META[t.id]?.how}
                      {META[t.id]?.badge && <span className="text-amber-700 dark:text-amber-400"> · {META[t.id].badge}</span>}
                    </span>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Dialog open={!!tool} onOpenChange={(o) => !o && setToolId(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
          {tool && (
            <>
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-3">
            <ToolLogo id={tool.id} className="size-10" />
            <span>Set up {tool.name}</span>
            {meta && <Badge variant="outline">{meta.how}</Badge>}
            {meta?.badge && <Badge variant="outline" className="border-amber-500/40 text-amber-700 dark:text-amber-400">{meta.badge}</Badge>}
            {tool.url && (
              <a href={tool.url} target="_blank" rel="noreferrer" className="ml-auto inline-flex min-h-6 items-center gap-1 text-xs font-normal text-muted-foreground underline-offset-4 hover:underline">
                Website <ExternalLink className="size-3" />
              </a>
            )}
          </DialogTitle>
          <DialogDescription>{tool.blurb}</DialogDescription>
          {meta && (
            <p className="text-xs text-muted-foreground">
              {meta.source === "docs" ? `Steps checked against the maker's documentation on ${CHECKED}.` : meta.source === "search" ? `Checked on ${CHECKED} from search results; the maker's page could not be opened.` : "Not checked against the maker's documentation."}
              {meta.docs && (
                <>
                  {" "}
                  <a href={meta.docs} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                    Official docs
                  </a>
                </>
              )}
            </p>
          )}
        </DialogHeader>
        <div className="space-y-5">
          {tool.needs && (
            <p className="text-sm">
              <span className="font-medium">You need:</span> <span className="text-muted-foreground">{tool.needs}</span>
            </p>
          )}
          {tool.caveat && (
            <p className="flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" /> {tool.caveat}
            </p>
          )}
          {chosenModels.length > 1 && tool.takes !== "all" && (
            <p className="rounded-lg bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
              {tool.name} takes one model at a time here, so these settings use <span className="font-mono text-foreground">{chosen}</span>. To switch, change the model name to {chosenModels.slice(1).join(", ")}.
            </p>
          )}
          {ways.length > 1 && (
            <Tabs value={way?.id} onValueChange={(v) => setWayId(String(v))}>
              <TabsList>
                {ways.map((w) => (
                  <TabsTrigger key={w.id} value={w.id}>
                    {w.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          )}
          <ol className="space-y-5">
            {way?.steps.map((st, n) => (
              <li key={`${way.id}-${st.title}`} className="flex gap-3">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">{n + 1}</span>
                <div className="min-w-0 flex-1 space-y-2.5">
                  <div>
                    <div className="font-medium">{st.title}</div>
                    {st.text && <p className="text-sm text-muted-foreground">{st.text}</p>}
                  </div>
                  {st.blocks?.(vars).map((b) => (
                    <CodeBlock key={b.label} b={b} />
                  ))}
                </div>
              </li>
            ))}
            <li className="flex gap-3">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-primary-foreground">
                <CircleCheck className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="font-medium">Check that it works</div>
                <p className="text-sm text-muted-foreground">{tool.verify}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" disabled={test.isPending} onClick={() => test.mutate()}>
                    {test.isPending ? <Spinner className="animate-spin" /> : <FlaskConical />} Test the gateway now
                  </Button>
                  <Link to="/analytics" hash="requests" className={buttonVariants({ size: "sm", variant: "outline" })}>
                    Open requests
                  </Link>
                </div>
                {check && (
                  <p className={cn("mt-2 flex items-center gap-1.5 text-sm whitespace-pre-line", check.ok ? "text-emerald-700 dark:text-emerald-400" : "text-destructive")}>
                    {check.ok ? <CircleCheck className="size-4" /> : <CircleX className="size-4" />} {check.text}
                  </p>
                )}
              </div>
            </li>
          </ol>
          {tool.trouble && (
            <div className="space-y-2 border-t pt-4">
              <div className="text-sm font-medium">If something goes wrong</div>
              {tool.trouble.map(([q, a]) => (
                <div key={q} className="rounded-lg bg-muted/50 px-3 py-2 text-sm">
                  <div className="font-medium">{q}</div>
                  <div className="text-muted-foreground">{a}</div>
                </div>
              ))}
            </div>
          )}
        </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
