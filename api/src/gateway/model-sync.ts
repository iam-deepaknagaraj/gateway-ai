import { seedCatalog } from "./catalog-seed.js";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/client.js";
import { accountModels, accounts, providers } from "../db/schema.js";
import { decrypt } from "../lib/crypto.js";
import { getAdapter } from "../providers/registry.js";
import { withAccountProxy } from "../lib/egress.js";

export interface SyncResult {
  added: number;
  removed: number;
  total: number;
}

/**
 * Pull the provider's current model list for one account into account_models.
 * New models arrive enabled (flagged isNew after the first sync); models the provider stops listing are kept but
 * marked unavailable, so a user's on/off choice survives a temporary outage or a model coming back.
 * Throws if the provider can't be reached (callers decide whether that matters).
 */
export async function syncAccountModels(accountId: number): Promise<SyncResult> {
  const [acc] = await db.select().from(accounts).where(eq(accounts.id, accountId));
  if (!acc) throw new Error("account not found");
  const [prov] = await db.select().from(providers).where(eq(providers.id, acc.providerId));
  if (!prov) throw new Error("provider not found");

  const listed = await withAccountProxy(acc, () => getAdapter(prov.type).listModelInfo(prov.baseUrl, decrypt(acc.encryptedCredential), acc.authMethod));
  const existing = await db.select().from(accountModels).where(eq(accountModels.accountId, accountId));
  // An empty list from a provider that had models is far more likely a hiccup than every model being retired at once.
  if (!listed.length && existing.some((r) => r.available)) throw new Error("The provider returned an empty model list, so the current models were kept");
  const byId = new Map(existing.map((r) => [r.model, r]));
  const firstSync = existing.length === 0;
  const seen = new Set(listed.map((m) => m.id));

  const fresh = listed.filter((m) => !byId.has(m.id));
  if (fresh.length) {
    await db.insert(accountModels).values(fresh.map((m) => ({ accountId, model: m.id, free: m.free, priceIn: m.priceIn ?? null, priceOut: m.priceOut ?? null, contextWindow: m.contextWindow ?? null, isNew: !firstSync }))).onConflictDoNothing();
  }
  // refresh pricing info / bring back models that reappeared
  for (const m of listed) {
    const row = byId.get(m.id);
    if (!row) continue;
    const priceChanged = !row.priceManual && ((m.priceIn ?? null) !== row.priceIn || (m.priceOut ?? null) !== row.priceOut);
    const ctxChanged = m.contextWindow != null && m.contextWindow !== row.contextWindow;
    if (row.free !== m.free || !row.available || priceChanged || ctxChanged) {
      await db
        .update(accountModels)
        .set({ free: m.free, available: true, ...(ctxChanged ? { contextWindow: m.contextWindow } : {}), ...(priceChanged ? { priceIn: m.priceIn ?? null, priceOut: m.priceOut ?? null } : {}) })
        .where(eq(accountModels.id, row.id));
    }
  }
  const gone = existing.filter((r) => r.available && !seen.has(r.model)).map((r) => r.id);
  if (gone.length) await db.update(accountModels).set({ available: false }).where(inArray(accountModels.id, gone));

  await db.update(accounts).set({ modelsSyncedAt: new Date() }).where(eq(accounts.id, accountId));
  return { added: firstSync ? 0 : fresh.length, removed: gone.length, total: listed.length };
}

let running = false;
/** Background job: sync every enabled account that has auto-sync on. Errors are per-account and never fatal. */
export async function syncAllAutoAccounts(log = false) {
  if (running) return;
  running = true;
  try {
    const rows = await db.select({ id: accounts.id, label: accounts.label }).from(accounts).where(and(eq(accounts.enabled, true), eq(accounts.autoSync, true)));
    for (const a of rows) {
      try {
        const r = await syncAccountModels(a.id);
        if (log && (r.added || r.removed)) console.log(`Model sync "${a.label}": +${r.added} -${r.removed} (${r.total} total)`);
      } catch (e) {
        if (log) console.warn(`Model sync "${a.label}" failed: ${e instanceof Error ? e.message : e}`);
      }
    }
  } finally {
    running = false;
  }
  await seedCatalog().catch(() => undefined); // new models get a catalog row (a derived one) as they appear
}
