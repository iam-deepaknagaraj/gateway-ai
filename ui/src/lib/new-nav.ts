import { useSyncExternalStore } from "react"

/**
 * The redesigned top bar (Models, Playground, Keys, Agents, Analytics, Settings) is built phase by phase. Until the last
 * phase it is opt-in: open the app with ?newnav=1 to turn it on and ?newnav=0 to go back. The choice is remembered.
 */
const KEY = "gateway-newnav"

function fromAddress() {
  try {
    const q = new URLSearchParams(window.location.search).get("newnav")
    if (q === "1" || q === "0") localStorage.setItem(KEY, q)
    return localStorage.getItem(KEY) === "1"
  } catch {
    return false
  }
}

let on = fromAddress()
const listeners = new Set<() => void>()

export function setNewNav(value: boolean) {
  on = value
  try {
    localStorage.setItem(KEY, value ? "1" : "0")
  } catch {
    /* private mode: the choice lasts until the page closes */
  }
  listeners.forEach((l) => l())
}

export const useNewNav = () =>
  useSyncExternalStore(
    (cb) => (listeners.add(cb), () => void listeners.delete(cb)),
    () => on,
  )
