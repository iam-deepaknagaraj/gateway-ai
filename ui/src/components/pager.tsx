import { useState, useSyncExternalStore } from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

export const PAGE_SIZES = [25, 50, 75, 100]
const ITEMS = Object.fromEntries(PAGE_SIZES.map((n) => [String(n), String(n)]))
const KEY = "gateway-page-size"
const listeners = new Set<() => void>()
const read = () => {
  const n = Number(localStorage.getItem(KEY))
  return PAGE_SIZES.includes(n) ? n : PAGE_SIZES[0]
}
const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn))

/** Rows per page: one choice for every table, remembered in this browser. */
export function usePageSize() {
  const size = useSyncExternalStore(subscribe, read)
  const setSize = (n: number) => {
    localStorage.setItem(KEY, String(n))
    listeners.forEach((fn) => fn())
  }
  return [size, setSize] as const
}

/**
 * One page of a list at a time. `resetOn` names what the list is showing (filters, sort, range): when it or the page size
 * changes, paging starts again at the first page. A list that shrinks under you never leaves you on an empty page.
 */
export function usePaged<T>(rows: T[], resetOn = "") {
  const [size] = usePageSize()
  const key = `${size}:${resetOn}`
  const [at, setAt] = useState({ page: 0, key })
  const pages = Math.max(1, Math.ceil(rows.length / size))
  const page = at.key === key ? Math.min(at.page, pages - 1) : 0
  return {
    rows: rows.slice(page * size, (page + 1) * size),
    pager: { page, total: rows.length, onPage: (p: number) => setAt({ page: p, key }) },
  }
}

/** Rows per page, "26-50 of 80" and the arrows. Nothing at all when the list fits on the smallest page. */
export function Pager({ page, total, onPage }: { page: number; total: number; onPage: (p: number) => void }) {
  const [size, setSize] = usePageSize()
  if (total <= PAGE_SIZES[0]) return null
  const pages = Math.ceil(total / size)
  return (
    <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground">
      <span className="flex items-center gap-2">
        Rows per page
        <Select
          items={ITEMS}
          value={String(size)}
          onValueChange={(v) => {
            if (!v) return
            setSize(Number(v))
            onPage(0)
          }}
        >
          <SelectTrigger className="h-7 w-20" aria-label="Rows per page">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PAGE_SIZES.map((n) => (
              <SelectItem key={n} value={String(n)}>
                {n}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="tabular-nums">
          {page * size + 1}-{Math.min(total, (page + 1) * size)} of {total}
        </span>
      </span>
      <span className="flex items-center gap-2">
        <Button size="xs" variant="outline" disabled={page === 0} onClick={() => onPage(page - 1)}>
          <ChevronLeft /> Previous
        </Button>
        <span className="tabular-nums">
          Page {page + 1} of {pages}
        </span>
        <Button size="xs" variant="outline" disabled={page >= pages - 1} onClick={() => onPage(page + 1)}>
          Next <ChevronRight />
        </Button>
      </span>
    </nav>
  )
}
