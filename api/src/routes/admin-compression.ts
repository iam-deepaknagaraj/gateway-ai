import type { Hono } from "hono";
import { compress } from "../gateway/compression/pipeline.js";
import { MODES, getCompression, setCompression, type Mode } from "../gateway/compression/settings.js";
import { getDecision, setDecision } from "../gateway/engine/decision.js";
import { getFusion, setFusion } from "../gateway/fusion-settings.js";
import { compressionStats } from "../gateway/compression/stats.js";

/** Prompt compression: its settings, a dry run on a request you paste, and what it has saved since the server started. */
export function mountCompression(admin: Hono<any>) {
  admin.get("/settings/compression", async (c) => c.json({ ...(await getCompression()), modes: MODES }));
  admin.put("/settings/compression", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "Send a JSON object of settings" }, 400);
    return c.json({ ...(await setCompression(body)), modes: MODES });
  });
  // A dry run: nothing is sent anywhere and the statistics are not touched by what you preview.
  admin.post("/compression/preview", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { messages?: unknown; mode?: string } | null;
    if (!body || !Array.isArray(body.messages)) return c.json({ error: "Send {\"messages\": [...]} and optionally a mode" }, 400);
    const settings = await getCompression();
    const mode = MODES.includes(body.mode as Mode) ? (body.mode as Mode) : settings.mode === "off" ? "standard" : settings.mode;
    const out = compress({ messages: body.messages }, { ...settings, mode }, null, Date.now, false);
    return c.json({ mode: out.mode, savedTokens: out.savedTokens, engines: out.engines, messages: (out.body as { messages: unknown }).messages });
  });
  admin.get("/fusion", async (c) => c.json(await getFusion()));
  admin.put("/fusion", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "Send a JSON object of settings" }, 400);
    return c.json(await setFusion(body));
  });
  admin.get("/decision", async (c) => c.json(await getDecision()));
  admin.put("/decision", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "Send a JSON object of settings" }, 400);
    return c.json(await setDecision(body));
  });
  admin.get("/compression/stats", (c) => c.json(compressionStats()));
}
