import { useState } from "react"
import { Link } from "@tanstack/react-router"
import { Check, X } from "lucide-react"
import { AddKeyDialog } from "@/components/add-key-dialog"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { useAccounts, useStats } from "@/lib/queries"
import { cn } from "@/lib/utils"

const HIDE = "gateway-get-started-hidden"

/** Three steps from nothing to a working gateway. Shows until all are done, or until you close it. */
export function GetStarted({ ready }: { ready: number }) {
  const accounts = useAccounts()
  const stats = useStats()
  const [adding, setAdding] = useState(false)
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDE) === "1")

  const hasKey = (accounts.data?.length ?? 0) > 0
  const works = ready > 0
  const used = (stats.data?.total ?? 0) > 0
  if (hidden || (hasKey && works && used)) return null

  const steps = [
    {
      done: hasKey,
      title: "Add a key",
      text: "Paste a key from any provider. Several have a free tier.",
      action: (
        <Button size="sm" onClick={() => setAdding(true)}>
          Add key
        </Button>
      ),
    },
    {
      done: works,
      title: "Try it in the Playground",
      text: works ? `${ready} model${ready === 1 ? " is" : "s are"} ready. Send a message to see one answer.` : "Models show up here once the gateway has tested them.",
      action: (
        <Link to="/playground" className={buttonVariants({ size: "sm", variant: hasKey ? "default" : "outline" })}>
          Open Playground
        </Link>
      ),
    },
    {
      done: used,
      title: "Connect an app",
      text: "Cursor, Claude Code, Cline and more, with the settings filled in.",
      action: (
        <Link to="/agents" className={buttonVariants({ size: "sm", variant: "outline" })}>
          Open Agents
        </Link>
      ),
    },
  ]
  const next = steps.findIndex((s) => !s.done)

  return (
    <Card className="mb-5">
      <CardContent>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="font-semibold">Get started</h2>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Hide this"
            onClick={() => {
              localStorage.setItem(HIDE, "1")
              setHidden(true)
            }}
          >
            <X />
          </Button>
        </div>
        <ol className="grid gap-3 md:grid-cols-3">
          {steps.map((s, i) => (
            <li key={s.title} className={cn("flex flex-col gap-2 rounded-xl border p-3", i === next && "border-primary/40 bg-primary/5")}>
              <div className="flex items-center gap-2">
                <span className={cn("flex size-6 items-center justify-center rounded-full text-xs font-semibold", s.done ? "bg-emerald-600 text-primary-foreground" : "bg-muted text-muted-foreground")}>
                  {s.done ? <Check className="size-3.5" /> : i + 1}
                </span>
                <span className="text-sm font-medium">{s.title}</span>
              </div>
              <p className="text-xs text-muted-foreground">{s.text}</p>
              <div className="mt-auto">{!s.done && s.action}</div>
            </li>
          ))}
        </ol>
      </CardContent>
      {adding && <AddKeyDialog onClose={() => setAdding(false)} />}
    </Card>
  )
}
