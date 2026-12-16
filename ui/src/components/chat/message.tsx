import { Spinner } from "@/components/loader"
import { Brain, Check, ChevronDown, CircleX, Copy, Globe, ImageIcon, RefreshCw, Route, Sparkles } from "lucide-react"
import { useState } from "react"
import { Markdown } from "@/components/chat/markdown"
import { Badge } from "@/components/ui/badge"
import { ProviderLogo } from "@/components/provider-logo"
import { Button } from "@/components/ui/button"
import type { ChatMsg, ChatSource, ChatStep } from "@/lib/chat-store"
import { cn } from "@/lib/utils"

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "")
  } catch {
    return url
  }
}

function StepIcon({ step, active }: { step: ChatStep; active: boolean }) {
  if (step.kind === "fail") return <CircleX className="size-3.5 shrink-0 text-destructive" />
  if (step.kind === "plan") return <Route className="size-3.5 shrink-0 text-muted-foreground" />
  if (active) return <Spinner className="size-3.5 shrink-0 animate-spin" />
  return <Check className="size-3.5 shrink-0 text-emerald-500" />
}

/** What the gateway is doing, step by step. While waiting the newest step is active. */
function Steps({ steps, live }: { steps: ChatStep[]; live: boolean }) {
  return (
    <ol className="space-y-1">
      {steps.map((st, i) => {
        const active = live && i === steps.length - 1 && st.kind !== "fail"
        return (
          <li key={i} className={cn("flex items-start gap-2 text-sm", active ? "text-foreground" : "text-muted-foreground", st.kind === "fail" && "text-destructive/90")}>
            <span className="mt-0.5">
              <StepIcon step={st} active={active} />
            </span>
            <span className={cn("min-w-0 break-words", active && "animate-pulse")}>{st.text}</span>
          </li>
        )
      })}
    </ol>
  )
}

