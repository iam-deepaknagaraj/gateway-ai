import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Copy, Pencil, Plus, Trash2 } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { api, onError } from "@/lib/api"
import { copy, EmptyState } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"

type Prompt = { name: string; text: string }
const OLD_KEY = "ai-routes-saved-prompts" // where the Playground kept them before the library was shared

async function loadPrompts() {
  const list = await api<Prompt[]>("/api/prompts")
  let old: Prompt[] = []
  try {
    old = (JSON.parse(localStorage.getItem(OLD_KEY) ?? "[]") as Prompt[]).filter((p) => p?.name && p?.text)
  } catch {
    /* nothing to move */
  }
  if (!old.length) return list
  const merged = [...list, ...old.filter((o) => !list.some((p) => p.name === o.name))].slice(0, 100)
  try {
    await api("/api/prompts", { method: "PUT", json: merged })
    localStorage.removeItem(OLD_KEY)
  } catch {
    /* read-only sign-in: they stay in this browser */
  }
  return merged
}
export const usePrompts = () => useQuery({ queryKey: ["prompts"], queryFn: loadPrompts })

/** Picks a saved prompt into a system prompt box. Draws nothing while the library is empty. */
export function PromptSelect({ current, onPick }: { current: string; onPick: (text: string) => void }) {
  const list = usePrompts().data ?? []
  if (!list.length) return null
  return (
    <Select value={list.find((p) => p.text === current)?.name ?? ""} onValueChange={(name) => onPick(list.find((p) => p.name === name)?.text ?? "")}>
      <SelectTrigger className="w-full" aria-label="Use a saved prompt">
        <SelectValue placeholder="Use a saved prompt" />
      </SelectTrigger>
      <SelectContent>
        {list.map((p) => (
          <SelectItem key={p.name} value={p.name}>
            {p.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function PromptLibrary() {
  const qc = useQueryClient()
  const prompts = usePrompts()
  const list = prompts.data ?? []
  const [draft, setDraft] = useState<Prompt>({ name: "", text: "" })
  const [editing, setEditing] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: (next: Prompt[]) => api<Prompt[]>("/api/prompts", { method: "PUT", json: next }),
    onSuccess: (v) => qc.setQueryData(["prompts"], v),
    onError,
  })
  const clear = () => {
    setDraft({ name: "", text: "" })
    setEditing(null)
  }
  const submit = () => {
    const next = { name: draft.name.trim(), text: draft.text.trim() }
    if (list.some((p) => p.name === next.name && p.name !== editing)) return void toast.error("A prompt with that name exists already")
    save.mutate(editing ? list.map((p) => (p.name === editing ? next : p)) : [...list, next], { onSuccess: clear })
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Prompt library</CardTitle>
        <CardDescription>System prompts you reuse. Pick them in chat settings, Compare and project keys.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {list.length ? (
          <ul className="divide-y border">
            {list.map((p) => (
              <li key={p.name} className="flex items-start gap-2 p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{p.name}</p>
                  <p className="line-clamp-2 text-sm text-muted-foreground">{p.text}</p>
                </div>
                <Button variant="ghost" size="icon-sm" aria-label={`Copy ${p.name}`} onClick={() => copy(p.text, "Prompt copied")}>
                  <Copy />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Edit ${p.name}`}
                  onClick={() => {
                    setDraft(p)
                    setEditing(p.name)
                  }}
                >
                  <Pencil />
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label={`Delete ${p.name}`} disabled={save.isPending} onClick={() => save.mutate(list.filter((x) => x.name !== p.name), { onSuccess: clear })}>
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title="No saved prompts" hint="Add one below." />
        )}
        <div className="space-y-1.5">
          <Label htmlFor="prompt-name">Name</Label>
          <Input id="prompt-name" value={draft.name} maxLength={80} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="prompt-text">Prompt</Label>
          <Textarea id="prompt-text" rows={5} value={draft.text} maxLength={8000} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
        </div>
        <div className="flex gap-2">
          <Button onClick={submit} disabled={!prompts.data || !draft.name.trim() || !draft.text.trim() || save.isPending}>
            <Plus /> {editing ? "Save changes" : "Add prompt"}
          </Button>
          {editing && (
            <Button variant="outline" onClick={clear}>
              Cancel
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
