import { toast } from "sonner"

// The api serves the UI, so same origin (dev-ui.ts sets VITE_API_URL to ""). Only a separate Vite server talks to :3000.
export const API: string = import.meta.env.VITE_API_URL ?? (import.meta.env.PROD ? "" : "http://localhost:3000")
export const BASE_ORIGIN = API || window.location.origin

const TOKEN_KEY = "ai-routes-admin-token"
export const getToken = () => localStorage.getItem(TOKEN_KEY)
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY))
export const authHeaders = (): Record<string, string> => {
  const t = getToken()
  return t ? { authorization: `Bearer ${t}` } : {}
}
export const AUTH_EVENT = "ai-routes:auth-required"

/** zod can hand its issue list over as a JSON string; turn that into "path: message". */
function readable(msg: unknown): string {
  const text = String(msg)
  if (text.trimStart().startsWith("[")) {
    try {
      const issues = JSON.parse(text) as { path?: (string | number)[]; message?: string }[]
      if (Array.isArray(issues) && issues.every((i) => i && typeof i.message === "string"))
        return issues.map((i) => (i.path?.length ? `${i.path.join(".")}: ` : "") + i.message).join("; ")
    } catch {
      /* not json */
    }
  }
  return text
}

/** Turns any error body the api can produce (OpenAI-style, plain, or zod issues) into a readable message. */
export async function errorMessage(r: Response): Promise<string> {
  try {
    const j = await r.json()
    if (j?.error?.issues) {
      return j.error.issues.map((i: { path: (string | number)[]; message: string }) => `${i.path.join(".")}: ${i.message}`).join("; ")
    }
    if (typeof j?.error === "string") return j.error
    if (j?.error?.message) return readable(j.error.message)
  } catch {
    /* not json */
  }
  return `${r.status} ${r.statusText}`.trim()
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init
  const r = await fetch(`${API}${path}`, {
    ...rest,
    // sign-in calls may set the cookie that lets this browser open /v1 addresses (needed when the UI runs on another port)
    credentials: path.startsWith("/api/auth/") ? "include" : rest.credentials,
    headers: { "content-type": "application/json", ...authHeaders(), ...rest.headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  })
  // Session missing/expired: bounce to the sign-in screen (but not for a failed login attempt itself).
  if (r.status === 401 && !path.startsWith("/api/auth/login")) window.dispatchEvent(new Event(AUTH_EVENT))
  if (!r.ok) throw new Error(await errorMessage(r))
  return (r.status === 204 ? undefined : await r.json()) as T
}

export const onError = (e: unknown) => toast.error(e instanceof Error ? e.message : String(e))

export const fmtTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "-"

/** 5,459,011 becomes 5.5M, 62,734 becomes 62.7K. */
export const fmtCompact = (n: number | null | undefined) => (n == null ? "-" : new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n))
export const fmtNum = (n: number | null | undefined) => (n == null ? "-" : n.toLocaleString())

/** Money for small estimates: "$0.0035", "$1.24", "free" when exactly zero. */
export const fmtUsd = (n: number | null | undefined) => (n == null ? "-" : n === 0 ? "$0" : n < 0.01 ? `$${n.toFixed(4)}` : n < 100 ? `$${n.toFixed(2)}` : `$${Math.round(n).toLocaleString()}`)
