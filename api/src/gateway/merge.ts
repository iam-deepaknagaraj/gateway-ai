/**
 * "merge/<route>": several of the route's models answer the same request, then the route writes one answer from their drafts.
 * It costs as many requests as models asked, so it is only used when asked for by name. Requests that use tools are not
 * merged (only one model can drive an agent) and go to the route as usual.
 */
type J = Record<string, any>;

/** "merge/<route>", also written "fusion/<route>". */
export const MERGE = /^(merge|fusion)\//i;
const DRAFTS = 3;

export type Ask = (body: J) => Promise<Response>;

const textOf = async (res: Response) => {
  if (!res.ok) return null;
  const j = (await res.json().catch(() => null)) as J | null;
  const text = j?.choices?.[0]?.message?.content;
  return typeof text === "string" && text.trim() ? text : null;
};

export const usesTools = (body: J) => !!body.tools?.length || (body.messages ?? []).some((m: J) => m.role === "tool" || m.tool_calls?.length);

/** `models` are "Provider/model" names, best first; `route` writes the final answer. */
export async function mergeAnswers(ask: Ask, body: J, route: string, models: string[]): Promise<Response> {
  const usual = () => ask({ ...body, model: route });
  if (usesTools(body) || models.length < 2) return usual();
  const drafts = (
    await Promise.all(
      models.slice(0, DRAFTS).map((model) =>
        ask({ ...body, model, stream: false, stream_options: undefined }).then(textOf).catch(() => null),
      ),
    )
  ).filter((d): d is string => d !== null);
  if (drafts.length < 2) return usual();
  const note = `Several assistants drafted answers to the conversation below. Write the single best reply: keep what is right, drop what is wrong, and do not mention the drafts.\n\n${drafts.map((d, i) => `<draft ${i + 1}>\n${d}\n</draft ${i + 1}>`).join("\n\n")}`;
  const res = await ask({ ...body, model: route, messages: [{ role: "system", content: note }, ...(body.messages ?? [])] });
  const headers = new Headers(res.headers);
  headers.set("x-ai-routes-merged", String(drafts.length));
  return new Response(res.body, { status: res.status, headers });
}
