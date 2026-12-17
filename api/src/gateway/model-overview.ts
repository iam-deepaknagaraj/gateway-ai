import { db } from "../db/client.js";
import { accountModels, accounts, providers } from "../db/schema.js";
import { accessAllows } from "../providers/types.js";
import { modelLimits, type ModelLimits } from "../providers/free-limits.js";

export interface WorkingModel {
  providerId: number;
  providerName: string;
  /** The name to send in requests: Provider/model. */
  name: string;
  model: string;
  free: boolean;
  /** "ok" = the last test passed; "untested" = switched on and not known to fail. */
  status: "ok" | "untested";
  testMs: number | null;
  testedAt: string | null;
  accounts: number;
  accountIds: number[];
  /** Size of the model's context window, when the provider says. */
  contextWindow: number | null;
  /** Limits the provider publishes for this model (free ones only), with the page they came from. */
  limits: ModelLimits | null;
}

/**
 * Every model the gateway can currently serve, across all providers: provider and account switched on, the model
 * switched on and available, inside the account's free/paid setting, and not failing its last test.
 */
export async function workingModels(): Promise<WorkingModel[]> {
  const [accs, provs, rows] = await Promise.all([db.select().from(accounts), db.select().from(providers), db.select().from(accountModels)]);
  const accById = new Map(accs.map((a) => [a.id, a]));
  const provById = new Map(provs.map((p) => [p.id, p]));
  const out = new Map<string, WorkingModel>();
  for (const r of rows) {
    const a = accById.get(r.accountId);
    const p = a ? provById.get(a.providerId) : undefined;
    if (!a || !p || !a.enabled || !p.enabled || !r.enabled || !r.available || r.testStatus === "fail") continue;
    const free = r.free ?? a.planKind === "free";
    if (!accessAllows(a.modelAccess, free)) continue;
    const key = `${p.id}:${r.model}`;
    const status = r.testStatus === "ok" ? "ok" : "untested";
    const prev = out.get(key);
    if (prev) {
      prev.accounts += 1;
      prev.accountIds.push(a.id);
      if (prev.status !== "ok" && status === "ok") Object.assign(prev, { status, testMs: r.testMs ?? null, testedAt: r.testedAt ? new Date(r.testedAt).toISOString() : null });
      continue;
    }
    out.set(key, {
      providerId: p.id,
      providerName: p.name,
      name: `${p.name}/${r.model}`,
      model: r.model,
      free,
      status,
      testMs: r.testMs ?? null,
      testedAt: r.testedAt ? new Date(r.testedAt).toISOString() : null,
      accounts: 1,
      accountIds: [a.id],
      contextWindow: r.contextWindow ?? null,
      limits: free ? modelLimits(p.baseUrl, r.model) : null,
    });
  }
  return [...out.values()].sort((x, y) => x.providerName.localeCompare(y.providerName) || x.model.localeCompare(y.model));
}
