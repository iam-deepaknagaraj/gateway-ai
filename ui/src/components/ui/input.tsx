import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"
import { Eye, EyeOff } from "lucide-react"
import { cn } from "cn"

const BASE =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent pl-2.5 pr-2.5 py-1 text-base transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40"

/**
 * Every input here asks the browser not to autofill or suggest (and password managers to stay out), whatever a caller passes.
 * A password field gets an eye button to show or hide what is typed.
 */
function Input({ className, type, autoComplete: _ignored, ...props }: React.ComponentProps<"input">) {
  const [shown, setShown] = React.useState(false)
  const secret = type === "password"
  const off = {
    autoComplete: secret ? "new-password" : "off", // browsers ignore "off" on passwords, "new-password" keeps them from filling saved ones
    "data-lpignore": "true",
    "data-1p-ignore": "true",
    "data-form-type": "other",
  }
  if (!secret)
    return <InputPrimitive type={type} data-slot="input" className={cn(BASE, className)} {...off} {...props} />
  return (
    <div className="relative w-full">
      <InputPrimitive type={shown ? "text" : "password"} data-slot="input" className={cn(BASE, "pr-9", className)} {...off} {...props} />
      <button
        type="button"
        tabIndex={-1}
        aria-label={shown ? "Hide" : "Show"}
        aria-pressed={shown}
        title={shown ? "Hide" : "Show"}
        onClick={() => setShown(!shown)}
        className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  )
}

export { Input }
