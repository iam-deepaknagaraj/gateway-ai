import {
  siAnthropic, siDeepseek, siGithub, siGooglegemini, siHuggingface, siMinimax, siMistralai, siMoonshotai, siNvidia, siOpenrouter, siPerplexity, siQwen, siVercel,
} from "simple-icons"
import { useState } from "react"
import { cn } from "@/lib/utils"

type Icon = { path: string; hex: string }

// Brand marks from simple-icons (CC0) where one exists, keyed by preset id.
const ICONS: Record<string, Icon> = {
  anthropic: siAnthropic,
  gemini: siGooglegemini,
  mistral: siMistralai,
  deepseek: siDeepseek,
  perplexity: siPerplexity,
  moonshot: siMoonshotai,
  qwen: siQwen,
  minimax: siMinimax,
  nvidia: siNvidia,
  huggingface: siHuggingface,
  github: siGithub,
  openrouter: siOpenrouter,
  vercel: siVercel,
  // other editions of the same brand
  kimicode: siMoonshotai,
  moonshotcn: siMoonshotai,
  minimaxcn: siMinimax,
}

// Accent colours for providers without a published mark: shown as a coloured monogram instead.
const COLORS: Record<string, string> = {
  openai: "10A37F", xai: "111111", cohere: "39594D", zai: "3859FF", groq: "F55036", cerebras: "F15A29", sambanova: "EE7624",
  together: "0F6FFF", fireworks: "6720FF", deepinfra: "2F6BFF", hyperbolic: "6D28D9", nebius: "1E40AF", novita: "10B981",
  siliconflow: "7C3AED", llm7: "7C3AED", ovhcloud: "123F6D", kilo: "F8E71C", pollinations: "A855F7",
}

const luminance = (hex: string) => {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

// Real site icons downloaded by `npm run logos` into public/logos/<id>.png. The rest use the vector marks above.
const LOGO_FILES = ["abacus","agnes","ai21","ai302","aihorde","aihubmix","aimlapi","ainative","aionlabs","airforce","anthropic","anyapi","apillmfree","arcee","arliai","asi1","atlascloud","avian","bai","baichuan","baseten","bazaarlink","berget","braintrust","byteplus","bytez","cerebras","cheapllm","chutes","cline","clod","cloudflare-aig","cloudflare-workers","cloudrift","codestral","cohere","cometapi","cortecs","dashscope-cn","deepinfra","deepseek","digitalocean","dmxapi","dockermr","doubao","dreamprompting","electronhub","fastrouter","featherless","fireworks","freemodel","friendli","gemini","giteeai","github","gizmo","glama","gmi","groq","hackclub","helicone","hpcai","huggingface","hunyuan","hyperbolic","inception","inclusionai","inferbase","inferencenet","ionet","ionos","jan","jiekou","kado","kilo","kiosapi","koboldcpp","krutrim","lemonade","lemonfox","litellm","lkeap","llm7","llmapi","llmgateway","llmtr","lmstudio","localai","longcat","lucidity","mancer","meganova","meldport","meta","minimax-cn","mistral","moark","modelscope","moonshot-cn","morph","munito","nabh","naga","nanogpt","naver","navy","nebius","neuralwatt","nous","novai","novita","nscale","ocoolai","ollama","ollamacloud","openai","opencode","openrouter","ovhcloud","parasail","perplexity","plugsky","poe","pollinations","publicai","qianfan","reka","requesty","router9","sakana","sambanova","sarvam","scaleway","sealion","sensenova","septor","sglang","siliconflow","simplellm","siray","sophnet","spark","stackit","stepfun","synthetic","tabbyapi","tensorix","tetrate","together","tokenflux","tokenreply","typhoon","upstage","venice","vercel","verda","vllm","vultr","wandb","writer","xai","xiaomi","xinference","zai","zai-coding","zenmux","zhipu","zro"]
/** The few sites that only publish a vector icon. */
const SVG_LOGOS = new Set(["freeinference","iteracompute","powertokens"])
const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "")
const LOGO_KEYS = [...LOGO_FILES, ...SVG_LOGOS].map((f) => [f, norm(f)] as const).sort((a, b) => b[1].length - a[1].length)
/** Match a preset id or a provider name ("Cloudflare AI Gateway", "Moonshot (Kimi)") to a downloaded logo. */
function logoFile(id: string | undefined, name: string) {
  const k = norm(id ?? name)
  const n = norm(name)
  return LOGO_KEYS.find(([, key]) => key === k)?.[0] ?? LOGO_KEYS.find(([, key]) => key.length >= 4 && (n.startsWith(key) || n.includes(key)))?.[0]
}

/** Square logo tile for a provider preset (or any provider name). Never a broken image: falls back to a monogram. */
/** Logos drawn in white, which would vanish on the white tile. */
const WHITE_MARKS = new Set(["llmgateway"])

export function ProviderLogo({ id, name, className }: { id?: string; name: string; className?: string }) {
  const key = (id ?? name).toLowerCase().replace(/[^a-z0-9]/g, "")
  const file = logoFile(id, name)
  const [broken, setBroken] = useState(false)
  const icon = ICONS[key] ?? Object.entries(ICONS).find(([k]) => name.toLowerCase().includes(k))?.[1]
  const box = cn("flex size-9 shrink-0 items-center justify-center rounded-lg", className)
  if (file && !broken) {
    return (
      <span className={cn(box, "bg-white p-1 ring-1 ring-border")} aria-hidden>
        <img src={`/logos/${file}.${SVG_LOGOS.has(file) ? "svg" : "png"}`} alt="" loading="lazy" className={cn("size-full rounded-md object-contain", WHITE_MARKS.has(file) && "invert")} onError={() => setBroken(true)} />
      </span>
    )
  }
  if (icon) {
    const dark = luminance(icon.hex) < 0.3 // near-black marks would vanish in dark mode: use the text colour
    return (
      <span className={cn(box, "bg-muted")} style={dark ? undefined : { backgroundColor: `#${icon.hex}1f` }} aria-hidden>
        <svg viewBox="0 0 24 24" className="size-5" fill={dark ? "currentColor" : `#${icon.hex}`}>
          <path d={icon.path} />
        </svg>
      </span>
    )
  }
  const color = COLORS[key] ?? "64748B"
  return (
    <span className={cn(box, "text-sm font-semibold text-white")} style={{ backgroundColor: `#${color}` }} aria-hidden>
      {name.trim()[0]?.toUpperCase()}
    </span>
  )
}
