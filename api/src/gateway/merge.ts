/**
 * "merge/<route>": several of the route's models answer the same request, then the route writes one answer from their drafts.
 * It costs as many requests as models asked, so it is only used when asked for by name. Requests that use tools are not
 * merged (only one model can drive an agent) and go to the route as usual.
 */
type J = Record<string, any>;

/** "merge/<route>", also written "fusion/<route>". */
export const MERGE = /^(merge|fusion)\//i;
/** The virtual model `fusion` is `fusion/auto`. */
export const isFusion = (model: string) => MERGE.test(model) || model.toLowerCase() === "fusion";
export const fusionRoute = (model: string) => (model.toLowerCase() === "fusion" ? "auto" : model.replace(MERGE, ""));
const DRAFTS = 3;
export type FusionOptions = { panel?: number; judge?: string | null; judgeMs?: number };

export type Ask = (body: J) => Promise<Response>;

const textOf = async (res: Response) => {
  if (!res.ok) return null;
  const j = (await res.json().catch(() => null)) as J | null;
  const text = j?.choices?.[0]?.message?.content;
  return typeof text === "string" && text.trim() ? text : null;
};

export const usesTools = (body: J) => !!body.tools?.length || (body.messages ?? []).some((m: J) => m.role === "tool" || m.tool_calls?.length);

/** The best single draft, shaped as an ordinary reply, for when no judge answers in time. */
function asReply(text: string, stream: boolean): Response {
  if (!stream) return Response.json({ id: "fusion", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }] }, { headers: { "x-ai-routes-merged": "draft" } });
  const chunk = JSON.stringify({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: "stop" }] });
  return new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream", "x-ai-routes-merged": "draft" } });
}

const late = (ms: number) => new Promise<null>((r) => setTimeout(() => r(null), ms));

/**
 * `models` are "Provider/model" names, best first; `route` writes the final answer unless a judge is named. The judge never fails the
 * request: if it errors or is slow, the best draft is returned instead.
 */
export async function mergeAnswers(ask: Ask, body: J, route: string, models: string[], opts: FusionOptions = {}): Promise<Response> {
  const { fusion: _own, ...clean } = body; // the per-request settings are ours, not the provider's
  body = clean;
  const usual = () => ask({ ...body, model: route });
  if (usesTools(body) || models.length < 2) return usual();
  const drafts = (
    await Promise.all(models.slice(0, Math.min(Math.max(opts.panel ?? DRAFTS, 2), 5)).map((model) => ask({ ...body, model, stream: false, stream_options: undefined }).then(textOf).catch(() => null)))
  ).filter((d): d is string => d !== null);
  if (drafts.length < 2) return usual();
  const note = `Several assistants drafted answers to the conversation below. Write the single best reply: keep what is right, drop what is wrong, and do not mention the drafts.\n\n${drafts.map((d, i) => `<draft ${i + 1}>\n${d}\n</draft ${i + 1}>`).join("\n\n")}`;
  const judged = ask({ ...body, model: opts.judge || route, messages: [{ role: "system", content: note }, ...(body.messages ?? [])] }).catch(() => null);
  const res = await Promise.race([judged, late(opts.judgeMs ?? 60_000)]);
  if (!res || !res.ok) return asReply(drafts[0]!, body.stream === true);
  const headers = new Headers(res.headers);
  headers.set("x-ai-routes-merged", String(drafts.length));
  return new Response(res.body, { status: res.status, headers });
}
