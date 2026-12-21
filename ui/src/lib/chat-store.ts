// Playground conversations live in this browser (localStorage). Attached images are not kept, only a count.
export type ChatMeta = { account: string | null; accountLabel?: string | null; requestId?: string; rating?: number | null; provider?: string | null; model?: string | null; asked?: string; fallbacks: string | null; ms: number; tokens?: string; noTokens?: boolean; tokensIn?: number; tokensOut?: number }
export type ChatStep = { kind: "plan" | "try" | "fail" | "answer"; text: string; provider?: string }
export type ChatSource = { url: string; title?: string; snippet?: string }
export type ChatMsg = { id: string; role: "user" | "assistant"; content: string; images?: string[]; imageCount?: number; error?: boolean; meta?: ChatMeta; steps?: ChatStep[]; thinking?: string; sources?: ChatSource[] }
export type ChatSession = { id: string; title: string; model: string | null; system: string; temp: string; stream: boolean; msgs: ChatMsg[]; updatedAt: number }

const KEY = "ai-routes-chats"
export const uid = () => Math.random().toString(36).slice(2, 10)

export const newSession = (model: string | null = null): ChatSession => ({ id: uid(), title: "New chat", model, system: "", temp: "", stream: true, msgs: [], updatedAt: Date.now() })

export function loadSessions(): ChatSession[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as ChatSession[]
    return Array.isArray(raw) ? raw : []
  } catch {
    return []
  }
}

export function saveSessions(list: ChatSession[]) {
  const slim = list
    .slice(0, 50)
    .map((s) => ({ ...s, msgs: s.msgs.map(({ images, ...m }) => (images?.length ? { ...m, imageCount: images.length } : m)) }))
  try {
    localStorage.setItem(KEY, JSON.stringify(slim))
  } catch {
    /* storage full or blocked: conversations just won't persist */
  }
}

/** Downscale to at most 1600px and re-encode as JPEG so five photos stay a reasonable request size. */
export async function imageToDataUrl(file: File, max = 1600): Promise<string> {
  const bmp = await createImageBitmap(file)
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height))
  const w = Math.max(1, Math.round(bmp.width * scale))
  const h = Math.max(1, Math.round(bmp.height * scale))
  const canvas = document.createElement("canvas")
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("Canvas is not available")
  ctx.fillStyle = "#fff" // transparent PNGs would turn black as JPEG
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(bmp, 0, 0, w, h)
  bmp.close()
  return canvas.toDataURL("image/jpeg", 0.85)
}

/**
 * Web sources a provider attached to an answer. Different providers use different shapes: Perplexity sends `citations` (URLs) and
 * `search_results`; OpenRouter-style web search sends `annotations` of type url_citation. Models without web access send none.
 */
export function extractSources(j: unknown): ChatSource[] {
  const out: ChatSource[] = []
  const add = (url: unknown, title?: unknown, snippet?: unknown) => {
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return // only real web links (also keeps javascript: out)
    out.push({ url, title: typeof title === "string" ? title : undefined, snippet: typeof snippet === "string" ? snippet : undefined })
  }
  const o = j as Record<string, any> | null
  if (!o || typeof o !== "object") return out
  for (const c of Array.isArray(o.citations) ? o.citations : []) typeof c === "string" ? add(c) : add(c?.url, c?.title, c?.snippet)
  for (const r of Array.isArray(o.search_results) ? o.search_results : []) add(r?.url, r?.title, r?.snippet ?? r?.text)
  const ch = o.choices?.[0]
  for (const a of [...(Array.isArray(ch?.message?.annotations) ? ch.message.annotations : []), ...(Array.isArray(ch?.delta?.annotations) ? ch.delta.annotations : [])]) {
    const u = a?.url_citation ?? a
    add(u?.url, u?.title, u?.content)
  }
  return out
}

/** Add new sources to a list, once per URL. */
export const mergeSources = (have: ChatSource[] | undefined, more: ChatSource[]) => {
  const seen = new Set((have ?? []).map((x) => x.url))
  const fresh = more.filter((x) => !seen.has(x.url) && seen.add(x.url))
  return fresh.length ? [...(have ?? []), ...fresh] : have
}
