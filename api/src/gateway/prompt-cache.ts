/**
 * Prompt caching. Apps mark the stable start of a prompt with `cache_control`. The marks travel with the request and reach the
 * providers that understand them (Anthropic's API and OpenRouter). Every other provider gets the request exactly as if the
 * marks had never been there, because many refuse fields they do not know.
 */
type J = Record<string, any>;

export const takesCacheMarks = (providerType: string, baseUrl: string) => providerType === "anthropic" || /(^|\/\/|\.)openrouter\.ai\b/i.test(baseUrl);

export const hasCacheMarks = (body: J) => JSON.stringify([body.messages ?? null, body.tools ?? null]).includes('"cache_control":{');

const drop = <T extends J>(o: T): T => {
  if (!o || typeof o !== "object" || !("cache_control" in o)) return o;
  const { cache_control: _mark, ...rest } = o;
  return rest as T;
};

export function stripCacheMarks(body: J): J {
  if (!hasCacheMarks(body)) return body;
  const messages = (body.messages as J[] | undefined)?.map((m) => {
    let out = drop(m);
    if (Array.isArray(out.content) && out.content.some((p: J) => p?.cache_control)) {
      const parts = out.content.map(drop);
      // text-only content was an array only to carry the marks
      out = { ...out, content: parts.every((p: J) => p.type === "text") ? parts.map((p: J) => p.text).join("") : parts };
    }
    if (Array.isArray(out.tool_calls)) out = { ...out, tool_calls: out.tool_calls.map(drop) };
    return out;
  });
  return { ...body, messages, ...(Array.isArray(body.tools) ? { tools: body.tools.map(drop) } : {}) };
}
