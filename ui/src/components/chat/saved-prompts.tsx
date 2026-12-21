import { useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { api, onError } from "@/lib/api"
import { usePrompts } from "@/components/prompts"
import { BookmarkPlus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

type Saved = { name: string; text: string }
const BUILT_IN: Saved[] = [
  { name: "Short answers", text: "Answer as briefly as you can. No preamble, no repeating the question." },
  { name: "Explain simply", text: "Explain things in plain language for a beginner. Use a small example, and avoid jargon unless you define it." },
  { name: "Code reviewer", text: "You are a careful senior engineer. Review the code I paste: point out bugs first, then risks, then style. Be specific and show fixes." },
  { name: "Translator", text: "Translate everything I write into English (or into the language I name). Keep the tone. Reply with the translation only." },
]
/** One-click system prompts: a few built-in ones, plus the ones in your prompt library. */
export function SavedPrompts({ current, onPick }: { current: string; onPick: (text: string) => void }) {
  const qc = useQueryClient()
  const mine: Saved[] = usePrompts().data ?? []
  const [name, setName] = useState("")
  const put = useMutation({ mutationFn: (next: Saved[]) => api<Saved[]>("/api/prompts", { method: "PUT", json: next }), onSuccess: (v) => qc.setQueryData(["prompts"], v), onError })
  const store = (next: Saved[]) => put.mutate(next)
  const save = () => {
    const n = name.trim()
    if (!n || !current.trim()) return
    store([...mine.filter((x) => x.name !== n), { name: n, text: current }])
    setName("")
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-1.5">
        {BUILT_IN.map((p) => (
          <Button key={p.name} variant="outline" size="xs" onClick={() => onPick(p.text)} title={p.text}>
            {p.name}
          </Button>
        ))}
        {mine.map((p) => (
          <span key={p.name} className="inline-flex items-center rounded-md border bg-muted/40">
            <Button variant="ghost" size="xs" onClick={() => onPick(p.text)} title={p.text}>
              {p.name}
            </Button>
            <Button variant="ghost" size="icon-xs" aria-label={`Delete saved prompt ${p.name}`} onClick={() => store(mine.filter((x) => x.name !== p.name))}>
              <X />
            </Button>
          </span>
        ))}
      </div>
      <div className="flex gap-2">
        <Input aria-label="Name for this prompt" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, to save the prompt above" onKeyDown={(e) => e.key === "Enter" && save()} />
        <Button variant="outline" onClick={save} disabled={!name.trim() || !current.trim()}>
          <BookmarkPlus /> Save
        </Button>
      </div>
    </div>
  )
}
