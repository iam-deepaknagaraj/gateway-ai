import { Compare } from "@/components/compare"
import { HashTabs } from "@/components/hash-tabs"
import { PromptLibrary } from "@/components/prompts"
import { motion } from "framer-motion"
import { EASE } from "@/lib/motion"
import { useEffect, useRef, useState } from "react"
import { Link } from "@tanstack/react-router"
import { toast } from "sonner"
import { History, Plus, SlidersHorizontal, Sparkles } from "lucide-react"
import { API, authHeaders, errorMessage } from "@/lib/api"
import { useModels } from "@/lib/queries"
import { modelKinds } from "@/lib/model-kinds"
import { extractSources, loadSessions, mergeSources, newSession, saveSessions, uid, type ChatMeta, type ChatMsg, type ChatSession, type ChatStep } from "@/lib/chat-store"
import { ChatHistory } from "@/components/chat/history"
import { Composer } from "@/components/chat/composer"
import { MessageView } from "@/components/chat/message"
import { SavedPrompts } from "@/components/chat/saved-prompts"
import { ModelPicker } from "@/components/chat/model-picker"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"

const SUGGESTIONS = ["Explain how a hash map works", "Write a Python function to merge two sorted lists", "Summarise the pros and cons of microservices", "Give me a 3-day itinerary for Tokyo"]

