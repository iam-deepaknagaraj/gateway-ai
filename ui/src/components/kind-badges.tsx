import { AudioLines, Binary, Brain, Code2, Eye, Image as ImageIcon, ShieldCheck, Type, Video } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { KIND_LABEL, modelKinds, type Kind } from "@/lib/model-kinds"
import { cn } from "@/lib/utils"

export const KIND_ICON: Record<Kind, React.ComponentType<{ className?: string }>> = { text: Type, reasoning: Brain, vision: Eye, code: Code2, image: ImageIcon, video: Video, audio: AudioLines, embedding: Binary, safety: ShieldCheck }
const TINT: Record<Kind, string> = {
  text: "text-muted-foreground",
  reasoning: "text-violet-700 dark:text-violet-400",
  vision: "text-sky-700 dark:text-sky-400",
  code: "text-emerald-700 dark:text-emerald-400",
  image: "text-pink-700 dark:text-pink-400",
  video: "text-orange-700 dark:text-orange-400",
  audio: "text-amber-700 dark:text-amber-400",
  embedding: "text-slate-600 dark:text-slate-400",
  safety: "text-red-700 dark:text-red-400",
}
const NOTE: Partial<Record<Kind, string>> = { image: "Image model: not usable through chat", video: "Video model: not usable through chat", audio: "Audio model: not usable through chat", embedding: "Embedding model: not usable through chat", safety: "Safety/moderation model" }

/** Small labelled tags for what a model is. Guessed from its name. */
export function KindBadges({ id, className }: { id: string; className?: string }) {
  return (
    <span className={cn("flex flex-wrap items-center gap-1", className)}>
      {modelKinds(id).map((k) => {
        const Icon = KIND_ICON[k]
        return (
          <Badge key={k} variant="outline" className={cn("gap-1 px-1.5 text-[10px] font-normal", TINT[k])} title={NOTE[k] ?? `${KIND_LABEL[k]} (guessed from the model name)`}>
            <Icon className="size-3" /> {KIND_LABEL[k].toLowerCase()}
          </Badge>
        )
      })}
    </span>
  )
}
