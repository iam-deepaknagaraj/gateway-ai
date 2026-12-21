import { and, eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import { modelCatalog } from "../../db/schema.js";

/**
 * Learning a real limit from an error. When a provider rejects a request and says what its limit is
 * ("... on tokens per minute (TPM): Limit 30000, Requested 33476"), keep it so the next pre-check stops us before the
 * provider has to. It only ever tightens (fills an empty limit or lowers one): a ceiling that was hit means our check let too
 * much through, never too little. Both "Limit N" and a confident axis are needed; nothing is guessed.
 */
export type LimitKind = "tpd" | "otpm" | "itpm" | "tpm" | "rpd" | "rpm";
export type ParsedLimit = { kind: LimitKind; limit: number };

// the order matters: day before minute, tokens before requests
const AXES: [LimitKind, RegExp][] = [
  ["tpd", /tokens per day|\(tpd\)|\btpd\b/i],
  ["otpm", /output tokens per minute|\botpm\b/i],
  ["itpm", /input tokens per minute|\bitpm\b/i],
  ["tpm", /tokens per minute|\(tpm\)|\btpm\b/i],
  ["rpd", /requests per day|\(rpd\)|\brpd\b/i],
  ["rpm", /requests per minute|\(rpm\)|\brpm\b/i],
];

export function parseProviderLimit(message: string): ParsedLimit | null {
  const m = /\blimit\b\D{0,12}?(\d[\d,_]*)/i.exec(message);
  if (!m) return null;
  const limit = Number(m[1]!.replace(/[,_]/g, ""));
  if (!Number.isFinite(limit) || limit <= 0) return null;
  const axis = AXES.find(([, re]) => re.test(message));
  return axis ? { kind: axis[0], limit } : null;
}

/** Pure: the limit to keep. null = leave it as it is. */
export const tightenLimit = (current: number | null | undefined, learned: number): number | null => (current == null || learned < current ? learned : null);

const COLUMN = { tpd: "tpd", tpm: "tpm", itpm: "tpm", rpd: "rpd", rpm: "rpm" } as const;

/** Store what the error said on the model's catalog row (a derived row is created if there is none). Returns what was written. */
export async function learnLimitFromError(platform: string, modelId: string, message: string): Promise<{ column: "tpd" | "tpm" | "rpd" | "rpm"; limit: number } | null> {
  const parsed = parseProviderLimit(message);
  if (!parsed || parsed.kind === "otpm") return null; // output tokens per minute has no column
  const column = COLUMN[parsed.kind];
  const [row] = await db.select().from(modelCatalog).where(and(eq(modelCatalog.platform, platform), eq(modelCatalog.modelId, modelId), eq(modelCatalog.endpointScope, "")));
  const next = tightenLimit(row?.[column], parsed.limit);
  if (next == null) return null;
  if (!row) await db.insert(modelCatalog).values({ platform, modelId, endpointScope: "", [column]: next, source: "derived" }).onConflictDoNothing();
  else await db.update(modelCatalog).set({ [column]: next, updatedAt: new Date() }).where(eq(modelCatalog.id, row.id));
  return { column, limit: next };
}

