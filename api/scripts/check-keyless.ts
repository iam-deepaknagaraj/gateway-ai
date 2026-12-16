// Re-tests every no-auth preset live: lists its models and sends one real chat message, both with no
// Authorization header. Run:  npm run check:keyless   (add a preset id to test just one)
import { PRESETS } from "../src/providers/presets.js";
import { getAdapter } from "../src/providers/registry.js";

const only = process.argv[2];
let bad = 0;
for (const p of PRESETS.filter((x) => !x.requiresKey && (!only || x.id === only))) {
  const a = getAdapter(p.type);
  try {
    const models = await a.listModelInfo(p.baseUrl, "");
    const ids = models.map((m) => m.id);
    // prefer models marked free, and skip obvious non-chat ones
    const pool = models.filter((m) => !/image|embed|whisper|tts|stable|flux|audio|rerank|diffusion/i.test(m.id));
    const pick = (pool.find((m) => m.free) ?? pool[0])?.id;
    if (!pick) throw new Error("no chat model found");
    const res = await a.chat({ baseUrl: p.baseUrl, apiKey: "", model: pick, body: { messages: [{ role: "user", content: "Reply with: pong" }], stream: false, max_tokens: 24 }, signal: AbortSignal.timeout(60_000) });
    const j: any = await res.json().catch(() => null);
    const reply = j?.choices?.[0]?.message?.content;
    if (res.ok && j?.choices?.length) console.log(`ok    ${p.id.padEnd(13)} ${String(ids.length).padStart(3)} models, ${pick} -> ${String(reply ?? "(reasoning only)").slice(0, 40).replace(/\s+/g, " ")}`);
    else {
      bad++;
      console.log(`FAIL  ${p.id.padEnd(13)} ${ids.length} models, ${pick} -> HTTP ${res.status} ${JSON.stringify(j?.error ?? j).slice(0, 120)}`);
    }
  } catch (e) {
    bad++;
    console.log(`FAIL  ${p.id.padEnd(13)} ${e instanceof Error ? e.message : e}`);
  }
}
process.exit(bad ? 1 : 0);
