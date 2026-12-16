// "Sign in with OpenRouter" uses OpenRouter's PKCE flow: send the user to their page, they approve, and come back with a one-time code.
// The code (plus the secret verifier made here) is swapped for an API key by the Gateway server, so the key never reaches the browser.
const STORE = "ai-routes-openrouter-oauth"

const b64url = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")

export async function startOpenRouterSignIn(providerId: number) {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))
  sessionStorage.setItem(STORE, JSON.stringify({ verifier, providerId }))
  const callback = `${window.location.origin}/oauth/openrouter`
  window.location.href = `https://openrouter.ai/auth?callback_url=${encodeURIComponent(callback)}&code_challenge=${challenge}&code_challenge_method=S256`
}

export function takeOpenRouterSignIn(): { verifier: string; providerId: number } | null {
  const raw = sessionStorage.getItem(STORE)
  sessionStorage.removeItem(STORE) // one use
  try {
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}
