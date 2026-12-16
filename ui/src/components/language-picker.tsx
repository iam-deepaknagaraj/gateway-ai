import { Languages } from "lucide-react"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { language, LANGUAGES, setLanguage, t } from "@/i18n"
import { cn } from "@/lib/utils"

export function LanguagePicker({ className, compact }: { className?: string; compact?: boolean }) {
  const name = LANGUAGES.find((l) => l.code === language)!.name
  return (
    <Select value={language} onValueChange={(v) => v && setLanguage(String(v))}>
      <SelectTrigger size="sm" className={cn("gap-1.5", className)} aria-label={t("Language")}>
        <Languages aria-hidden className="size-4" />
        {/* on a narrow screen the icon is enough */}
        <span className={cn(compact && "max-sm:sr-only")}>
          <SelectValue>{() => name}</SelectValue>
        </span>
      </SelectTrigger>
      <SelectContent>
        {LANGUAGES.map((l) => (
          <SelectItem key={l.code} value={l.code}>
            <span lang={l.code}>{l.name}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
