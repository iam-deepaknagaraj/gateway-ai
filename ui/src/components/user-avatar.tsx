import { cn } from "@/lib/utils"

/** A person's initials on the brand gradient. */
export function UserAvatar({ name, className }: { name: string; className?: string }) {
  const words = name.replace(/[^\p{L}\p{N}\s._-]/gu, "").split(/[\s._-]+/).filter(Boolean)
  const initials = (words.length > 1 ? words[0][0] + words[words.length - 1][0] : (words[0] ?? "?").slice(0, 2)).toUpperCase()
  return (
    <span aria-hidden className={cn("bg-action grid size-8 shrink-0 place-items-center rounded-full text-xs font-semibold text-white ring-2 ring-primary/30", className)}>
      {initials}
    </span>
  )
}
