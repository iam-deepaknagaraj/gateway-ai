import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { api, onError } from "@/lib/api"

type ProxyState = { configured: boolean; host: string | null }

/** One proxy for every request the gateway sends to a provider. A key can have its own, which wins. */
export function ProxyCard() {
  const qc = useQueryClient()
  const state = useQuery({ queryKey: ["proxy"], queryFn: () => api<ProxyState>("/api/proxy") })
  const [url, setUrl] = useState("")
  const save = useMutation({
    mutationFn: (value: string) => api<ProxyState>("/api/proxy", { method: "PUT", json: { url: value } }),
    onSuccess: (r) => {
      setUrl("")
      qc.setQueryData(["proxy"], r)
      toast.success(r.configured ? `Requests now go through ${r.host}` : "Proxy removed: requests go out directly")
    },
    onError,
  })
  const s = state.data
  return (
    <details className="mb-4 border bg-card px-4 py-3 text-sm">
      <summary className="cursor-pointer font-medium">Proxy for provider requests {s?.configured ? `(on: ${s.host})` : "(off)"}</summary>
      <p className="mt-2 text-xs text-muted-foreground">
        Send every request to a provider through an http or https proxy, for example to use another exit address. It is stored encrypted and its password is never shown again. A key can have its own proxy under its options, which wins for that key.
      </p>
      <form
        className="mt-3 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (url.trim()) save.mutate(url.trim())
        }}
      >
        <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://user:password@host:8080" aria-label="Proxy URL" autoComplete="off" spellCheck={false} className="max-w-sm flex-1" />
        <Button type="submit" size="sm" disabled={!url.trim() || save.isPending}>
          {s?.configured ? "Replace" : "Save"}
        </Button>
        {s?.configured && (
          <Button type="button" variant="outline" size="sm" disabled={save.isPending} onClick={() => save.mutate("")}>
            Remove
          </Button>
        )}
      </form>
    </details>
  )
}
