import { ENGINES, stripAnsi, type Body, type EngineName } from "./engines.js";
import { MODES, getCompression, type CompressionSettings, type Mode } from "./settings.js";
import { recordRun } from "./stats.js";

/**
 * The prompt-compression pipeline. Fail-open: every engine runs on its own, and its result is thrown away if it threw, if it made
 * the request bigger, or if it fails the fidelity check (below). A request header may switch compression off or lower the mode,
 * never raise it. The last user turn is checked to be untouched, whatever an engine did.
 */
const ORDER: Record<Mode, EngineName[]> = {
  off: [],
  lossless: ["whitespace", "jsonCompact"],
  standard: ["whitespace", "jsonCompact", "toolFilter"],
  aggressive: ["whitespace", "jsonCompact", "toolFilter", "trim"],
};

export type EngineReport = { engine: EngineName; savedTokens: number; discarded?: "grew" | "fidelity" | "error" | "last-turn"; ms: number };
export type Compressed = { body: Body; mode: Mode; savedTokens: number; engines: EngineReport[]; header: string | null };

/** The mode that applies: the stored one, lowered (never raised) by the request's header. `on` means the stored mode. */
export function effectiveMode(configured: Mode, header: string | null | undefined): Mode {
  const h = (header ?? "").trim().toLowerCase();
  if (h === "" || h === "on") return configured;
  if (!MODES.includes(h as Mode)) return configured;
  return MODES.indexOf(h as Mode) < MODES.indexOf(configured) ? (h as Mode) : configured;
}

const estimate = (b: Body) => Math.round(JSON.stringify(b).length / 4);
const numbers = (s: string) => new Set(stripAnsi(s).match(/\d+(?:\.\d+)?/g) ?? []);
const messagesText = (b: Body) => (Array.isArray(b.messages) ? (b.messages as { content?: unknown }[]).map((m) => (typeof m.content === "string" ? m.content : "")).join("\n") : "");
const lastUser = (b: Body) => (Array.isArray(b.messages) ? JSON.stringify([...(b.messages as { role?: string }[])].reverse().find((m) => m.role === "user") ?? null) : "");
const ERROR_LINE = /\b(error|exception|traceback|fatal|failed|panic)\b/i;

/** Lossless engines must keep every number; the others must keep every error line and every number that sits on one. */
export function fidelityOk(before: Body, after: Body, lossless: boolean): boolean {
  const a = messagesText(before);
  const b = messagesText(after);
  const nb = numbers(b);
  if (lossless) return [...numbers(a)].every((n) => nb.has(n));
  const errors = stripAnsi(a).split("\n").filter((l) => ERROR_LINE.test(l));
  const kept = new Set(stripAnsi(b).split("\n"));
  const keptText = stripAnsi(b);
  return errors.every((l) => kept.has(l) || keptText.includes(l.trim()));
}

export function compress(body: Body, settings: CompressionSettings, header?: string | null, now = Date.now, record = true): Compressed {
  const mode = effectiveMode(settings.mode, header);
  const none: Compressed = { body, mode, savedTokens: 0, engines: [], header: null };
  if (mode === "off" || !Array.isArray(body.messages)) return none;
  // Large requests may use stronger engines when the operator asked for it (adaptive compression).
  const start = estimate(body);
  const boosted = settings.autoTriggerTokens != null && start >= settings.autoTriggerTokens && mode !== "aggressive" && header == null;
  const names = ORDER[boosted ? "aggressive" : mode].filter((n) => settings.engines[n]);
  const guard = lastUser(body);
  let cur = body;
  const reports: EngineReport[] = [];
  for (const name of names) {
    if (settings.targetTokens != null && estimate(cur) <= settings.targetTokens && ENGINES[name].lossless === false) continue; // the target is met
    const t0 = now();
    const engine = ENGINES[name];
    try {
      const r = engine.run(cur, { target: settings.targetTokens });
      if (r.savedTokens <= 0) {
        reports.push({ engine: name, savedTokens: 0, ms: now() - t0 });
        continue;
      }
      const why = JSON.stringify(r.body).length >= JSON.stringify(cur).length ? "grew" : !fidelityOk(cur, r.body, engine.lossless) ? "fidelity" : lastUser(r.body) !== guard ? "last-turn" : null;
      if (why) reports.push({ engine: name, savedTokens: 0, discarded: why, ms: now() - t0 });
      else {
        cur = r.body;
        reports.push({ engine: name, savedTokens: r.savedTokens, ms: now() - t0 });
      }
    } catch {
      reports.push({ engine: name, savedTokens: 0, discarded: "error", ms: now() - t0 });
    }
  }
  const savedTokens = reports.reduce((n, r) => n + r.savedTokens, 0);
  if (record) recordRun(reports);
  return { body: cur, mode, savedTokens, engines: reports, header: `${boosted ? "aggressive" : mode}; saved~=${savedTokens}` };
}

const DATE_MARK = "Current date:";

/**
 * Tells the model today's date (UTC) in its system message, because a model has no clock and otherwise guesses its training year.
 * Added once: a request that already says "Current date:" is left alone. The last user turn is never touched.
 */
export function withDate(body: Body, at: Date = new Date()): Body {
  if (!Array.isArray(body.messages)) return body;
  const line = `${DATE_MARK} ${at.toISOString().slice(0, 10)} (UTC).`;
  const messages = [...(body.messages as { role?: string; content?: unknown }[])];
  if (JSON.stringify(messages.filter((m) => m?.role === "system")).includes(DATE_MARK)) return body;
  const i = messages.findIndex((m) => m?.role === "system");
  if (i >= 0 && typeof messages[i].content === "string") messages[i] = { ...messages[i], content: `${messages[i].content}\n\n${line}` };
  else messages.unshift({ role: "system", content: line });
  return { ...body, messages };
}

/** Reads the stored settings and compresses; adds the date when that is switched on (an `off` header skips both). */
export async function compressRequest(body: Body, header?: string | null): Promise<Compressed> {
  const settings = await getCompression();
  const r = compress(body, settings, header);
  if (settings.injectDate && header?.trim().toLowerCase() !== "off") r.body = withDate(r.body);
  return r;
}
