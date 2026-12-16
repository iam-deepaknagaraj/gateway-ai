import { Spinner } from "@/components/loader"
import { useEffect, useRef, useState } from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import { CircleX } from "lucide-react"
import { toast } from "sonner"
import { api } from "@/lib/api"
import { takeOpenRouterSignIn } from "@/lib/oauth"
import { useInvalidate } from "@/lib/queries"
import { buttonVariants } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"

/** Where OpenRouter sends the user back to after they approve. Finishes the sign-in and opens the provider. */
export function OpenRouterCallbackPage() {
  const navigate = useNavigate()
  const invalidate = useInvalidate()
  const [error, setError] = useState("")
  const ran = useRef(false)
  useEffect(() => {
    if (ran.current) return
    ran.current = true
    const code = new URLSearchParams(window.location.search).get("code")
    const saved = takeOpenRouterSignIn()
    if (!code || !saved) {
      setError(!code ? "OpenRouter did not send back a sign-in code. Start again from the provider page." : "This sign-in was not started here, or it was already used. Start again from the provider page.")
      return
    }
    api<{ id: number }>("/api/oauth/openrouter/connect", { method: "POST", json: { providerId: saved.providerId, code, verifier: saved.verifier } })
      .then(() => {
        invalidate("accounts", "models")
        toast.success("Signed in with OpenRouter")
        void navigate({ to: "/providers/$id", params: { id: String(saved.providerId) } })
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }, [invalidate, navigate])
  return (
    <Card className="mx-auto max-w-lg">
      <CardContent className="flex flex-col items-center gap-3 py-8 text-center">
        {error ? (
          <>
            <CircleX className="size-6 text-destructive" />
            <p className="text-sm">{error}</p>
            <Link to="/my-providers" className={buttonVariants({ variant: "outline" })}>
              Back to my providers
            </Link>
          </>
        ) : (
          <>
            <Spinner className="size-6 animate-spin" />
            <p className="text-sm text-muted-foreground">Finishing the OpenRouter sign-in…</p>
          </>
        )}
      </CardContent>
    </Card>
  )
}
