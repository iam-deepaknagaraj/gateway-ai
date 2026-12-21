import { unsyncedKeylessAccounts } from "../db/maintenance.js";
import { kickAutoRoutes } from "./auto-routes.js";
import { syncAccountModels } from "./model-sync.js";

/** Fetch the models of each switched-on key-less provider that has none yet, then test them in the background. */
export async function fetchKeylessModels() {
  const todo = await unsyncedKeylessAccounts().catch(() => [] as number[]);
  for (const id of todo) await syncAccountModels(id).catch(() => undefined);
  if (todo.length) kickAutoRoutes(todo[todo.length - 1]!);
}
