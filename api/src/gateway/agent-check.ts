/**
 * Can this model drive a coding agent? One request checks what agents need at once: a fairly large conversation, a tool
 * call and its result already in the history, and a new tool call asked for in the right shape.
 */
import { and, eq, inArray, isNull, lt, or } from "drizzle-orm";
import { db } from "../db/client.js";
import { accountModels, accounts, providers, routeTargets, routes } from "../db/schema.js";
import { decrypt } from "../lib/crypto.js";
import { getAdapter } from "../providers/registry.js";
import { repairReply } from "./tool-repair.js";
import { withAccountProxy } from "../lib/egress.js";

export type AgentResult = { status: "ok" | "fail" | null; note: string };

const FILE = "src/config/limits.ts";
const TOOLS = [{ type: "function", function: { name: "read_file", description: "Read a file from the project.", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } }];

/** About 12,000 tokens: a small agent session. */
const filler = () => Array.from({ length: 700 }, (_, i) => `export function step${i}(value: number) { return value + ${i}; }`).join("\n");

export function probeBody() {
  return {
    stream: false,
    max_tokens: 600,
    temperature: 0,
    tools: TOOLS,
    messages: [
      { role: "system", content: "You are a coding agent. Use the tools to look at files. Never guess a file's content." },
      { role: "user", content: `Here is one module of my project:\n${filler()}\n\nFind which file holds the limits, then read it.` },
      { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: '{"path":"README.md"}' } }] },
      { role: "tool", tool_call_id: "call_1", content: `The limits are defined in ${FILE}. Read that file next.` },
    ],
  };
}

/** Judges the answer. Errors that say nothing about the model (rate limits, outages) leave it untested. */
export function judge(status: number, body: any): AgentResult {
  if (status !== 200) {
    const message = String(body?.error?.message ?? body?.errors?.[0]?.message ?? body?.[0]?.error?.message ?? body?.message ?? `HTTP ${status}`).slice(0, 200);
    if (status === 400 || status === 404 || status === 413 || status === 422) return { status: "fail", note: message };
    return { status: null, note: message };
  }
  repairReply(body, new Set(["read_file"])); // calls written as text are repaired by the gateway, so they count
  const call = body?.choices?.[0]?.message?.tool_calls?.[0]?.function;
  if (call?.name !== "read_file") return { status: "fail", note: "Answered in words instead of calling the tool" };
  try {
    if (!String(JSON.parse(call.arguments).path ?? "").includes(FILE)) return { status: "fail", note: "Called the tool with the wrong file" };
  } catch {
    return { status: "fail", note: "Sent tool arguments that are not valid JSON" };
  }
  return { status: "ok", note: "Passed" };
}

export async function testAgent(accountId: number, model: string): Promise<AgentResult | null> {
  const [acc] = await db.select().from(accounts).where(eq(accounts.id, accountId));
  if (!acc) return null;
  const [prov] = await db.select().from(providers).where(eq(providers.id, acc.providerId));
  if (!prov) return null;
  let out: AgentResult;
  try {
    const res = await withAccountProxy(acc, () => getAdapter(prov.type).chat({ baseUrl: prov.baseUrl, apiKey: decrypt(acc.encryptedCredential), auth: acc.authMethod, model, body: probeBody(), signal: AbortSignal.timeout(60_000) }));
    const text = await res.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      /* an error page */
    }
    out = judge(res.status, body);
  } catch (e) {
    out = e instanceof Error && e.name === "TimeoutError" ? { status: "fail", note: "No answer within 60 seconds" } : { status: null, note: "Could not reach the provider" };
  }
  // an inconclusive try keeps the earlier verdict
  await db
    .update(accountModels)
    .set({ agentAt: new Date(), agentNote: out.note, ...(out.status ? { agentStatus: out.status } : {}) })
    .where(and(eq(accountModels.accountId, accountId), eq(accountModels.model, model)));
  return out;
}

const WEEK = 7 * 86_400_000;
export const agentState = { running: false, total: 0, done: 0, ok: 0, failed: 0 };

/** The models your routes use (every account that can serve them). `onlyDue`: untested ones and verdicts over a week old. */
export async function agentTargets(onlyDue: boolean) {
  const targets = await db
    .select({ providerId: routeTargets.providerId, model: routeTargets.upstreamModel })
    .from(routeTargets)
    .innerJoin(routes, eq(routes.id, routeTargets.routeId))
    .where(eq(routes.enabled, true));
  if (!targets.length) return [];
  const rows = await db
    .select({ accountId: accountModels.accountId, providerId: accounts.providerId, model: accountModels.model })
    .from(accountModels)
    .innerJoin(accounts, eq(accounts.id, accountModels.accountId))
    .where(
      and(
        eq(accounts.enabled, true),
        eq(accountModels.enabled, true),
        inArray(accountModels.model, [...new Set(targets.map((t) => t.model))]),
        onlyDue ? or(isNull(accountModels.agentAt), lt(accountModels.agentAt, new Date(Date.now() - WEEK))) : undefined,
      ),
    );
  return rows.filter((r) => targets.some((t) => t.providerId === r.providerId && t.model === r.model));
}

/** One model at a time per provider, so a free tier isn't hit all at once. */
export async function checkAgents(opts: { onlyDue?: boolean; limit?: number } = {}) {
  if (agentState.running) return false;
  agentState.running = true;
  Object.assign(agentState, { total: 0, done: 0, ok: 0, failed: 0 });
  try {
    const list = (await agentTargets(!!opts.onlyDue)).slice(0, opts.limit ?? 50);
    agentState.total = list.length;
    // One model at a time per provider, but different providers side by side: a slow one no longer holds up the rest.
    const byProvider = new Map<number, typeof list>();
    for (const t of list) byProvider.set(t.providerId, [...(byProvider.get(t.providerId) ?? []), t]);
    await Promise.all(
      [...byProvider.values()].map(async (queue) => {
        for (const t of queue) {
          const r = await testAgent(t.accountId, t.model);
          agentState.done++;
          if (r?.status === "ok") agentState.ok++;
          if (r?.status === "fail") agentState.failed++;
        }
      }),
    );
    return true;
  } finally {
    agentState.running = false;
  }
}
