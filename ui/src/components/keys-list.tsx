import { useState } from "react"
import { Link } from "@tanstack/react-router"
import { useMutation } from "@tanstack/react-query"
import { useForm, useWatch } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { toast } from "sonner"
import { Clock, Copy, Gauge, ListChecks, Pencil, Plug, Trash2, Wallet, X, CircleCheck, KeyRound } from "lucide-react"
import { api, fmtNum, fmtTime, fmtUsd, onError } from "@/lib/api"
import { useInvalidate, useKeys } from "@/lib/queries"
import type { GatewayKey } from "@/lib/api-types"
import { ConfirmDialog, copy, EmptyState } from "@/components/common"
import { TextField } from "@/components/form-fields"
import { SearchPicker } from "@/components/search-picker"
import { useModelOptions } from "@/lib/model-options"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Progress } from "@/components/ui/progress"

const num = (what: string, int = true) =>
  z
    .string()
    .trim()
    .refine((v) => v === "" || (Number.isFinite(Number(v)) && Number(v) > 0 && (!int || Number.isInteger(Number(v)))), `${what} must be a positive ${int ? "whole " : ""}number, or empty for no limit`)

const schema = z.object({
  name: z.string().min(1, "Give the key a name, e.g. the app that will use it"),
  rpm: num("Requests per minute"),
  dailyTokens: num("Daily tokens"),
  dailyBudgetUsd: num("Daily budget", false),
  allowedModels: z.string(),
  expiresAt: z.string().refine((v) => v === "" || !Number.isNaN(Date.parse(v)), "Use a date like 2027-01-31"),
})
type Form = z.infer<typeof schema>

const n = (v: string) => (v.trim() === "" ? null : Number(v))
const toBody = (v: Form) => ({
  name: v.name,
  rpm: n(v.rpm),
  dailyTokens: n(v.dailyTokens),
  dailyBudgetUsd: n(v.dailyBudgetUsd),
  allowedModels: v.allowedModels.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean),
  expiresAt: v.expiresAt ? new Date(`${v.expiresAt}T23:59:59`).toISOString() : null,
})

