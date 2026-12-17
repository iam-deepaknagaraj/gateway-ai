// Downloads each provider's current site icon into public/logos/<preset-id>.png.
// Prefers the site's own high-resolution icon (apple-touch-icon), then Google's favicon service.
// Anything that isn't a real PNG is rejected. Re-run to refresh:  npm run logos
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises"

const SITES = {
  openai: "openai.com", anthropic: "anthropic.com", gemini: "gemini.google.com", mistral: "mistral.ai", xai: "x.ai",
  deepseek: "deepseek.com", cohere: "cohere.com", perplexity: "perplexity.ai", moonshot: "kimi.com", zai: "z.ai",
  qwen: "qwen.ai", minimax: "minimax.io", groq: "groq.com", cerebras: "cerebras.ai", sambanova: "sambanova.ai",
  together: "together.ai", fireworks: "fireworks.ai", deepinfra: "deepinfra.com", hyperbolic: "hyperbolic.ai",
  nebius: "nebius.com", novita: "novita.ai", siliconflow: "siliconflow.com", nvidia: "nvidia.com",
  huggingface: "huggingface.co", github: "github.com", openrouter: "openrouter.ai", vercel: "vercel.com",
  "cloudflare-aig": "cloudflare.com", llm7: "llm7.io", ovhcloud: "ovhcloud.com", kilo: "kilo.ai",
  pollinations: "pollinations.ai", ollama: "ollama.com", lmstudio: "lmstudio.ai", llamacpp: "ggml.ai", vllm: "vllm.ai", localai: "localai.io", jan: "jan.ai", llmgateway: "llmgateway.io", navy: "api.navy", llmapi: "llmapi.ai", nanogpt: "nano-gpt.com", neuralwatt: "neuralwatt.com", vultr: "vultr.com", sealion: "sea-lion.ai", qianfan: "cloud.baidu.com", infini: "infini-ai.com", siray: "siray.ai", agentrouter: "agentrouter.org", bytez: "bytez.com", ai21: "ai21.com", aihorde: "aihorde.net", poe: "poe.com", cline: "cline.bot", cometapi: "cometapi.com", ai302: "302.ai", upstage: "upstage.ai", writer: "writer.com", krutrim: "olakrutrim.com", doubao: "volcengine.com", stepfun: "stepfun.com", xiaomi: "mi.com", baichuan: "baichuan-ai.com", berget: "berget.ai", synthetic: "synthetic.new", modelscope: "modelscope.cn", giteeai: "ai.gitee.com", nous: "nousresearch.com", arliai: "arliai.com", codestral: "mistral.ai", aihubmix: "aihubmix.com", morph: "morphllm.com", spark: "xfyun.cn", cortecs: "cortecs.ai", ionet: "io.net", moark: "moark.ai", cloudrift: "cloudrift.ai", meta: "llama.com", longcat: "longcat.chat", publicai: "publicai.co", bazaarlink: "bazaarlink.ai", hackclub: "hackclub.com", inclusionai: "ant-ling.com", reka: "reka.ai", arcee: "arcee.ai", hunyuan: "hunyuan.tencent.com", ollamacloud: "ollama.com", scaleway: "scaleway.com", chutes: "chutes.ai", parasail: "parasail.io", friendli: "friendli.ai", inferencenet: "inference.net", gmi: "gmicloud.ai", nscale: "nscale.com", baseten: "baseten.co", atlascloud: "atlascloud.ai", venice: "venice.ai", mancer: "mancer.tech", sarvam: "sarvam.ai", inception: "inceptionlabs.ai", zenmux: "zenmux.ai", electronhub: "electronhub.ai", aimlapi: "aimlapi.com", glama: "glama.ai", requesty: "requesty.ai", helicone: "helicone.ai", "cloudflare-workers": "workers.cloudflare.com", zhipu: "bigmodel.cn", opencode: "opencode.ai", apillmfree: "apillmfree.com",
}

// Providers added later live in logo-sites.json (id -> website), so this list stays short.
const EXTRA = JSON.parse(await readFile(new URL("./logo-sites.json", import.meta.url), "utf8"))
Object.assign(SITES, EXTRA)

const isPng = (b) => b.length > 200 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
const pngSize = (b) => ({ w: b.readUInt32BE(16), h: b.readUInt32BE(20) })

async function get(url) {
  try {
    const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15000), headers: { "user-agent": "Mozilla/5.0 (ai-routes logo fetch)" } })
    if (!r.ok) return null
    const b = Buffer.from(await r.arrayBuffer())
    return isPng(b) ? b : null
  } catch {
    return null
  }
}

await mkdir(new URL("../public/logos/", import.meta.url), { recursive: true })
const only = process.argv[2]
for (const [id, site] of Object.entries(SITES)) {
  if (only && only !== id && !(only === "new" && id in EXTRA)) continue
  const tries = [
    [`https://${site}/apple-touch-icon.png`, "site icon"],
    [`https://www.${site}/apple-touch-icon.png`, "site icon"],
    [`https://www.google.com/s2/favicons?domain=${site}&sz=128`, "favicon service"],
  ]
  let done = false
  for (const [url, how] of tries) {
    const b = await get(url)
    if (!b) continue
    const { w, h } = pngSize(b)
    if (w < 32 || w !== h) continue // too small or not square
    await writeFile(new URL(`../public/logos/${id}.png`, import.meta.url), b)
    console.log(`ok   ${id.padEnd(15)} ${w}x${h} ${how}`)
    done = true
    break
  }
  if (!done) console.log(`FAIL ${id}`)
}

// The component matches providers to this list, so it is rewritten from what is actually on disk.
const files = (await readdir(new URL("../public/logos/", import.meta.url))).filter((f) => f.endsWith(".png")).map((f) => f.slice(0, -4)).sort()
const file = new URL("../src/components/provider-logo.tsx", import.meta.url)
const src = await readFile(file, "utf8")
await writeFile(file, src.replace(/const LOGO_FILES = \[.*?\]/, `const LOGO_FILES = ${JSON.stringify(files)}`))
console.log(`${files.length} logos listed`)
