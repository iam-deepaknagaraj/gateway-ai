import { useState } from "react"
import { Search, Trash2 } from "lucide-react"
import { ConfirmDialog } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { ChatSession } from "@/lib/chat-store"
import { cn } from "@/lib/utils"

function age(at: number) {
  const day = new Date(at).toDateString()
  if (day === new Date().toDateString()) return "Today"
  if (day === new Date(Date.now() - 86_400_000).toDateString()) return "Yesterday"
  return Date.now() - at < 7 * 86_400_000 ? "This week" : "Older"
}

/** Every saved conversation, newest first: open one, or delete it. Blank chats are not listed. */
export function ChatHistory({ sessions, activeId, onOpen, onDelete }: { sessions: ChatSession[]; activeId: string; onOpen: (id: string) => void; onDelete: (id: string) => void }) {
  const [q, setQ] = useState("")
  const [del, setDel] = useState<ChatSession | null>(null)
  const needle = q.trim().toLowerCase()
  const saved = sessions.filter((s) => s.msgs.length > 0).sort((a, b) => b.updatedAt - a.updatedAt)
  const shown = needle ? saved.filter((s) => s.title.toLowerCase().includes(needle) || s.msgs.some((m) => m.content.toLowerCase().includes(needle))) : saved

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative border-b p-2">
        <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chats…" className="pl-8" aria-label="Search chats" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {shown.length === 0 && <p className="p-3 text-sm text-muted-foreground">{saved.length === 0 ? "Your chats will be listed here." : "No chat matches."}</p>}
        <ul>
          {shown.map((s, i) => {
            const group = age(s.updatedAt)
            return (
              <li key={s.id}>
                {(i === 0 || age(shown[i - 1].updatedAt) !== group) && <div className="px-3 pt-3 pb-1 text-xs font-medium text-muted-foreground">{group}</div>}
                <div className={cn("group flex items-center gap-1 border-l-2 pr-1", s.id === activeId ? "border-l-primary bg-muted" : "border-l-transparent")}>
                  <Button variant="ghost" className="h-auto min-w-0 flex-1 justify-start px-3 py-2 text-left font-normal" aria-current={s.id === activeId || undefined} title={s.title} onClick={() => onOpen(s.id)}>
                    <span className="truncate">{s.title}</span>
                  </Button>
                  <Button variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground hover:text-destructive lg:opacity-0 lg:group-hover:opacity-100 lg:focus-visible:opacity-100" aria-label={`Delete chat ${s.title}`} onClick={() => setDel(s)}>
                    <Trash2 />
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
      </div>
      <p className="border-t px-3 py-2 text-xs text-muted-foreground">Kept in this browser only, up to 50 chats.</p>
      <ConfirmDialog
        open={!!del}
        onOpenChange={(o) => !o && setDel(null)}
        title={`Delete "${del?.title}"?`}
        description="The conversation is removed from this browser. It cannot be brought back."
        confirmLabel="Delete"
        onConfirm={() => {
          if (del) onDelete(del.id)
          setDel(null)
        }}
      />
    </div>
  )
}