function KeyDialog({ editing, onClose }: { editing: GatewayKey | null; onClose: () => void }) {
  const invalidate = useInvalidate()
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null)
  const form = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: editing?.name ?? "",
      rpm: editing?.rpm?.toString() ?? "",
      dailyTokens: editing?.dailyTokens?.toString() ?? "",
      dailyBudgetUsd: editing?.dailyBudgetUsd?.toString() ?? "",
      allowedModels: editing?.allowedModels?.join("\n") ?? "",
      expiresAt: editing?.expiresAt ? editing.expiresAt.slice(0, 10) : "",
    },
  })
  const options = useModelOptions()
  const picked = useWatch({ control: form.control, name: "allowedModels" }).split("\n").filter(Boolean)
  const setPicked = (list: string[]) => form.setValue("allowedModels", list.join("\n"), { shouldDirty: true })
  const save = useMutation({
    mutationFn: (v: Form): Promise<{ name: string; key?: string }> => (editing ? api<{ name: string }>(`/api/keys/${editing.id}`, { method: "PATCH", json: toBody(v) }) : api<{ name: string; key: string }>("/api/keys", { method: "POST", json: toBody(v) })),
    onSuccess: (r) => {
      invalidate("keys")
      if (editing) {
        toast.success("Key updated")
        onClose()
      } else if (r.key) setCreated({ name: r.name, key: r.key })
    },
    onError,
  })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        {created ? (
          <>
            <DialogHeader icon={<CircleCheck />}>
              <DialogTitle>Key created: {created.name}</DialogTitle>
              <DialogDescription>Copy it now. For security only a hash is stored, so it can't be shown again.</DialogDescription>
            </DialogHeader>
            <div className="flex gap-2">
              <Input readOnly type="password" value={created.key} aria-label="New gateway key" className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
              <Button variant="outline" onClick={() => copy(created.key, "Key copied")}>
                <Copy /> Copy
              </Button>
            </div>
            <DialogFooter className="sm:justify-between">
              <Link to="/agents" className={buttonVariants({ variant: "outline" })} onClick={onClose}>
                <Plug /> How to use it
              </Link>
              <Button onClick={onClose}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader icon={<KeyRound />}>
              <DialogTitle>{editing ? `Edit ${editing.name}` : "New gateway key"}</DialogTitle>
              <DialogDescription>Clients send this key as the Bearer token. Every limit below is optional; leave a box empty for no limit.</DialogDescription>
            </DialogHeader>
            <TextField control={form.control} name="name" label="Name" required placeholder="my-editor" />
            <div className="grid gap-3 sm:grid-cols-3">
              <TextField control={form.control} name="rpm" label="Requests / minute" placeholder="no limit" inputMode="numeric" />
              <TextField control={form.control} name="dailyTokens" label="Tokens / day" placeholder="no limit" inputMode="numeric" />
              <TextField control={form.control} name="dailyBudgetUsd" label="Budget / day ($)" placeholder="no limit" inputMode="decimal" />
            </div>
            <div className="space-y-2">
              <Label>Models</Label>
              <SearchPicker
                options={options}
                value={picked[0] ?? ""}
                values={picked}
                onChange={(m) => setPicked(picked.includes(m) ? picked.filter((x) => x !== m) : [...picked, m])}
                title="Choose models or routes"
                placeholder="Choose a model or route"
                description="Tick one or several, then Done. Routes first, then every provider model"
                ariaLabel="Choose models"
              />
              {picked.length > 0 && (
                <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                  {picked.map((m) => (
                    <Badge key={m} variant="secondary" className="h-auto max-w-full gap-1 py-0.5 font-mono">
                      <span className="truncate">{m}</span>
                      <Button variant="ghost" size="icon-xs" aria-label={`Remove ${m}`} onClick={() => setPicked(picked.filter((x) => x !== m))}>
                        <X />
                      </Button>
                    </Badge>
                  ))}
                </div>
              )}
              <p className="text-xs text-muted-foreground">{picked.length ? "The key can use only what is shown here." : "Nothing chosen: the key can use every model, and its model list shows your routes."}</p>
            </div>
            <TextField control={form.control} name="expiresAt" label="Expires on" placeholder="2027-01-31" description="Optional. The key stops working at the end of that day." />
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button disabled={save.isPending} onClick={form.handleSubmit((v) => save.mutate(v))}>
                {editing ? "Save" : "Create key"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function Meter({ label, used, cap, fmt }: { label: string; used: number; cap: number; fmt: (n: number) => string }) {
  const pct = Math.min(100, (used / cap) * 100)
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
        <span>{label}</span>
        <span className={pct >= 100 ? "text-destructive" : ""}>
          {fmt(used)} / {fmt(cap)}
        </span>
      </div>
      <Progress value={pct} />
    </div>
  )
}

export function KeysList() {
  const invalidate = useInvalidate()
  const keys = useKeys()
  const [dialog, setDialog] = useState<{ editing: GatewayKey | null } | null>(null)
  const [del, setDel] = useState<GatewayKey | null>(null)
  const revoke = useMutation({
    mutationFn: (id: number) => api(`/api/keys/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      invalidate("keys")
      toast.success("Key revoked")
      setDel(null)
    },
    onError,
  })

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">Your apps use these to call the gateway. Give each app its own key to see its usage and cap it.</p>
        <Button onClick={() => setDialog({ editing: null })}>New key</Button>
      </div>
      {keys.data?.length === 0 ? (
        <EmptyState title="No gateway keys" hint="Create one, then point any OpenAI-compatible app at this gateway." />
      ) : (
        <div className="grid gap-3">
          {keys.data?.map((k) => {
            const expired = !!k.expiresAt && new Date(k.expiresAt).getTime() <= Date.now()
            return (
              <Card key={k.id} className={k.revokedAt ? "opacity-60" : ""}>
                <CardContent className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-semibold">{k.name}</span>
                    {k.revokedAt ? <Badge variant="outline">Revoked {fmtTime(k.revokedAt)}</Badge> : expired ? <Badge variant="destructive">Expired</Badge> : <Badge variant="secondary">Active</Badge>}
                    {k.rpm && (
                      <Badge variant="outline" className="gap-1">
                        <Gauge className="size-3" /> {k.rpm}/min
                      </Badge>
                    )}
                    {k.allowedModels?.length ? (
                      <Badge variant="outline" className="gap-1" title={k.allowedModels.join(", ")}>
                        <ListChecks className="size-3" /> {k.allowedModels.length} model rule{k.allowedModels.length === 1 ? "" : "s"}
                      </Badge>
                    ) : null}
                    {k.expiresAt && !expired && (
                      <Badge variant="outline" className="gap-1">
                        <Clock className="size-3" /> expires {new Date(k.expiresAt).toLocaleDateString()}
                      </Badge>
                    )}
                    <span className="ml-auto flex items-center gap-1">
                      {!k.revokedAt && (
                        <>
                          <Button variant="ghost" size="sm" onClick={() => setDialog({ editing: k })}>
                            <Pencil /> Limits
                          </Button>
                          <Button variant="ghost" size="icon" aria-label={`Revoke ${k.name}`} onClick={() => setDel(k)}>
                            <Trash2 />
                          </Button>
                        </>
                      )}
                    </span>
                  </div>
                  <div className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
                    <div>
                      <div className="text-xs text-muted-foreground">Requests (24h)</div>
                      <div className="font-semibold tabular-nums">{fmtNum(k.usage.requests)}</div>
                    </div>
                    <div>
                      <div className="text-xs text-muted-foreground">Tokens (24h)</div>
                      <div className="font-semibold tabular-nums">{fmtNum(k.usage.tokens)}</div>
                    </div>
                    <div>
                      <div className="text-xs text-muted-foreground">Estimated cost (24h)</div>
                      <div className="font-semibold tabular-nums">{fmtUsd(k.usage.cost)}</div>
                    </div>
                    <div>
                      <div className="text-xs text-muted-foreground">Last used</div>
                      <div className="font-semibold">{k.lastUsedAt ? fmtTime(k.lastUsedAt) : "never"}</div>
                    </div>
                  </div>
                  {(k.dailyTokens || k.dailyBudgetUsd) && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      {k.dailyTokens && <Meter label="Daily tokens" used={k.usage.tokens} cap={k.dailyTokens} fmt={fmtNum as (n: number) => string} />}
                      {k.dailyBudgetUsd && (
                        <Meter
                          label="Daily budget"
                          used={k.usage.cost}
                          cap={k.dailyBudgetUsd}
                          fmt={(v) => fmtUsd(v)}
                        />
                      )}
                    </div>
                  )}
                  {!k.revokedAt && !k.rpm && !k.dailyTokens && !k.dailyBudgetUsd && !k.allowedModels?.length && (
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Wallet className="size-3.5" /> No limits set. Use "Limits" to cap requests, tokens, spend or which models this key can use.
                    </p>
                  )}
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}
      {dialog && <KeyDialog editing={dialog.editing} onClose={() => setDialog(null)} />}
      <ConfirmDialog
        open={!!del}
        onOpenChange={(o) => !o && setDel(null)}
        title={`Revoke ${del?.name}?`}
        description="Apps using this key will immediately get 401 errors."
        confirmLabel="Revoke"
        pending={revoke.isPending}
        onConfirm={() => del && revoke.mutate(del.id)}
      />
    </>
  )
}