/** The web pages an answer is based on, when the provider says (e.g. Perplexity, web-search models). Several can apply. */
function Sources({ sources }: { sources: ChatSource[] }) {
  const [all, setAll] = useState(false)
  const shown = all ? sources : sources.slice(0, 6)
  return (
    <div className="mt-3">
      <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Globe className="size-3.5" /> Sources ({sources.length})
      </div>
      <ol className="flex flex-wrap gap-2">
        {shown.map((src, i) => (
          <li key={src.url} className="min-w-0 max-w-full sm:max-w-[16rem]">
            <a href={src.url} target="_blank" rel="noopener noreferrer" className="flex h-full min-w-0 flex-col gap-0.5 rounded-lg border bg-muted/30 px-2.5 py-1.5 text-xs transition-colors hover:bg-muted" title={src.snippet ?? src.url}>
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] tabular-nums">{i + 1}</span>
                <span className="truncate">{host(src.url)}</span>
              </span>
              <span className="line-clamp-2 break-words text-foreground">{src.title || src.url}</span>
            </a>
          </li>
        ))}
      </ol>
      {sources.length > 6 && (
        <Button variant="ghost" size="xs" className="mt-1" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${sources.length}`}
        </Button>
      )}
    </div>
  )
}

export function MessageView({ msg, streaming, canRegenerate, onRegenerate }: { msg: ChatMsg; streaming: boolean; canRegenerate: boolean; onRegenerate: () => void }) {
  const [copied, setCopied] = useState(false)
  const [details, setDetails] = useState(false)
  if (msg.role === "user") {
    return (
      <div className="flex flex-col items-end gap-2">
        {msg.images && msg.images.length > 0 && (
          <div className="flex max-w-[85%] flex-wrap justify-end gap-2">
            {msg.images.map((src, i) => (
              <img key={i} src={src} alt={`Attachment ${i + 1}`} className="size-28 rounded-xl border object-cover" />
            ))}
          </div>
        )}
        {!msg.images?.length && msg.imageCount ? (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <ImageIcon className="size-3" /> {msg.imageCount} image{msg.imageCount > 1 ? "s" : ""} (not kept after reload)
          </span>
        ) : null}
        {msg.content && <div className="max-w-[85%] rounded-3xl bg-muted px-4 py-2.5 text-[15px] leading-7 break-words whitespace-pre-wrap">{msg.content}</div>}
      </div>
    )
  }
  const waiting = streaming && !msg.content
  return (
    <div className="flex gap-3">
      <div className="mt-1 flex size-7 shrink-0 items-center justify-center rounded-full border bg-background">
        <Sparkles className={cn("size-3.5", waiting && "animate-pulse")} />
      </div>
      <div className="min-w-0 flex-1">
        {msg.error ? (
          <p className="rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm break-words text-destructive">{msg.content}</p>
        ) : waiting ? (
          <div className="space-y-2 py-1" aria-live="polite" aria-label="Working on your request">
            {msg.steps?.length ? (
              <Steps steps={msg.steps} live />
            ) : (
              <span className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner className="size-3.5 animate-spin" /> Routing your request…
              </span>
            )}
            {msg.thinking && (
              <div className="flex items-start gap-2 text-sm text-muted-foreground">
                <Brain className="mt-0.5 size-3.5 shrink-0 animate-pulse" />
                <span className="min-w-0 break-words italic">Thinking: …{msg.thinking.slice(-220)}</span>
              </div>
            )}
          </div>
        ) : (
          <Markdown>{msg.content}</Markdown>
        )}
        {!msg.error && msg.sources && msg.sources.length > 0 && !waiting && <Sources sources={msg.sources} />}
        {!streaming && msg.content && (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {!msg.error && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Copy reply"
                onClick={() => {
                  void navigator.clipboard.writeText(msg.content)
                  setCopied(true)
                  setTimeout(() => setCopied(false), 1500)
                }}
              >
                {copied ? <Check /> : <Copy />}
              </Button>
            )}
            {canRegenerate && (
              <Button variant="ghost" size="icon-sm" aria-label="Regenerate" onClick={onRegenerate}>
                <RefreshCw />
              </Button>
            )}
            {(msg.steps?.length || msg.thinking) && (
              <Button variant="ghost" size="xs" aria-expanded={details} onClick={() => setDetails(!details)}>
                How this was answered <ChevronDown className={cn("transition-transform", details && "rotate-180")} />
              </Button>
            )}
            {msg.meta && (
              <span className="ml-1 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
                {msg.meta.provider && msg.meta.model ? (
                  <Badge variant="secondary" className="gap-1.5 pl-1" title={`Answered by ${msg.meta.provider}, model ${msg.meta.model}`}>
                    <ProviderLogo name={msg.meta.provider} className="size-4" />
                    <span className="font-medium">{msg.meta.provider}</span>
                    <span className="font-mono">{msg.meta.model}</span>
                  </Badge>
                ) : null}
                {msg.meta.asked && msg.meta.provider && !msg.meta.asked.includes("/") && <Badge variant="outline" title="You asked for this route; the gateway picked the model above">route: {msg.meta.asked}</Badge>}
                {msg.meta.accountLabel ? <Badge variant="outline" title={`Account #${msg.meta.account}`}>{msg.meta.accountLabel}</Badge> : msg.meta.account ? <Badge variant="secondary">account #{msg.meta.account}</Badge> : null}
                <Badge variant="secondary">{msg.meta.ms} ms</Badge>
                {msg.meta.fallbacks && msg.meta.fallbacks !== "0" && <Badge variant="outline">{msg.meta.fallbacks} fallback(s)</Badge>}
                {msg.meta.tokensIn != null && msg.meta.tokensOut != null ? (
                  <Badge variant="secondary" title="Tokens this reply used: input (your messages and history) + output (the reply)">
                    {msg.meta.tokensIn.toLocaleString()} in · {msg.meta.tokensOut.toLocaleString()} out · {(msg.meta.tokensIn + msg.meta.tokensOut).toLocaleString()} total
                  </Badge>
                ) : msg.meta.tokens ? (
                  <Badge variant="secondary">{msg.meta.tokens} tokens</Badge>
                ) : msg.meta.noTokens ? null : (
                  <Badge variant="outline" title="This provider didn't report token usage">tokens unknown</Badge>
                )}
              </span>
            )}
          </div>
        )}
        {!streaming && details && (msg.steps?.length || msg.thinking) && (
          <div className="mt-2 space-y-3 rounded-xl border bg-muted/20 p-3">
            {msg.steps?.length ? <Steps steps={msg.steps} live={false} /> : null}
            {msg.thinking && (
              <div>
                <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <Brain className="size-3.5" /> Model's thinking
                </div>
                <p className="max-h-60 overflow-y-auto text-xs leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">{msg.thinking}</p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
