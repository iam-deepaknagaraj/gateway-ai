import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/client.js";
import { accountModels, accounts, providers } from "../db/schema.js";
import { decrypt } from "../lib/crypto.js";
import { getAdapter } from "../providers/registry.js";
import { syncAccountModels } from "./model-sync.js";
import { chats } from "./chat-capable.js";
import { accessAllows, UpstreamError } from "../providers/types.js";
import { withAccountProxy } from "../lib/egress.js";

export interface TestOut {
  ok: boolean;
  status: number;
  ms: number;
  message?: string;
  reply?: string;
  tokensIn?: number | null;
  tokensOut?: number | null;
}

const describe = (e: unknown) => (e instanceof UpstreamError ? e.message : `Unreachable: ${e instanceof Error ? e.message : e}`);

/** Send one small chat message straight to the provider for one model of one account. Saves the outcome on the model row. */
export async function testAccountModel(accountId: number, model: string, prompt?: string, maxTokens?: number): Promise<TestOut | null> {
  const [acc] = await db.select().from(accounts).where(eq(accounts.id, accountId));
  if (!acc) return null;
  const [prov] = await db.select().from(providers).where(eq(providers.id, acc.providerId));
  if (!prov) return null;
  const started = Date.now();
  let out: TestOut;
  try {
    const res = await withAccountProxy(acc, () => getAdapter(prov.type).chat({
      baseUrl: prov.baseUrl,
      apiKey: decrypt(acc.encryptedCredential),
      auth: acc.authMethod,
      model,
      body: { messages: [{ role: "user", content: prompt?.trim() || "Reply with the single word: pong" }], stream: false, ...(maxTokens ? { max_tokens: maxTokens } : {}) },
      signal: AbortSignal.timeout(30_000),
    }));
    const text = await res.text();
    let j: any = null;
    try {
      j = JSON.parse(text);
    } catch {
      /* non-JSON error page */
    }
    const ms = Date.now() - started;
    if (!res.ok) {
      const raw = j?.error?.message ?? j?.error ?? j?.message ?? (Array.isArray(j) ? j[0]?.error?.message : undefined) ?? text.slice(0, 200);
      out = { ok: false, status: res.status, ms, message: `${typeof raw === "string" ? raw : JSON.stringify(raw)}`.slice(0, 300) || `HTTP ${res.status}` };
    } else {
      const reply = j?.choices?.[0]?.message?.content ?? "";
      out = { ok: true, status: 200, ms, reply: typeof reply === "string" ? reply : JSON.stringify(reply), tokensIn: j?.usage?.prompt_tokens ?? null, tokensOut: j?.usage?.completion_tokens ?? null };
    }
  } catch (e) {
    out = { ok: false, status: 0, ms: Date.now() - started, message: e instanceof Error && e.name === "TimeoutError" ? "Timed out after 30 s" : describe(e) };
  }
  await db
    .update(accountModels)
    .set({ testStatus: out.ok ? "ok" : "fail", testedAt: new Date(), testMs: out.ms, testError: out.ok ? null : (out.message ?? "").slice(0, 300) })
    .where(and(eq(accountModels.accountId, accountId), eq(accountModels.model, model)));
  return out;
}

export type Scope = "all" | "free" | "paid";

/** Switch off the given models that failed their test and switch on the ones that passed. Used by a full run, which tests models that were off too. */
async function applyFull(accountId: number, models: string[]) {
  if (!models.length) return { disabled: 0, enabled: 0 };
  const rows = await db.select().from(accountModels).where(and(eq(accountModels.accountId, accountId), inArray(accountModels.model, models)));
  const off = rows.filter((r) => r.testStatus === "fail" && r.enabled && chats(r.model)).map((r) => r.id);
  const on = rows.filter((r) => r.testStatus === "ok" && !r.enabled).map((r) => r.id);
  if (off.length) await db.update(accountModels).set({ enabled: false, autoDisabled: true }).where(inArray(accountModels.id, off));
  if (on.length) await db.update(accountModels).set({ enabled: true, autoDisabled: false }).where(inArray(accountModels.id, on));
  return { disabled: off.length, enabled: on.length };
}

/** Switch off the models whose last test failed, and switch back on the ones a check had switched off that now pass. */
export async function applyTestResults(accountId: number) {
  const rows = await db.select().from(accountModels).where(and(eq(accountModels.accountId, accountId), eq(accountModels.available, true)));
  const off = rows.filter((r) => r.testStatus === "fail" && r.enabled && chats(r.model)).map((r) => r.id);
  const on = rows.filter((r) => r.testStatus === "ok" && r.autoDisabled && !r.enabled).map((r) => r.id);
  if (off.length) await db.update(accountModels).set({ enabled: false, autoDisabled: true }).where(inArray(accountModels.id, off));
  if (on.length) await db.update(accountModels).set({ enabled: true, autoDisabled: false }).where(inArray(accountModels.id, on));
  return { disabled: off.length, enabled: on.length };
}

async function pool<T>(items: T[], size: number, fn: (x: T) => Promise<void>, stop: () => boolean) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (!stop()) {
        const n = i++;
        if (n >= items.length) return;
        await fn(items[n]);
      }
    }),
  );
}

export interface CheckSummary {
  accounts: number;
  tested: number;
  ok: number;
  failed: number;
  disabled: number;
  enabled: number;
  stopped: boolean; // the user stopped the run early
  synced: number; // accounts whose model list was refreshed first
  added: number; // new models that refresh found
}

