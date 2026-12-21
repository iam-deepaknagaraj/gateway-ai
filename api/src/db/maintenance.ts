import { and, eq, like, lt, sql, inArray } from "drizzle-orm";
import { db } from "./client.js";
import { accounts, appSettings, providers, usageLogs, accountModels, users } from "./schema.js";
import { PRESETS } from "../providers/presets.js";
import { knownLimits } from "../gateway/known-limits.js";
import { encrypt } from "../lib/crypto.js";
import { authDisabled } from "../lib/admin-auth.js";
import { chats } from "../gateway/chat-capable.js";

/** Delete usage logs older than `days`. Returns how many rows were removed. */
export async function pruneLogs(days: number): Promise<number> {
  if (!Number.isFinite(days) || days <= 0) return 0; // 0 = keep forever
  const rows = await db
    .delete(usageLogs)
    .where(lt(usageLogs.ts, sql`now() - make_interval(days => ${Math.floor(days)})`))
    .returning({ id: usageLogs.id });
  return rows.length;
}

/** Providers added before "keyless" stopped sending a dummy token: LLM7 still wants it. */
export async function fixKeylessProviders() {
  await db.update(providers).set({ type: "keyless-token" }).where(and(eq(providers.type, "keyless"), like(providers.baseUrl, "%llm7.io%")));
}

/** A provider with no key and no account has nothing to show, so it is removed. Providers that work without a key keep their (key-less) account and stay. */
export async function removeKeylessProviders() {
  const [rows, accs] = await Promise.all([db.select().from(providers), db.select({ providerId: accounts.providerId }).from(accounts)]);
  const used = new Set(accs.map((a) => a.providerId));
  const gone = rows.filter((p) => !used.has(p.id)).map((p) => p.id);
  if (gone.length) await db.delete(providers).where(inArray(providers.id, gone));
  return gone.length;
}

const SEEDED_FLAG = "keyless-providers-added"; // the first version: one flag for the whole set
const SEEDED_IDS = "keyless-providers-seeded"; // preset ids already offered, so a provider you removed stays removed
const CHOICE = "keyless-choice"; // the person's answer on first run: "on" or "off"

const setting = async (key: string) => (await db.select().from(appSettings).where(eq(appSettings.key, key)))[0]?.value;
const save = (key: string, value: string) => db.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });

/** KEYLESS_PROVIDERS=yes|no, set by the terminal question or by hand (Docker, scripts). */
function envChoice(): boolean | undefined {
  const v = process.env.KEYLESS_PROVIDERS?.trim().toLowerCase();
  if (!v) return undefined;
  if (["yes", "y", "1", "true", "on"].includes(v)) return true;
  if (["no", "n", "0", "false", "off"].includes(v)) return false;
  return undefined;
}

/** True on a new install where nobody has said yet whether to use the providers that need no key. */
export async function keylessUndecided() {
  return envChoice() === undefined && !(await setting(CHOICE)) && !(await setting(SEEDED_IDS)) && !(await setting(SEEDED_FLAG));
}

/** Record the answer given on the first-run screen and add the providers accordingly. */
export async function chooseKeylessProviders(on: boolean) {
  await save(CHOICE, on ? "on" : "off");
  await addKeylessProviders();
}

/** Presets that work with no key and no install: the ones to add on their own. (Local runners need software, so they are left for you.) */
export const keylessPresets = () => PRESETS.filter((x) => !x.requiresKey && x.category === "keyless");

/**
 * Add the free providers that need no key (Kilo, OVHcloud, AI Horde...). On a new install the person is asked first: with
 * "no" they are added switched off, so nothing is sent to them until switched on under Keys, and while the answer is still
 * to come from the first-run screen nothing is added. Each preset is added once: a provider you remove stays removed, and a
 * keyless preset that a later version adds is picked up on the next start. Returns the new accounts.
 */
export async function addKeylessProviders() {
  const ids = await setting(SEEDED_IDS);
  const old = await setting(SEEDED_FLAG);
  const stored = await setting(CHOICE);
  let on = stored ? stored === "on" : envChoice();
  if (on === undefined) {
    if (ids || old) on = true; // an install from before the question keeps working as it did
    else if (!authDisabled() && !(await db.select({ id: users.id }).from(users).limit(1)).length) return []; // the first-run screen asks
    else on = false; // no screen will ask: add them switched off
  } else if (!stored && !ids && !old) await save(CHOICE, on ? "on" : "off");
  const offered = new Set<string>(ids ? (JSON.parse(ids) as string[]) : []);
  if (!ids && old) {
    // an install from before per-preset memory: everything known today was already offered
    for (const p of keylessPresets()) offered.add(p.id);
  }
  const have = new Set((await db.select({ u: providers.baseUrl }).from(providers)).map((p) => p.u));
  const made: number[] = [];
  for (const p of keylessPresets()) {
    if (offered.has(p.id)) continue;
    offered.add(p.id);
    if (have.has(p.baseUrl)) continue;
    const [prov] = await db.insert(providers).values({ name: p.name, baseUrl: p.baseUrl, type: p.type, enabled: on }).returning();
    const known = knownLimits(p.baseUrl);
    const [acc] = await db
      .insert(accounts)
      .values({ providerId: prov!.id, label: p.name, authMethod: "none", enabled: on, encryptedCredential: encrypt(""), planKind: "free", modelAccess: "free", ...(known ? { rpm: known.rpm, rpd: known.rpd } : {}) })
      .returning();
    made.push(acc!.id);
  }
  await save(SEEDED_IDS, JSON.stringify([...offered]));
  return made;
}

/** Keyless accounts that have never had their model list fetched (for example one the provider was down for when it was added). */
export async function unsyncedKeylessAccounts(): Promise<number[]> {
  const rows = await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.authMethod, "none"), eq(accounts.enabled, true), sql`${accounts.modelsSyncedAt} is null`));
  return rows.map((r) => r.id);
}

/** Earlier checks switched off embedding, reranking and speech models for not answering chat. Switch them back on. */
export async function restoreNonChatModels() {
  const off = await db.select({ id: accountModels.id, model: accountModels.model }).from(accountModels).where(eq(accountModels.autoDisabled, true));
  const ids = off.filter((r) => !chats(r.model)).map((r) => r.id);
  if (ids.length) await db.update(accountModels).set({ enabled: true, autoDisabled: false, testStatus: null, testError: null, testedAt: null }).where(inArray(accountModels.id, ids));
  return ids.length;
}
