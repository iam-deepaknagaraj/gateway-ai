import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/client.js";
import { accountModels } from "../db/schema.js";
import { decrypt } from "../lib/crypto.js";
import { getAdapter } from "../providers/registry.js";
import { accessAllows, isFreeModel, type ModelInfo } from "../providers/types.js";
import { withAccountProxy } from "../lib/egress.js";

type Acc = { id: number; modelAccess: string; planKind: string; encryptedCredential: string; authMethod?: string | null; proxyEncrypted?: string | null };
type Prov = { type: string; baseUrl: string };

const TTL = 5 * 60_000;
const cache = new Map<number, { at: number; infos: Map<string, ModelInfo> }>();
export const clearModelInfoCache = () => cache.clear();

async function infosFor(acc: Acc, prov: Prov) {
  const hit = cache.get(acc.id);
  if (hit && Date.now() - hit.at < TTL) return hit.infos;
  const list = await withAccountProxy(acc, () => getAdapter(prov.type).listModelInfo(prov.baseUrl, decrypt(acc.encryptedCredential), acc.authMethod));
  const infos = new Map(list.map((m) => [m.id, m]));
  cache.set(acc.id, { at: Date.now(), infos });
  return infos;
}

/**
 * May this account serve this model, given its "free only / paid only" setting?
 * Accounts set to "any" never touch the network. If the model list can't be fetched we refuse
 * (fail closed), because guessing wrong on "free only" could spend money.
 */
export async function modelAllowed(acc: Acc, prov: Prov, model: string): Promise<boolean> {
  if (acc.modelAccess === "any") return true;
  try {
    const infos = await infosFor(acc, prov);
    return accessAllows(acc.modelAccess, isFreeModel(infos.get(model), acc.planKind));
  } catch {
    return false;
  }
}

/** Keep only the models this account may serve (used for /v1/models). */
export function filterByAccess(acc: Acc, list: ModelInfo[]) {
  return list.filter((m) => accessAllows(acc.modelAccess, isFreeModel(m, acc.planKind)));
}

/** "accountId:model" for every model the user switched off on these accounts. */
export async function disabledModels(accountIds: number[]) {
  const out = new Set<string>();
  if (!accountIds.length) return out;
  const rows = await db
    .select({ a: accountModels.accountId, m: accountModels.model })
    .from(accountModels)
    .where(and(inArray(accountModels.accountId, accountIds), eq(accountModels.enabled, false)));
  for (const r of rows) out.add(`${r.a}:${r.m}`);
  return out;
}
