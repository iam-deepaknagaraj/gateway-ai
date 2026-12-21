import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { api, onError } from "@/lib/api"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"

type Masking = { secrets: boolean; personal: boolean }
const RULES: { key: keyof Masking; label: string; hint: string }[] = [
  { key: "secrets", label: "Hide secrets", hint: "API keys and tokens in common formats, private keys, passwords in addresses and in password or token settings." },
  { key: "personal", label: "Hide personal data", hint: "Email addresses and card numbers. Names, phone numbers and postal addresses are not recognised." },
]

export function MaskingCard() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ["masking"], queryFn: () => api<Masking>("/api/masking") })
  const save = useMutation({
    mutationFn: (body: Partial<Masking>) => api<Masking>("/api/masking", { method: "PUT", json: body }),
    onSuccess: (v) => {
      qc.setQueryData(["masking"], v)
      toast.success("Saved")
    },
    onError,
  })
  return (
    <Card>
      <CardHeader>
        <CardTitle>Privacy masking</CardTitle>
        <CardDescription>Swaps values for placeholders before a chat request leaves this computer, and puts them back in the reply. It works on patterns, so it can miss things. Images, audio and embeddings are not covered.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {RULES.map((r) => (
          <div key={r.key} className="space-y-1.5">
            <div className="flex items-center gap-3">
              <Switch id={`mask-${r.key}`} checked={q.data?.[r.key] ?? false} disabled={!q.data || save.isPending} onCheckedChange={(v) => save.mutate({ [r.key]: v })} />
              <Label htmlFor={`mask-${r.key}`}>{r.label}</Label>
            </div>
            <p className="text-sm text-muted-foreground">{r.hint}</p>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}