/**
 * Which models to test. Default: the switched-on ones plus those an earlier check switched off.
 * With a scope (a full run): every listed model of that kind, switched on or off, but never ones the account's own
 * free/paid setting forbids (the gateway would not use them, and testing a paid model could cost money).
 */
async function checkTargets(accountId: number, models?: string[], scope?: Scope) {
  // only models that answer chat can be judged by a chat message
  const rows = (await db.select().from(accountModels).where(and(eq(accountModels.accountId, accountId), eq(accountModels.available, true)))).filter((r) => chats(r.model));
  if (scope) {
    const [acc] = await db.select({ planKind: accounts.planKind, modelAccess: accounts.modelAccess }).from(accounts).where(eq(accounts.id, accountId));
    return rows
      .filter((r) => {
        const free = r.free ?? acc?.planKind === "free";
        return accessAllows(acc?.modelAccess ?? "any", free) && (scope === "all" || (scope === "free" ? free : !free));
      })
      .map((r) => r.model);
  }
  const picked = models ? new Set(models) : null;
  return rows.filter((r) => (picked ? picked.has(r.model) : r.enabled || r.autoDisabled)).map((r) => r.model);
}

/** Test an account's models (default: the ones switched on, plus the ones an earlier check switched off), then optionally apply the results. */
export async function checkAccount(accountId: number, opts: { models?: string[]; scope?: Scope; apply: boolean; onProgress?: (ok: boolean) => void; stop?: () => boolean }) {
  const list = await checkTargets(accountId, opts.models, opts.scope);
  let ok = 0;
  const done: string[] = []; // the ones really tested, so a stopped run only changes those
  await pool(
    list,
    3,
    async (m) => {
      const r = await testAccountModel(accountId, m, undefined, 16);
      done.push(m);
      if (r?.ok) ok++;
      opts.onProgress?.(!!r?.ok);
    },
    opts.stop ?? (() => false),
  );
  const applied = !opts.apply ? { disabled: 0, enabled: 0 } : opts.scope ? await applyFull(accountId, done) : await applyTestResults(accountId);
  return { tested: done.length, ok, failed: done.length - ok, ...applied };
}

export interface AccountProgress {
  id: number;
  label: string;
  state: "queued" | "running" | "done";
  total: number;
  done: number;
  ok: number;
  failed: number;
}

export const checkState = { running: false, stopRequested: false, phase: "idle" as "idle" | "syncing" | "testing", scope: null as Scope | null, accounts: [] as AccountProgress[], total: 0, done: 0, ok: 0, failed: 0, startedAt: null as Date | null, finishedAt: null as Date | null, summary: null as CheckSummary | null };

/** Check every enabled account (or only the auto-check ones). One run at a time; progress is readable from checkState. */
export async function checkAllAccounts(opts: { apply: boolean; onlyAuto?: boolean; sync?: boolean; scope?: Scope }) {
  if (checkState.running) return false;
  checkState.running = true;
  Object.assign(checkState, { stopRequested: false, phase: opts.sync ? "syncing" : "testing", scope: opts.scope ?? null, accounts: [], total: 0, done: 0, ok: 0, failed: 0, startedAt: new Date(), finishedAt: null, summary: null });
  try {
    const accs = await db
      .select({ id: accounts.id, label: accounts.label })
      .from(accounts)
      .where(opts.onlyAuto ? and(eq(accounts.enabled, true), eq(accounts.autoCheck, true)) : eq(accounts.enabled, true));
    let synced = 0;
    let added = 0;
    if (opts.sync) {
      for (const a of accs) {
        if (checkState.stopRequested) break;
        try {
          const r = await syncAccountModels(a.id);
          synced++;
          added += r.added;
        } catch (e) {
          console.warn(`Model sync for account ${a.id} failed: ${describe(e)}`);
        }
      }
      checkState.phase = "testing";
    }
    for (const a of accs) {
      const total = (await checkTargets(a.id, undefined, opts.scope)).length;
      checkState.accounts.push({ id: a.id, label: a.label, state: "queued", total, done: 0, ok: 0, failed: 0 });
      checkState.total += total;
    }
    const sum: CheckSummary = { accounts: accs.length, tested: 0, ok: 0, failed: 0, disabled: 0, enabled: 0, stopped: false, synced, added };
    for (const a of accs) {
      const prog = checkState.accounts.find((x) => x.id === a.id)!;
      if (checkState.stopRequested) {
        prog.state = "done";
        continue;
      }
      prog.state = "running";
      try {
        const r = await checkAccount(a.id, {
          stop: () => checkState.stopRequested,
          scope: opts.scope,
          apply: opts.apply,
          onProgress: (ok) => {
            prog.done++;
            if (ok) prog.ok++;
            else prog.failed++;
            checkState.done++;
            if (ok) checkState.ok++;
            else checkState.failed++;
          },
        });
        sum.tested += r.tested;
        sum.ok += r.ok;
        sum.failed += r.failed;
        sum.disabled += r.disabled;
        sum.enabled += r.enabled;
      } catch (e) {
        console.warn(`Model check for account ${a.id} failed: ${describe(e)}`);
      } finally {
        prog.state = "done";
      }
    }
    sum.stopped = checkState.stopRequested;
    checkState.summary = sum;
    return true;
  } finally {
    checkState.running = false;
    checkState.phase = "idle";
    checkState.finishedAt = new Date();
  }
}
