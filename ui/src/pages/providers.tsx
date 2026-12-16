import { tx } from "@/i18n"
import { SectionTabs } from "@/components/section-tabs"
import { Stagger } from "@/components/motion"
import { useState } from "react"
import { useMutation } from "@tanstack/react-query"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { toast } from "sonner"
import { Link } from "@tanstack/react-router"
import { Brain, ExternalLink, Eye, Flame, Gift, Image as ImageIcon, KeyRound, LayoutGrid, LockOpen, Search, Sparkles, Type, Video, X, Plug } from "lucide-react"
import { api, onError } from "@/lib/api"
import type { Preset, PresetCategory, Provider } from "@/lib/api-types"
import { useAccounts, useInvalidate, usePresets, useProviders } from "@/lib/queries"
import { ConnectDialog } from "@/components/connect-dialog"
import { CheckAllButton, ConnectedList } from "@/pages/accounts"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { PageHeader } from "@/components/common"
import { SelectField, TextField } from "@/components/form-fields"
import { authBadge } from "@/components/auth-picker"
import { ProviderLogo } from "@/components/provider-logo"
import { Input } from "@/components/ui/input"
import { FieldGroup } from "@/components/ui/field"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"

const CATEGORIES: { id: PresetCategory; label: string; hint: string }[] = [
  { id: "frontier", label: "Model makers", hint: "First-party APIs from the labs that train the models" },
  { id: "inference", label: "Inference hosts", hint: "Fast or cheap hosting for open-weight models" },
  { id: "aggregator", label: "Aggregators", hint: "One key, many upstream providers" },
  { id: "local", label: "On your computer (open source)", hint: "Free, private, no key. Install the app, start its server, then add it here. In Docker, change localhost to host.docker.internal" },
  { id: "keyless", label: "Online, no authentication", hint: "Hosted public endpoints that work without an account or key. Strict free limits; prompts may be logged, so avoid confidential data" },
]
const TABS = [
  { value: "all", label: "All", icon: LayoutGrid },
  { value: "popular", label: "Popular", icon: Flame },
  { value: "latest", label: "Latest", icon: Sparkles },
  { value: "none", label: "No auth", icon: LockOpen },
  { value: "free", label: "Free tier", icon: Gift },
]
const KINDS = [
  { value: "any", label: "Any", icon: null },
  { value: "text", label: "Text", icon: Type },
  { value: "reasoning", label: "Reasoning", icon: Brain },
  { value: "vision", label: "Vision", icon: Eye },
  { value: "image", label: "Images", icon: ImageIcon },
  { value: "video", label: "Video", icon: Video },
]
const LATEST_SINCE = "2026-11-15"

const schema = z.object({
  name: z.string().min(1, "Name is required"),
  baseUrl: z.url("Enter a full URL, e.g. https://api.example.com/v1"),
  type: z.string().min(1),
})

function Chip({ active, onClick, icon: Icon, label, count, small }: { active: boolean; onClick: () => void; icon?: React.ComponentType<{ className?: string }> | null; label: string; count: number; small?: boolean }) {
  return (
    <Button type="button" variant={active ? "default" : "outline"} size={small ? "sm" : "default"} aria-pressed={active} onClick={onClick} className={cn("rounded-full", small ? "px-2.5" : "px-3", !active && count === 0 && "opacity-50")}>
      {Icon && <Icon />}
      {label}
      <span className={cn("rounded-full px-1.5 text-[11px] leading-4 tabular-nums", active ? "bg-primary-foreground/20" : "bg-muted text-muted-foreground")}>{count}</span>
    </Button>
  )
}

