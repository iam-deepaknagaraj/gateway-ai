import { Hono } from "hono";
import { and, desc, eq, isNotNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { db } from "../db/client.js";
import { appSettings, usageLogs } from "../db/schema.js";
import { rateRequest } from "../gateway/feedback.js";
import type { AuthEnv } from "../lib/admin-auth.js";
import { handleChat } from "./v1.js";

/** Answer quality: ratings, and your own test prompts run against the models you pick. */
export const quality = new Hono<AuthEnv>();

// under /playground/ so a read-only account can rate and run tests too
quality.post("/playground/feedback", zValidator("json", z.object({ requestId: z.string().min(1).max(80), rating: z.enum(["up", "down", "none"]) })), async (c) => {
  const { requestId, rating } = c.req.valid("json");
  return (await rateRequest(requestId, rating)) ? c.json({ ok: true }) : c.json({ error: { message: "No answered request with that id", type: "invalid_request_error" } }, 404);
});

/** Thumbs up and down for each model that was actually called. */
quality.get("/feedback-summary", async (c) => {
  const up = sql<number>`count(*) filter (where ${usageLogs.rating} = 1)::int`;
  const down = sql<number>`count(*) filter (where ${usageLogs.rating} = -1)::int`;
  return c.json(await db.select({ model: usageLogs.upstreamModel, up, down }).from(usageLogs).where(and(isNotNull(usageLogs.rating), isNotNull(usageLogs.upstreamModel), lt(usageLogs.status, 300))).groupBy(usageLogs.upstreamModel).orderBy(desc(sql`count(*)`)));
});

const KEY = "test-prompts";
const Prompt = z.object({ id: z.string().min(1).max(40), name: z.string().min(1).max(80), prompt: z.string().min(1).max(8000), expect: z.string().max(200).default("") });
async function stored() {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, KEY));
  try {
    return z.array(Prompt).parse(JSON.parse(row?.value ?? "[]"));
  } catch {
    return [];
  }
}
quality.get("/test-prompts", async (c) => c.json(await stored()));
quality.put("/test-prompts", zValidator("json", z.array(Prompt).max(50)), async (c) => {
  const value = JSON.stringify(c.req.valid("json"));
  await db.insert(appSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  return c.json(await stored());
});

/** One prompt on one model: the answer, the time, the tokens, and whether it holds the words you expected. */
quality.post("/playground/test", zValidator("json", z.object({ model: z.string().min(1), prompt: z.string().min(1).max(8000), expect: z.string().max(200).default(""), system: z.string().max(8000).optional() })), async (c) => {
  const { model, prompt, expect, system } = c.req.valid("json");
  const started = Date.now();
  const res = await handleChat(c, null, { model, stream: false, temperature: 0, messages: [...(system ? [{ role: "system", content: system }] : []), { role: "user", content: prompt }] });
  const ms = Date.now() - started;
  const out = (await res.json().catch(() => null)) as { choices?: { message?: { content?: unknown } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number }; error?: { message?: string } } | null;
  const content = out?.choices?.[0]?.message?.content;
  const answer = typeof content === "string" ? content : "";
  return c.json({
    ok: res.ok,
    ms,
    model: decodeURIComponent(res.headers.get("x-ai-routes-model") ?? ""),
    provider: decodeURIComponent(res.headers.get("x-ai-routes-provider") ?? ""),
    requestId: res.headers.get("x-ai-routes-request"),
    tokensIn: out?.usage?.prompt_tokens ?? null,
    tokensOut: out?.usage?.completion_tokens ?? null,
    answer: res.ok ? answer : (out?.error?.message ?? `HTTP ${res.status}`),
    passed: res.ok && expect.trim() ? answer.toLowerCase().includes(expect.trim().toLowerCase()) : null,
  });
});
