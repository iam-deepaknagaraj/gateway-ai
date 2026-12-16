/**
 * When a different model takes over a conversation (the last one is resting, slow or gone), it is told so once, briefly:
 * otherwise it may restart the task or redo steps. The note then stays for that conversation, so the start of the request
 * is the same on later steps and provider caching still works.
 */
type Msg = { role?: string; content?: unknown };
type Memo = { model: string; switched: boolean; at: number };

const NOTE =
  "Note from the gateway: a different model handled the earlier turns of this conversation. Carry on from where the work stands. Don't start over or repeat steps that are already done, and check the current state before relying on an earlier assumption.";

const memos = new Map<string, Memo>();
const KEEP_MS = 60 * 60_000;
const MAX = 500;

/** Whether this request should carry the note, given the model about to be asked. */
export function needsNote(id: string, model: string, body: Record<string, unknown>) {
  const memo = memos.get(id);
  if (!memo || Date.now() - memo.at > KEEP_MS) return false;
  const continuing = Array.isArray(body.messages) && (body.messages as Msg[]).some((m) => m.role === "assistant");
  return continuing && (memo.switched || memo.model !== model);
}

export function withNote(body: Record<string, unknown>): Record<string, unknown> {
  const messages = [...(body.messages as Msg[])];
  const i = messages.findIndex((m) => m.role === "system" || m.role === "developer");
  const system = i < 0 ? null : messages[i];
  if (!system) messages.unshift({ role: "system", content: NOTE });
  else if (typeof system.content === "string") messages[i] = { ...system, content: `${system.content}\n\n${NOTE}` };
  else if (Array.isArray(system.content)) messages[i] = { ...system, content: [...system.content, { type: "text", text: NOTE }] };
  return { ...body, messages };
}

/** The model that actually answered. */
export function answeredBy(id: string, model: string, noted: boolean) {
  memos.delete(id);
  memos.set(id, { model, switched: noted, at: Date.now() });
  if (memos.size > MAX) memos.delete(memos.keys().next().value!);
}
