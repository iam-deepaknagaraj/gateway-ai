import { useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { toast } from "sonner"
import { ShieldCheck, Trash2, UserPlus } from "lucide-react"
import { api, fmtTime, onError } from "@/lib/api"
import { useInvalidate } from "@/lib/queries"
import type { AdminUser, Me } from "@/lib/api-types"
import { ConfirmDialog } from "@/components/common"
import { SelectField, TextField } from "@/components/form-fields"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Pager, usePaged } from "@/components/pager"
import { Card, CardContent } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

const newUser = z.object({
  username: z.string().trim().regex(/^[A-Za-z0-9._-]{3,32}$/, "3-32 characters: letters, numbers, dot, dash or underscore"),
  password: z.string().min(8, "At least 8 characters"),
  role: z.enum(["admin", "viewer"]),
})
const ROLES = [
  { value: "admin", label: "Admin: can change everything" },
  { value: "viewer", label: "Viewer: read-only" },
]
const ROLE_SHORT = [
  { value: "admin", label: "Admin" },
  { value: "viewer", label: "Viewer" },
]
function NewUserDialog({ onClose }: { onClose: () => void }) {
  const invalidate = useInvalidate()
  const form = useForm({ resolver: zodResolver(newUser), defaultValues: { username: "", password: "", role: "viewer" as const } })
  const create = useMutation({
    mutationFn: (v: z.infer<typeof newUser>) => api("/api/users", { method: "POST", json: v }),
    onSuccess: () => {
      invalidate("users")
      toast.success("User created")
      onClose()
    },
    onError,
  })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader icon={<UserPlus />}>
          <DialogTitle>New user</DialogTitle>
          <DialogDescription>Another person who can sign in to this admin UI.</DialogDescription>
        </DialogHeader>
        <TextField control={form.control} name="username" label="Username" required autoComplete="off" />
        <SelectField control={form.control} name="role" label="Access" options={ROLES} />
        <TextField control={form.control} name="password" label="Temporary password" required type="password" autoComplete="new-password" description="They can change it after signing in" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={create.isPending} onClick={form.handleSubmit((v) => create.mutate(v))}>
            Create user
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function UsersPanel() {
  const invalidate = useInvalidate()
  const users = useQuery({ queryKey: ["users"], queryFn: () => api<AdminUser[]>("/api/users") })
  const me = useQuery({ queryKey: ["me"], queryFn: () => api<Me>("/api/auth/me") })
  const [open, setOpen] = useState(false)
  const [del, setDel] = useState<AdminUser | null>(null)
  const setRole = useMutation({
    mutationFn: (v: { id: number; role: string }) => api(`/api/users/${v.id}`, { method: "PATCH", json: { role: v.role } }),
    onSuccess: () => {
      invalidate("users")
      toast.success("Access changed")
    },
    onError,
  })
  const reset2fa = useMutation({
    mutationFn: (id: number) => api(`/api/users/${id}/2fa/reset`, { method: "POST" }),
    onSuccess: () => {
      invalidate("users")
      toast.success("Two-factor turned off for that user")
    },
    onError,
  })
  const isAdmin = me.data?.role === "admin"
  const paged = usePaged(users.data ?? [])
  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/users/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      invalidate("users")
      toast.success("User deleted")
      setDel(null)
    },
    onError,
  })
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">People who can sign in to this admin UI. Separate from gateway keys, which are for your apps.</p>
        <Button onClick={() => setOpen(true)}>New user</Button>
      </div>
      <Card>
        <CardContent className="px-1 sm:px-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Username</TableHead>
                <TableHead>Access</TableHead>
                <TableHead className="hidden sm:table-cell">Created</TableHead>
                <TableHead className="w-24" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {paged.rows.map((u) => (
                <TableRow key={u.id}>
                  <TableCell className="font-medium">
                    {u.username} {me.data?.id === u.id && <Badge variant="secondary">you</Badge>}{" "}
                    {u.totpEnabled && (
                      <Badge variant="outline" className="gap-1" title="Two-factor sign-in is on">
                        <ShieldCheck className="size-3" /> 2FA
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    {isAdmin ? (
                      <Select items={ROLE_SHORT} value={u.role} onValueChange={(v) => v && v !== u.role && setRole.mutate({ id: u.id, role: v })}>
                        <SelectTrigger className="h-8 w-28" aria-label={`Access for ${u.username}`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="admin">Admin</SelectItem>
                          <SelectItem value="viewer">Viewer</SelectItem>
                        </SelectContent>
                      </Select>
                    ) : (
                      <Badge variant="outline">{u.role}</Badge>
                    )}
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground sm:table-cell">{fmtTime(u.createdAt)}</TableCell>
                  <TableCell>
                    {isAdmin && me.data?.id !== u.id && u.totpEnabled && (
                      <Button variant="ghost" size="xs" title="Turn off their two-factor (lost phone)" onClick={() => reset2fa.mutate(u.id)}>
                        Reset 2FA
                      </Button>
                    )}
                    {me.data?.id !== u.id && (
                      <Button variant="ghost" size="icon" aria-label={`Delete ${u.username}`} onClick={() => setDel(u)}>
                        <Trash2 />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Pager {...paged.pager} />
        </CardContent>
      </Card>
      {open && <NewUserDialog onClose={() => setOpen(false)} />}
      <ConfirmDialog
        open={!!del}
        onOpenChange={(o) => !o && setDel(null)}
        title={`Delete ${del?.username}?`}
        description="They are signed out immediately and can no longer use the admin UI."
        pending={remove.isPending}
        onConfirm={() => del && remove.mutate(del.id)}
      />
    </div>
  )
}