function ChatView() {
  const models = useModels()
  const [sessions, setSessions] = useState<ChatSession[]>(() => {
    const saved = loadSessions()
    return saved.length ? saved : [newSession()]
  })
  const [activeId, setActiveId] = useState(() => sessions[0].id)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [settings, setSettings] = useState(false)
  const [panel, setPanel] = useState(true) // the settings column on wide screens
  const [historyOpen, setHistoryOpen] = useState(false) // the history dialog on narrow screens
  const abort = useRef<AbortController | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  const active = sessions.find((s) => s.id === activeId) ?? sessions[0]

  const busy = busyId === active.id
  const list = models.data ?? []

  // Remember conversations (not while a reply is streaming).
  useEffect(() => {
    if (!busyId) saveSessions(sessions)
  }, [sessions, busyId])

  // Start new chats on a sensible model: the last one used, else the first available.
  useEffect(() => {
    if (!list.length || active.model) return
    const last = sessions.find((s) => s.model && list.includes(s.model))?.model
    patch(active.id, { model: last ?? (list.includes("auto") ? "auto" : list[0]) })
  }, [list.length]) // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the newest text in view unless the reader scrolled up.
  const last = active.msgs[active.msgs.length - 1]
  useEffect(() => {
    if (stick.current) scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
  }, [active.msgs.length, last?.content])

  function patch(id: string, p: Partial<ChatSession>) {
    setSessions((cur) => cur.map((s) => (s.id === id ? { ...s, ...p } : s)))
  }
  const patchLast = (id: string, fn: (m: ChatMsg) => ChatMsg) =>
    setSessions((cur) => cur.map((s) => (s.id === id ? { ...s, msgs: [...s.msgs.slice(0, -1), fn(s.msgs[s.msgs.length - 1])], updatedAt: Date.now() } : s)))

  function startNew() {
    if (!active.msgs.length) return // already blank
    const blank = sessions.find((x) => !x.msgs.length)
    if (blank) return setActiveId(blank.id)
    const s = newSession(active.model)
    setSessions((cur) => [s, ...cur])
    setActiveId(s.id)
  }
  function openChat(id: string) {
    stick.current = true
    setActiveId(id)
    setHistoryOpen(false)
    requestAnimationFrame(() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight }))
  }
  function deleteChat(id: string) {
    if (busyId === id) abort.current?.abort()
    const rest = sessions.filter((x) => x.id !== id)
    const next = rest.length ? rest : [newSession(active.model)]
    setSessions(next)
    saveSessions(next)
    if (id === active.id) setActiveId(next[0].id)
  }
  /** Send the conversation so far plus a new user turn (or just regenerate the last reply). */
  async function run(sessionId: string, history: ChatMsg[]) {
    const sess = sessions.find((s) => s.id === sessionId)
    if (!sess?.model) return
    const ctl = new AbortController()
    abort.current = ctl
    setBusyId(sessionId)
    stick.current = true
    const started = Date.now()
    const meta: ChatMeta = { account: null, fallbacks: null, ms: 0 }
    try {
      // An image model: ask for a picture instead of a chat reply.
      const isImage = sess.model.includes("/") && modelKinds(sess.model.slice(sess.model.indexOf("/") + 1)).includes("image")
      if (isImage) {
        const prompt = [...history].reverse().find((m) => m.role === "user")?.content ?? ""
        patchLast(sessionId, (x) => ({ ...x, steps: [{ kind: "try", text: `Generating an image with ${sess.model}…` }] }))
        const r = await fetch(`${API}/api/playground/image`, { method: "POST", headers: { "content-type": "application/json", ...authHeaders() }, signal: ctl.signal, body: JSON.stringify({ model: sess.model, prompt, n: 1 }) })
        if (!r.ok) throw new Error(await errorMessage(r))
        const j = await r.json()
        const pics = (j.data ?? []).map((d: { url?: string; b64_json?: string }) => d.url ?? (d.b64_json ? `data:image/png;base64,${d.b64_json}` : "")).filter(Boolean)
        if (!pics.length) throw new Error("The provider returned no image")
        const dec = (k: string) => decodeURIComponent(r.headers.get(k) ?? "")
        Object.assign(meta, { provider: dec("x-ai-routes-provider"), model: dec("x-ai-routes-model"), asked: sess.model, ms: Date.now() - started, fallbacks: "0", noTokens: true })
        patchLast(sessionId, (x) => ({ ...x, content: pics.map((u: string, i: number) => `![Generated image ${i + 1}](${u})`).join("\n\n"), meta: { ...meta } }))
        return
      }
      const t = sess.temp.trim() === "" ? undefined : Number(sess.temp)
      const r = await fetch(`${API}/api/playground/chat?progress=1`, {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders() },
        signal: ctl.signal,
        body: JSON.stringify({
          model: sess.model,
          stream: sess.stream,
          ...(sess.stream ? { stream_options: { include_usage: true } } : {}), // so streamed replies report their token use
          temperature: t,
          messages: [
            ...(sess.system.trim() ? [{ role: "system", content: sess.system }] : []),
            ...history.map((m) => ({
              role: m.role,
              content: m.images?.length ? [{ type: "text", text: m.content || "What is in these images?" }, ...m.images.map((url) => ({ type: "image_url", image_url: { url } }))] : m.content,
            })),
          ],
        }),
      })
      if (!r.ok || !r.body) throw new Error(await errorMessage(r))

      // The reply is an event stream: first what the gateway is doing (steps), then the model's answer, sources and token use.
      const step = (st: ChatStep) => patchLast(sessionId, (x) => ({ ...x, steps: [...(x.steps ?? []), st] }))
      const reader = r.body.getReader()
      const dec = new TextDecoder()
      let buf = ""
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        let i: number
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim()
          buf = buf.slice(i + 1)
          if (!line.startsWith("data:") || line.slice(5).trim() === "[DONE]") continue
          const j = JSON.parse(line.slice(5))
          const ev = j.ai_routes
          if (ev) {
            if (ev.type === "plan") step({ kind: "plan", text: `Routing "${ev.requested}": ${ev.count} model${ev.count === 1 ? "" : "s"} to try${ev.vision ? ", image attached so vision models go first" : ""}` })
            else if (ev.type === "try") step({ kind: "try", provider: ev.provider, text: `${ev.attempt > 1 ? "Trying next: " : "Trying "}${ev.provider} · ${ev.model}` })
            else if (ev.type === "fail") step({ kind: "fail", provider: ev.provider, text: `${ev.provider} · ${ev.model} failed (HTTP ${ev.status}${ev.message ? `: ${ev.message}` : ""})${ev.more ? ". Switching to the next model" : ""}` })
            else if (ev.type === "answer") {
              step({ kind: "answer", provider: ev.provider, text: `Answering with ${ev.provider} · ${ev.model} (account "${ev.account}")` })
              Object.assign(meta, { provider: ev.provider, model: ev.model, account: String(ev.accountId), accountLabel: ev.account, requestId: ev.requestId, fallbacks: String(ev.attempt - 1), asked: sess.model })
            } else if (ev.type === "error") throw new Error(ev.message ?? "request failed")
            continue
          }
          if (j.error) throw new Error(j.error.message ?? "stream error")
          const ch = j.choices?.[0]
          const whole = ch?.message?.content // a non-streamed answer arrives in one piece
          const delta = ch?.delta?.content
          const think = ch?.delta?.reasoning_content ?? ch?.delta?.reasoning ?? ch?.message?.reasoning_content ?? ch?.message?.reasoning
          const found = extractSources(j)
          if (typeof whole === "string") patchLast(sessionId, (x) => ({ ...x, content: whole }))
          else if (delta) patchLast(sessionId, (x) => ({ ...x, content: x.content + delta }))
          if (typeof think === "string" && think) patchLast(sessionId, (x) => ({ ...x, thinking: ch?.message ? think : (x.thinking ?? "") + think }))
          if (found.length) patchLast(sessionId, (x) => ({ ...x, sources: mergeSources(x.sources, found) }))
          if (j.usage) Object.assign(meta, { tokens: `${j.usage.prompt_tokens} in / ${j.usage.completion_tokens} out`, tokensIn: j.usage.prompt_tokens, tokensOut: j.usage.completion_tokens })
        }
      }
      meta.ms = Date.now() - started
      patchLast(sessionId, (x) => ({ ...x, meta }))
    } catch (e) {
      if ((e as Error).name === "AbortError") patchLast(sessionId, (x) => ({ ...x, content: x.content || "(stopped)" }))
      else {
        patchLast(sessionId, (x) => ({ ...x, content: e instanceof Error ? e.message : String(e), error: true }))
        toast.error("Request failed")
      }
    } finally {
      setBusyId(null)
      abort.current = null
    }
  }

  function send(text: string, images: string[]) {
    if (!active.model || busyId) return
    const user: ChatMsg = { id: uid(), role: "user", content: text, images: images.length ? images : undefined }
    const history = [...active.msgs, user]
    patch(active.id, {
      msgs: [...history, { id: uid(), role: "assistant", content: "" }],
      title: active.msgs.length ? active.title : (text || "Image chat").slice(0, 48),
      updatedAt: Date.now(),
    })
    void run(active.id, history)
  }
  function regenerate() {
    if (busyId) return
    const msgs = active.msgs.slice(0, -1) // drop the last assistant reply
    if (!msgs.length || msgs[msgs.length - 1].role !== "user") return
    patch(active.id, { msgs: [...msgs, { id: uid(), role: "assistant", content: "" }] })
    void run(active.id, msgs)
  }

  const empty = active.msgs.length === 0
  const noModels = models.data?.length === 0

  const settingsFields = (id: string) => (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${id}-system`}>System prompt</Label>
              <Textarea id={`${id}-system`} rows={4} value={active.system} onChange={(e) => patch(active.id, { system: e.target.value })} placeholder="Optional: how the assistant should behave" />
              <SavedPrompts current={active.system} onPick={(text) => patch(active.id, { system: text })} />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${id}-temp`}>Temperature</Label>
              <Input id={`${id}-temp`} inputMode="decimal" value={active.temp} onChange={(e) => patch(active.id, { temp: e.target.value })} placeholder="default" />
              <p className="text-xs text-muted-foreground">0 to 2 (Anthropic caps at 1). Leave empty for the model's default.</p>
            </div>
            <div className="flex items-center justify-between">
              <Label htmlFor={`${id}-stream`}>Stream response</Label>
              <Switch id={`${id}-stream`} checked={active.stream} onCheckedChange={(v) => patch(active.id, { stream: v })} />
            </div>
          </div>
  )

  return (
    <div className="flex h-[calc(100svh-8.5rem)] sm:h-[calc(100svh-9.5rem)] lg:h-[calc(100svh-7rem)] min-h-[30rem] border bg-card">
      <aside className="hidden w-60 shrink-0 flex-col border-r md:flex" aria-label="Chat history">
        <div className="flex min-h-12 items-center border-b px-3 font-semibold">History</div>
        <ChatHistory sessions={sessions} activeId={active.id} onOpen={openChat} onDelete={deleteChat} />
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex min-h-12 items-center justify-between gap-2 border-b px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <Button variant="ghost" size="icon" className="md:hidden" aria-label="Chat history" onClick={() => setHistoryOpen(true)}>
              <History />
            </Button>
            <span className="text-xs text-muted-foreground max-sm:hidden">Model</span>
            <ModelPicker models={list} value={active.model} onChange={(m) => patch(active.id, { model: m })} />
          </div>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="sm" aria-label="New chat" onClick={startNew} disabled={empty}>
              <Plus /> New chat
            </Button>
            <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Chat settings" onClick={() => setSettings(true)}>
              <SlidersHorizontal />
            </Button>
            <Button variant="ghost" size="sm" className="hidden lg:inline-flex" aria-pressed={panel} onClick={() => setPanel(!panel)}>
              <SlidersHorizontal /> {panel ? "Hide settings" : "Settings"}
            </Button>
          </div>
        </header>

        <div
          ref={scroller}
          className="flex-1 overflow-y-auto"
          onScroll={(e) => {
            const el = e.currentTarget
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
          }}
          aria-live="polite"
        >
          {empty ? (
            <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center gap-6 px-4 text-center">
              <div className="flex size-12 items-center justify-center border bg-background">
                <Sparkles className="size-5" />
              </div>
              <div>
                <h2 className="text-2xl font-semibold tracking-tight">{noModels ? "No models yet" : "What can I help with?"}</h2>
                <p className="mt-1 text-sm text-muted-foreground">{noModels ? "Add a key and its models show up here." : "Pick a model above, then type or start with one of these."}</p>
              </div>
              {noModels ? (
                <Link to="/keys" className={cn(buttonVariants({ variant: "outline" }))}>
                  Add a key
                </Link>
              ) : (
                <div className="grid w-full border-t border-l sm:grid-cols-2">
                  {SUGGESTIONS.map((s) => (
                    <Button key={s} variant="ghost" className="h-auto justify-start border-0 border-r border-b border-border px-3 py-3 text-left font-normal whitespace-normal" disabled={!active.model} onClick={() => send(s, [])}>
                      {s}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6">
              {active.msgs.map((m, i) => (
                <motion.div key={m.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE }}>
                  <MessageView msg={m} streaming={busy && i === active.msgs.length - 1} canRegenerate={!busyId && i === active.msgs.length - 1 && m.role === "assistant"} onRegenerate={regenerate} />
                </motion.div>
              ))}
            </div>
          )}
        </div>

        <div className="border-t">
        <div className="mx-auto w-full max-w-3xl px-3 py-3">
          <Composer disabled={!active.model || (!!busyId && !busy)} busy={busy} onSend={send} onStop={() => abort.current?.abort()} placeholder={active.model ? "Message the gateway" : "Choose a model first"} />
          <p className="pt-1.5 text-center text-xs text-muted-foreground">Answered by the best model that works right now, with fallback. Replies can be wrong; check anything important.</p>
        </div>
        </div>
      </section>

      {panel && (
        <aside className="hidden w-72 shrink-0 flex-col gap-4 overflow-y-auto border-l p-4 lg:flex xl:w-80" aria-label="Chat settings">
          <div>
            <div className="font-semibold">Chat settings</div>
            <p className="text-xs text-muted-foreground">Applies to this conversation.</p>
          </div>
          {settingsFields("pg-side")}
        </aside>
      )}

      <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
        <DialogContent className="flex max-h-[80svh] flex-col">
          <DialogHeader icon={<History />}>
            <DialogTitle>Chat history</DialogTitle>
            <DialogDescription>Open an earlier conversation.</DialogDescription>
          </DialogHeader>
          <div className="flex h-[55svh] flex-col border">
            <ChatHistory sessions={sessions} activeId={active.id} onOpen={openChat} onDelete={deleteChat} />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={settings} onOpenChange={setSettings}>
        <DialogContent>
          <DialogHeader icon={<SlidersHorizontal />}>
            <DialogTitle>Chat settings</DialogTitle>
            <DialogDescription>Applies to this conversation.</DialogDescription>
          </DialogHeader>
          {settingsFields("pg-dialog")}
          <DialogFooter>
            <Button onClick={() => setSettings(false)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </div>
  )
}

/** Try your models: chat with auto or pick one, and see which model answered, how long it took and any fallbacks. */
export function PlaygroundPage() {
  return (
    <>
      <h1 className="sr-only">Playground</h1>
      <HashTabs
        tabs={[
          { id: "chat", label: "Chat", content: <ChatView /> },
          { id: "compare", label: "Compare", content: <Compare /> },
          { id: "prompts", label: "Prompts", content: <PromptLibrary /> },
        ]}
      />
    </>
  )
}
