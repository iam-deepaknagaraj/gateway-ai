import { Check, Copy } from "lucide-react"
import { useEffect, useState, type ReactNode } from "react"
import ReactMarkdown, { defaultUrlTransform } from "react-markdown"
import remarkGfm from "remark-gfm"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

// Highlighting is loaded the first time a code block shows up, then reused.
let loader: Promise<(code: string, lang: string) => string | null> | null = null
const loadHighlighter = () => (loader ??= import("@/lib/highlight").then((m) => m.highlight))

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [done, setDone] = useState(false)
  const [html, setHtml] = useState<string | null>(null)
  useEffect(() => {
    if (!lang) return setHtml(null)
    let live = true
    void loadHighlighter().then((hl) => live && setHtml(hl(code, lang)))
    return () => {
      live = false
    }
  }, [code, lang])
  return (
    <div className="my-3 overflow-hidden rounded-xl border bg-muted/40">
      <div className="flex items-center justify-between border-b bg-muted/60 px-3 py-1.5 text-xs text-muted-foreground">
        <span>{lang || "code"}</span>
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            void navigator.clipboard.writeText(code)
            setDone(true)
            setTimeout(() => setDone(false), 1500)
          }}
        >
          {done ? <Check /> : <Copy />} {done ? "Copied" : "Copy"}
        </Button>
      </div>
      <pre className="overflow-x-auto p-3 text-[13px] leading-relaxed">
        {html ? <code className="hljs font-mono" dangerouslySetInnerHTML={{ __html: html }} /> : <code className="font-mono">{code}</code>}
      </pre>
    </div>
  )
}

const text = (n: ReactNode): string => (typeof n === "string" ? n : Array.isArray(n) ? n.map(text).join("") : "")

/** Renders model output the way chat apps do: GitHub-flavoured markdown, tables, lists and copyable code blocks. */
export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={cn("text-[15px] leading-7 break-words [&>*:first-child]:mt-0 [&>*:last-child]:mb-0", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(u) => (/^data:image\//i.test(u) ? u : defaultUrlTransform(u))}
        components={{
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children }) => {
            const lang = /language-([\w-]+)/.exec(className ?? "")?.[1]
            const raw = text(children)
            if (lang || raw.includes("\n")) return <CodeBlock lang={lang ?? ""} code={raw.replace(/\n$/, "")} />
            return <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[13px]">{children}</code>
          },
          p: ({ children }) => <p className="my-3">{children}</p>,
          h1: ({ children }) => <h1 className="mt-6 mb-3 text-xl font-semibold">{children}</h1>,
          h2: ({ children }) => <h2 className="mt-5 mb-2 text-lg font-semibold">{children}</h2>,
          h3: ({ children }) => <h3 className="mt-4 mb-2 text-base font-semibold">{children}</h3>,
          ul: ({ children }) => <ul className="my-3 list-disc space-y-1 pl-6">{children}</ul>,
          ol: ({ children }) => <ol className="my-3 list-decimal space-y-1 pl-6">{children}</ol>,
          blockquote: ({ children }) => <blockquote className="my-3 border-l-2 pl-4 text-muted-foreground">{children}</blockquote>,
          hr: () => <hr className="my-4" />,
          // Only real web or inline images; anything else (javascript:, file:) is not drawn.
          img: ({ src, alt }) =>
            typeof src === "string" && /^(https?:|data:image\/)/i.test(src) ? (
              <a href={src} target="_blank" rel="noreferrer noopener">
                <img src={src} alt={alt ?? ""} className="my-2 max-h-96 max-w-full rounded-xl border object-contain" loading="lazy" />
              </a>
            ) : null,
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer noopener" className="underline underline-offset-4">
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="my-3 overflow-x-auto rounded-lg border">
              <table className="w-full text-sm">{children}</table>
            </div>
          ),
          th: ({ children }) => <th className="border-b bg-muted/50 px-3 py-2 text-left font-medium">{children}</th>,
          td: ({ children }) => <td className="border-b px-3 py-2 last:border-b-0">{children}</td>,
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  )
}