/** Presets whose URL holds the user's own IDs (e.g. Cloudflare account + gateway): ask for them, then add. */
function PresetParamsDialog({ preset, onClose, onAdded }: { preset: Preset; onClose: () => void; onAdded: (p: Provider) => void }) {
  const invalidate = useInvalidate()
  const params = preset.params ?? []
  const schema = z.object({
    name: z.string().min(1, "Name is required"),
    ...Object.fromEntries(params.map((f) => [f.key, z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/, tx("Enter your {0} (letters, digits, - and _)", [f.label.toLowerCase()]))])),
  })
  const form = useForm<Record<string, string>>({ resolver: zodResolver(schema) as never, defaultValues: { name: preset.name, ...Object.fromEntries(params.map((f) => [f.key, ""])) } })
  const add = useMutation({
    mutationFn: (v: Record<string, string>) => {
      const { name, ...rest } = v
      return api<Provider>("/api/providers", { method: "POST", json: { preset: preset.id, name, params: rest } })
    },
    onSuccess: (p) => {
      invalidate("providers")
      toast.success(`${p.name} added`)
      onClose()
      onAdded(p)
    },
    onError,
  })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader icon={<Plug />}>
          <DialogTitle>Add {preset.name}</DialogTitle>
          <DialogDescription>
            Your URL is built from these IDs. Find them in the Cloudflare dashboard under AI, then AI Gateway. On the account, use a Cloudflare API token (with Unified Billing or stored provider keys), or a provider's own key.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <TextField control={form.control} name="name" label="Name" required description="Used in model names, e.g. Name/openai/gpt-4o-mini" />
          {params.map((f) => (
            <TextField key={f.key} control={form.control} name={f.key} label={f.label} required placeholder={f.placeholder} autoComplete="off" />
          ))}
        </FieldGroup>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={add.isPending} onClick={form.handleSubmit((v) => add.mutate(v))}>
            Add provider
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function CustomProviderDialog({ open, onOpenChange, onAdded }: { open: boolean; onOpenChange: (o: boolean) => void; onAdded: (p: Provider) => void }) {
  const invalidate = useInvalidate()
  const form = useForm({ resolver: zodResolver(schema), defaultValues: { name: "", baseUrl: "", type: "openai-compat" } })
  const add = useMutation({
    mutationFn: (v: z.infer<typeof schema>) => api<Provider>("/api/providers", { method: "POST", json: v }),
    onSuccess: (p) => {
      invalidate("providers")
      toast.success("Provider added")
      form.reset()
      onOpenChange(false)
      onAdded(p)
    },
    onError,
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader icon={<Plug />}>
          <DialogTitle>Custom provider</DialogTitle>
          <DialogDescription>Any OpenAI-compatible endpoint, or Anthropic's native API.</DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <TextField control={form.control} name="name" label="Name" required placeholder="My provider" description="Used in model names, e.g. Name/model-id" />
          <TextField control={form.control} name="baseUrl" label="Base URL" required placeholder="https://api.example.com/v1" />
          <SelectField
            control={form.control}
            name="type"
            label="API style"
            options={[
              { value: "openai-compat", label: "OpenAI-compatible" },
              { value: "anthropic", label: "Anthropic (native)" },
              { value: "keyless", label: "Public endpoint (no authentication)" },
            ]}
          />
        </FieldGroup>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={add.isPending} onClick={form.handleSubmit((v) => add.mutate(v))}>
            Add provider
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ProvidersPage() {
  const invalidate = useInvalidate()
  const providers = useProviders()
  const accounts = useAccounts()
  const presets = usePresets()
  const [connecting, setConnecting] = useState<Provider | null>(null)
  const [chosen, setView] = useState<"connected" | "add" | null>(null)
  const view = chosen ?? (providers.data?.length ? "connected" : "add")
  const [custom, setCustom] = useState(false)
  const [askParams, setAskParams] = useState<Preset | null>(null)
  const [q, setQ] = useState("")
  const [tab, setTab] = useState("all")
  const [kind, setKind] = useState("any")

  const addPreset = useMutation({
    mutationFn: (preset: string) => api<Provider>("/api/providers", { method: "POST", json: { preset } }),
    onSuccess: (p) => {
      invalidate("providers")
      setConnecting(p)
    },
    onError,
  })
  const all = presets.data ?? []
  const inTab = (p: Preset, t: string) =>
    t === "all" || (t === "popular" && p.popular) || (t === "latest" && (p.added ?? "") >= LATEST_SINCE) || (t === "none" && !p.requiresKey) || (t === "free" && p.freeTier)
  const hasKind = (p: Preset, k: string) => k === "any" || (p.caps ?? ["text"]).includes(k)
  const needle = q.trim().toLowerCase()
  const matches = (p: Preset) => !needle || `${p.name} ${p.id} ${p.description ?? ""} ${p.note ?? ""}`.toLowerCase().includes(needle)
  const shown = all.filter((p) => inTab(p, tab) && hasKind(p, kind) && matches(p))
  const countTab = (t: string) => all.filter((p) => inTab(p, t) && hasKind(p, kind) && matches(p)).length
  const countKind = (k: string) => all.filter((p) => inTab(p, tab) && hasKind(p, k) && matches(p)).length
  const sorted = tab === "latest" ? [...shown].sort((a, b) => (b.added ?? "").localeCompare(a.added ?? "") || a.name.localeCompare(b.name)) : tab === "popular" ? [...shown].sort((a, b) => a.name.localeCompare(b.name)) : shown
  const flat = tab === "latest" || tab === "popular"
  const groups = flat ? [{ id: "flat" as const, label: tab === "latest" ? "Recently added" : "Most used", hint: tab === "latest" ? "Newest catalog entries first" : "The providers most people start with" }] : CATEGORIES

  const byName = new Map((providers.data ?? []).map((p) => [p.name.toLowerCase(), p]))
  const newCutoff = "2026-12-09"

  return (
    <>
      <SectionTabs section="providers" />
      <PageHeader title="Providers" description="Everything about your providers: connect one, see how your keys are doing, and test their models.">
        {accounts.data?.length ? <CheckAllButton /> : null}
        <Button variant="outline" onClick={() => setCustom(true)}>
          Custom provider
        </Button>
      </PageHeader>

      <Tabs value={view} onValueChange={(v) => setView(v as "connected" | "add")} className="mb-4">
        <TabsList>
          <TabsTrigger value="connected">
            Connected <span className="text-xs text-muted-foreground tabular-nums">{providers.data?.length ?? 0}</span>
          </TabsTrigger>
          <TabsTrigger value="add">Add a provider</TabsTrigger>
        </TabsList>
      </Tabs>

      {view === "connected" && <ConnectedList onConnect={setConnecting} onBrowse={() => setView("add")} />}

      {view === "add" && (
        <>
      <div className="mb-6 flex flex-col gap-3 border-b bg-background/90 pb-4 backdrop-blur lg:sticky lg:top-0 lg:z-20 lg:-mx-1 lg:px-1 lg:pt-1">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Search providers" placeholder={`Search ${all.length} providers by name or what they do`} className="h-11 rounded-xl pr-10 pl-10 text-base" value={q} onChange={(e) => setQ(e.target.value)} />
          {q && (
            <Button variant="ghost" size="icon-sm" className="absolute top-1/2 right-2 -translate-y-1/2" aria-label="Clear search" onClick={() => setQ("")}>
              <X />
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {TABS.map((t) => (
            <Chip key={t.value} active={tab === t.value} onClick={() => setTab(t.value)} icon={t.icon} label={t.label} count={countTab(t.value)} />
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">Offers</span>
          {KINDS.map((k) => (
            <Chip key={k.value} small active={kind === k.value} onClick={() => setKind(k.value)} icon={k.icon} label={k.label} count={countKind(k.value)} />
          ))}
          <span className="ml-auto flex items-center gap-3 text-sm text-muted-foreground">
            <span className="tabular-nums">
              {shown.length} provider{shown.length === 1 ? "" : "s"}
            </span>
            {(tab !== "all" || kind !== "any" || q) && (
              <Button variant="ghost" size="sm" onClick={() => { setTab("all"); setKind("any"); setQ("") }}>
                <X /> Clear filters
              </Button>
            )}
          </span>
        </div>
        {(kind === "image" || kind === "video") && (
          <p className="text-xs text-muted-foreground">These providers offer {kind === "image" ? "image" : "video"} models. Gateway currently routes chat and text requests only, so use them for their text models here.</p>
        )}
      </div>

      <div className="mb-8 flex flex-col gap-6">
        {shown.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No providers match. Try another tab or use Custom provider for any OpenAI-compatible endpoint.</p>}
        {groups.map((cat) => {
          const items = flat ? sorted : shown.filter((p) => p.category === cat.id)
          if (!items.length) return null
          return (
            <section key={cat.id}>
              <h3 className="text-sm font-medium">{cat.label}</h3>
              <p className="mb-2 text-xs text-muted-foreground">{cat.hint}</p>
              <Stagger each className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {items.map((p) => {
                  const mine = byName.get(p.name.toLowerCase())
                  const extra = (p.caps ?? []).filter((c) => c !== "text")
                  return (
                    <Card key={p.id} size="sm">
                      <CardHeader>
                        <div className="flex items-center gap-3">
                          <ProviderLogo id={p.id} name={p.name} />
                          <div className="min-w-0">
                            <CardTitle className="truncate">{p.name}</CardTitle>
                            <div className="mt-1 flex flex-wrap gap-1">
                              <Badge variant={p.requiresKey ? "outline" : "secondary"}>{authBadge(p.auth, p.requiresKey)}</Badge>
                              {p.freeTier && <Badge variant="secondary">Free tier</Badge>}
                              {(p.added ?? "") >= newCutoff && <Badge>New</Badge>}
                            </div>
                          </div>
                        </div>
                        <CardDescription className="min-h-16 text-xs leading-relaxed">{p.description ?? p.note ?? p.baseUrl}</CardDescription>
                        {extra.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {extra.map((c) => (
                              <Badge key={c} variant="outline" className="text-[10px] capitalize">
                                {c === "image" ? "images" : c}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </CardHeader>
                      <CardContent className="flex flex-wrap items-center gap-2">
                        {mine && !p.params ? (
                          <Link to="/providers/$id" params={{ id: String(mine.id) }} className={buttonVariants({ size: "sm", variant: "secondary" })}>
                            Manage
                          </Link>
                        ) : (
                          <Button size="sm" variant="outline" disabled={addPreset.isPending} onClick={() => (p.params ? setAskParams(p) : addPreset.mutate(p.id))}>
                            Add
                          </Button>
                        )}
                        {p.website && (
                          <a href={p.website} target="_blank" rel="noreferrer noopener" className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }))} aria-label={`${p.name} website`} title="Website">
                            <ExternalLink />
                          </a>
                        )}
                        {p.keyUrl && p.requiresKey && (
                          <a href={p.keyUrl} target="_blank" rel="noreferrer noopener" className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }))} aria-label={`Get a ${p.name} API key`} title="Get an API key">
                            <KeyRound />
                          </a>
                        )}
                      </CardContent>
                    </Card>
                  )
                })}
              </Stagger>
            </section>
          )
        })}
      </div>

        </>
      )}

      {connecting && <ConnectDialog provider={connecting} onClose={() => { setConnecting(null); setView("connected") }} />}
      <CustomProviderDialog open={custom} onOpenChange={setCustom} onAdded={setConnecting} />
      {askParams && <PresetParamsDialog preset={askParams} onClose={() => setAskParams(null)} onAdded={setConnecting} />}
    </>
  )
}
