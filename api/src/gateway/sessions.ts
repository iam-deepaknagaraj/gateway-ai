/** Requests grouped back into the conversations they came from, told apart by the first thing the user said. */
import { and, asc, eq, gte, isNotNull, lte, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { usageLogs } from "../db/schema.js";

const PAUSE_MS = 30 * 60_000; // a longer silence starts a new session

export type Session = {
  conversation: string;
  first: number; // log ids bounding the session
  last: number;
  start: string;
  end: string;
  asked: string;
  calls: number;
  failed: number;
  tokensIn: number;
  tokensOut: number;
  models: string[];
};

export async function listSessions(days = 7): Promise<Session[]> {
  // newest first while cutting off, so a busy week loses its oldest rows and not its latest
  const rows = (
    await db
      .select()
      .from(usageLogs)
      .where(and(isNotNull(usageLogs.conversation), gte(usageLogs.ts, sql`now() - make_interval(days => ${days})`)))
      .orderBy(sql`${usageLogs.id} desc`)
      .limit(5000)
  ).reverse();
  const open = new Map<string, Session>();
  const all: Session[] = [];
  for (const r of rows) {
    let s = open.get(r.conversation!);
    if (!s || r.ts.getTime() - new Date(s.end).getTime() > PAUSE_MS) {
      s = { conversation: r.conversation!, first: r.id, last: r.id, start: r.ts.toISOString(), end: r.ts.toISOString(), asked: r.model, calls: 0, failed: 0, tokensIn: 0, tokensOut: 0, models: [] };
      open.set(r.conversation!, s);
      all.push(s);
    }
    s.last = r.id;
    s.end = r.ts.toISOString();
    s.asked = r.model;
    s.calls++;
    if (r.status >= 400) s.failed++;
    s.tokensIn += r.tokensIn ?? 0;
    s.tokensOut += r.tokensOut ?? 0;
    if (r.status < 300 && r.upstreamModel && !s.models.includes(r.upstreamModel)) s.models.push(r.upstreamModel);
  }
  return all.sort((a, b) => b.last - a.last).slice(0, 100);
}

export const sessionRows = (conversation: string, first: number, last: number) =>
  db
    .select()
    .from(usageLogs)
    .where(and(eq(usageLogs.conversation, conversation), gte(usageLogs.id, first), lte(usageLogs.id, last)))
    .orderBy(asc(usageLogs.id))
    .limit(500);
