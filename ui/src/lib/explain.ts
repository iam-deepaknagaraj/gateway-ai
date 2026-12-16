/** What a failed request means in plain words, and what can be done about it from the log. */
export type Fix = "clear-rest" | "model-off" | "open-account" | "open-routes"
export type Explanation = { why: string; todo: string; fix?: Fix }

export function explain(status: number, error: string | null | undefined): Explanation {
  const e = (error ?? "").toLowerCase()
  if (status < 300) return { why: "The provider answered normally.", todo: "" }
  if (/empty answer/.test(e)) return { why: "The model replied with nothing.", todo: "Another model was tried. If it keeps happening, take this one out of the route.", fix: "open-routes" }
  if (/more than any model|context (length|window)|too (long|large)|maximum.*tokens/.test(e))
    return { why: "The conversation is bigger than the model can take.", todo: "Start a new chat in your editor, or add a model with a longer context to the route.", fix: "open-routes" }
  if (/cooling down|over their limits/.test(e)) return { why: "Every suitable model was resting after hitting a limit.", todo: "Wait for the time in the message, or add another large model to the route.", fix: "open-routes" }
  if (/thought_signature|tool_call_id|function call/.test(e)) return { why: "The model could not read the tool calls already in the conversation.", todo: "Start a new chat. If it happens again, take this model out of the route.", fix: "open-routes" }
  if (status === 401 || status === 403) return { why: "The provider refused the API key.", todo: "Check the key is still valid and may use this model.", fix: "open-account" }
  if (status === 404) return { why: "The provider does not know this model, or has removed it.", todo: "Switch the model off so it is not tried again.", fix: "model-off" }
  if (status === 429 && /day|daily|neurons|monthly|quota/.test(e)) return { why: "A free daily or monthly allowance is used up.", todo: "It returns when the provider resets it. Other models in the route are used meanwhile.", fix: "open-routes" }
  if (status === 429) return { why: "Too many requests or tokens in a short time.", todo: "It rests briefly and returns by itself. If the limit has already reset, clear the rest.", fix: "clear-rest" }
  if (status === 408 || status === 504) return { why: "The provider took too long to start answering.", todo: "It rests for 10 minutes. Clear the rest to try it again now.", fix: "clear-rest" }
  if (status === 400 || status === 422) return { why: "The provider rejected something in the request, such as a tool, an image or a setting.", todo: "If this model keeps refusing, switch it off.", fix: "model-off" }
  if (status >= 500) return { why: "The provider had a problem on its side. This is usually temporary.", todo: "Nothing to do: another model is tried. Clear the rest to retry this one now.", fix: "clear-rest" }
  return { why: "The request did not complete.", todo: "Try again." }
}
