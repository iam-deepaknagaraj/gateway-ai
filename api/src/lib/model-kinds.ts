// Guess what a model is from its id. Same rules as ui/src/lib/model-kinds.ts (the two projects are separate, so the file is copied).
export type Kind = "text" | "reasoning" | "vision" | "code" | "image" | "video" | "audio" | "embedding" | "safety"

export const KIND_ORDER: Kind[] = ["text", "reasoning", "vision", "code", "image", "video", "audio", "embedding", "safety"]
export const KIND_LABEL: Record<Kind, string> = { text: "Text", reasoning: "Reasoning", vision: "Vision", code: "Code", image: "Image", video: "Video", audio: "Audio", embedding: "Embedding", safety: "Safety" }

const NON_CHAT: [Kind, RegExp][] = [
  ["video", /video|veo[-\d]|sora|kling|wan[-\d.]*(t2v|i2v|video)?|cogvideo|runway|luma|seedance|pika|hailuo|\bt2v\b|\bi2v\b/],
  ["image", /image|flux|sdxl|stable-?diffusion|\bsd[-\d]|dall-?e|imagen|midjourney|recraft|ideogram|nano-banana|seedream|\bt2i\b|playground-v|kolors|cogview|hidream|qwen-image/],
  ["embedding", /embed|rerank|\bbge-|\be5-|gte-|nomic-|minilm|text-similarity/],
  ["audio", /eleven[-_]|whisper|tts|speech|audio|voice|transcri|\basr\b|\bstt\b|parakeet|canary|orpheus|kokoro|lyria|music/],
  ["safety", /moderat|guard|safety|shieldgemma|\bllama-guard/],
]

const VISION = /vision|-vl\b|-vl-|vl-|llava|pixtral|gemma-?[34]|gemini|gpt-?4o|gpt-?4\.1|gpt-?5|claude|omni|multimodal|maverick|scout|molmo|internvl|-v$|glm-?4\.?\d*v|ocr/
const REASONING = /(^|[^a-z])(r1|o1|o3|o4)([^a-z0-9]|$)|reason|think|qwq|magistral|gpt-oss|deepseek-(r|v3\.[2-9]|v4)|kimi-k2|glm-?[45]|qwen3|grok-[3-9]|gemini-(2\.5|[3-9])|claude-(opus|sonnet)-[4-9]|nemotron|phi-4-(reasoning|mini-reasoning)|\bk2\b|minimax-m/
const CODE = /cod(e|er|ex|estral)|devstral|starcoder|swe-|deepseek-coder|qwen.*coder/

/** One or more kinds. Non-chat models (image, video, audio, embeddings, safety) get just that kind; chat models are text plus any extras. */
export function modelKinds(id: string): Kind[] {
  const m = id.toLowerCase()
  for (const [kind, re] of NON_CHAT) if (re.test(m)) return [kind]
  const out: Kind[] = ["text"]
  if (REASONING.test(m)) out.push("reasoning")
  if (VISION.test(m)) out.push("vision")
  if (CODE.test(m)) out.push("code")
  return out
}
