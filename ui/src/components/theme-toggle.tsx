import { Monitor, Moon, Sun } from "lucide-react"
import { useTheme } from "next-themes"
import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

const OPTIONS = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
] as const

/** Light / dark / follow-the-OS. The choice is remembered in this browser. */
export function ThemeToggle({ className }: { className?: string }) {
  const { theme, setTheme } = useTheme()
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), []) // theme is unknown until mounted; avoids a wrong highlight flash
  return (
    <div role="group" aria-label="Theme" className={cn("inline-flex rounded-lg border bg-background p-0.5", className)}>
      {OPTIONS.map(({ value, label, icon: Icon }) => (
        <Button
          key={value}
          variant={mounted && theme === value ? "secondary" : "ghost"}
          size="icon-sm"
          aria-label={`${label} theme`}
          aria-pressed={mounted && theme === value}
          title={label}
          onClick={() => setTheme(value)}
        >
          <Icon />
        </Button>
      ))}
    </div>
  )
}
