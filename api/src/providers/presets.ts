// One-click provider presets. Everything except Anthropic speaks OpenAI-compatible HTTP.
// Base URLs are the providers' documented OpenAI-compatible endpoints. They can be edited later, and any
// endpoint not listed here can be added as a custom provider.
import { PRESET_INFO, presetMeta, type PresetMeta } from "./preset-info.js";

export type PresetCategory = "frontier" | "inference" | "aggregator" | "keyless" | "local";

export interface Preset extends Partial<PresetMeta> {
  id: string;
  name: string;
  type: "openai-compat" | "anthropic" | "ollama" | "keyless" | "keyless-token" | "cloudflare-aig" | "cloudflare-workers";
  baseUrl: string;
  /** false = works anonymously: no account, no API key. */
  requiresKey: boolean;
  category: PresetCategory;
  /** Has a free tier, free credits or free models (terms change: check the provider). */
  freeTier?: boolean;
  note?: string;
  /** What the provider is, in a sentence or two. */
  description?: string;
  /** Homepage. */
  website?: string;
  /** Where to create an API key. */
  keyUrl?: string;
  /** Values the user fills in; each {key} in baseUrl is replaced by it (e.g. a Cloudflare account id). */
  params?: { key: string; label: string; placeholder?: string }[];
}

const key = (p: Omit<Preset, "type" | "requiresKey"> & { type?: Preset["type"] }): Preset => ({ type: "openai-compat", requiresKey: true, ...p });
const keyless = (p: Omit<Preset, "type" | "requiresKey" | "category"> & { type?: Preset["type"] }): Preset => ({ type: "keyless", requiresKey: false, category: "keyless", ...p });

/** Open-source runners on your own machine: free, no key, never leaves your computer. (In Docker, use host.docker.internal instead of localhost.) */
const local = (p: Omit<Preset, "type" | "requiresKey" | "category" | "freeTier">): Preset => ({ type: "keyless", requiresKey: false, category: "local", freeTier: true, ...p });

const BASE_PRESETS: Preset[] = [
  // Needs your own IDs in the URL, so adding it asks for them
  key({
    id: "cloudflare-aig",
    name: "Cloudflare AI Gateway",
    type: "cloudflare-aig",
    baseUrl: "https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_id}/compat",
    category: "aggregator",
    freeTier: true,
    note: "Unified API in front of OpenAI, Anthropic, Workers AI, Gemini, Groq and more. Models are named provider/model. Asks for your account and gateway IDs",
    params: [
      { key: "account_id", label: "Cloudflare account ID", placeholder: "32-character account ID" },
      { key: "gateway_id", label: "Gateway ID", placeholder: "my-gateway" },
    ],
  }),
  key({
    id: "cloudflare-workers",
    name: "Cloudflare Workers AI",
    type: "cloudflare-workers",
    baseUrl: "https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1",
    category: "inference",
    freeTier: true,
    note: "Open-weight models (Llama, Qwen, Gemma, Mistral, gpt-oss) on Cloudflare. Needs an API token and your account ID. Free: 10,000 neurons a day",
    params: [{ key: "account_id", label: "Cloudflare account ID", placeholder: "32-character account ID" }],
  }),
  // Model makers
  key({ id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", category: "frontier" }),
  key({ id: "anthropic", name: "Anthropic", type: "anthropic", baseUrl: "https://api.anthropic.com/v1", category: "frontier", note: "Native Messages API, translated to OpenAI format" }),
  key({ id: "gemini", name: "Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", category: "frontier", freeTier: true, note: "Google's OpenAI-compatible endpoint" }),
  key({ id: "mistral", name: "Mistral", baseUrl: "https://api.mistral.ai/v1", category: "frontier", freeTier: true }),
  key({ id: "xai", name: "xAI", baseUrl: "https://api.x.ai/v1", category: "frontier", note: "Grok models" }),
  key({ id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", category: "frontier" }),
  key({ id: "cohere", name: "Cohere", baseUrl: "https://api.cohere.ai/compatibility/v1", category: "frontier", freeTier: true, note: "Compatibility API; trial key is rate limited" }),
  key({ id: "perplexity", name: "Perplexity", baseUrl: "https://api.perplexity.ai", category: "frontier", note: "Search-grounded Sonar models" }),
  key({ id: "moonshot", name: "Moonshot (Kimi)", baseUrl: "https://api.moonshot.ai/v1", category: "frontier" }),
  key({ id: "zai", name: "Z.ai (GLM)", baseUrl: "https://api.z.ai/api/paas/v4", category: "frontier", note: "Zhipu GLM models" }),
  key({ id: "qwen", name: "Alibaba Qwen", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", category: "frontier", note: "DashScope, international endpoint" }),
  key({ id: "zhipu", name: "Zhipu BigModel", baseUrl: "https://open.bigmodel.cn/api/paas/v4", category: "frontier", freeTier: true, note: "China endpoint (open.bigmodel.cn). GLM Flash models are free under concurrency limits" }),
  key({ id: "minimax", name: "MiniMax", baseUrl: "https://api.minimax.io/v1", category: "frontier" }),

  // Fast / open-model inference hosts
  key({ id: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", category: "inference", freeTier: true }),
  key({ id: "cerebras", name: "Cerebras", baseUrl: "https://api.cerebras.ai/v1", category: "inference", freeTier: true }),
  key({ id: "sambanova", name: "SambaNova", baseUrl: "https://api.sambanova.ai/v1", category: "inference", freeTier: true }),
  key({ id: "together", name: "Together AI", baseUrl: "https://api.together.xyz/v1", category: "inference" }),
  key({ id: "fireworks", name: "Fireworks AI", baseUrl: "https://api.fireworks.ai/inference/v1", category: "inference" }),
  key({ id: "deepinfra", name: "DeepInfra", baseUrl: "https://api.deepinfra.com/v1/openai", category: "inference" }),
  key({ id: "hyperbolic", name: "Hyperbolic", baseUrl: "https://api.hyperbolic.xyz/v1", category: "inference" }),
  key({ id: "nebius", name: "Nebius AI Studio", baseUrl: "https://api.studio.nebius.com/v1", category: "inference" }),
  key({ id: "novita", name: "Novita AI", baseUrl: "https://api.novita.ai/v3/openai", category: "inference" }),
  key({ id: "siliconflow", name: "SiliconFlow", baseUrl: "https://api.siliconflow.com/v1", category: "inference", freeTier: true }),
  key({ id: "nvidia", name: "NVIDIA NIM", baseUrl: "https://integrate.api.nvidia.com/v1", category: "inference", freeTier: true, note: "Free credits for development" }),
  key({ id: "huggingface", name: "Hugging Face", baseUrl: "https://router.huggingface.co/v1", category: "inference", freeTier: true, note: "Inference Providers router; token needs inference permission" }),

  key({ id: "ollamacloud", name: "Ollama Cloud", baseUrl: "https://ollama.com/v1", category: "inference", freeTier: true, note: "Ollama's hosted open models (gpt-oss, DeepSeek, Qwen, GLM...). Free tier with usage limits; API key from ollama.com" }),
  key({ id: "scaleway", name: "Scaleway Generative APIs", baseUrl: "https://api.scaleway.ai/v1", category: "inference", freeTier: true, note: "EU-hosted open models; includes a free token allowance for new accounts" }),
  key({ id: "chutes", name: "Chutes", baseUrl: "https://llm.chutes.ai/v1", category: "inference", note: "Decentralised GPU network serving open models, many in TEEs" }),
  key({ id: "parasail", name: "Parasail", baseUrl: "https://api.parasail.io/v1", category: "inference", note: "Open-weight models on demand" }),
  key({ id: "friendli", name: "FriendliAI", baseUrl: "https://api.friendli.ai/serverless/v1", category: "inference", note: "Serverless endpoints for open models" }),
  key({ id: "inferencenet", name: "Inference.net", baseUrl: "https://api.inference.net/v1", category: "inference", note: "Low-cost open model inference" }),
  key({ id: "gmi", name: "GMI Cloud", baseUrl: "https://api.gmi-serving.com/v1", category: "inference", note: "GPU cloud with open and proprietary models" }),
  key({ id: "nscale", name: "Nscale", baseUrl: "https://inference.api.nscale.com/v1", category: "inference", note: "EU GPU cloud serverless inference" }),
  key({ id: "baseten", name: "Baseten", baseUrl: "https://inference.baseten.co/v1", category: "inference", note: "Model APIs for popular open models" }),
  key({ id: "atlascloud", name: "Atlas Cloud", baseUrl: "https://api.atlascloud.ai/v1", category: "inference", note: "Open and frontier models behind one API" }),
  key({ id: "venice", name: "Venice", baseUrl: "https://api.venice.ai/api/v1", category: "inference", note: "Privacy-focused, uncensored open models. Anonymous calls need crypto payment, so use an API key" }),
  key({ id: "mancer", name: "Mancer", baseUrl: "https://neuro.mancer.tech/oai/v1", category: "inference", note: "Roleplay and creative-writing open models" }),
  key({ id: "sarvam", name: "Sarvam AI", baseUrl: "https://api.sarvam.ai/v1", category: "frontier", note: "Indian-language models" }),
  key({ id: "inception", name: "Inception (Mercury)", baseUrl: "https://api.inceptionlabs.ai/v1", category: "frontier", note: "Diffusion LLMs (Mercury): very fast generation" }),

  key({ id: "longcat", name: "LongCat (Meituan)", baseUrl: "https://api.longcat.chat/openai/v1", category: "frontier", freeTier: true, note: "Public beta with a large free daily token allowance (LongCat models)" }),
  key({ id: "publicai", name: "PublicAI", baseUrl: "https://api.publicai.co/v1", category: "inference", freeTier: true, note: "Free community inference (sovereign/multilingual open models, ~20 requests/min). Needs a free key from platform.publicai.co" }),
  key({ id: "bazaarlink", name: "BazaarLink", baseUrl: "https://bazaarlink.ai/api/v1", category: "aggregator", freeTier: true, note: "Aggregator with a permanent free tier (the auto:free model routes to free models)" }),
  key({ id: "hackclub", name: "Hack Club AI", baseUrl: "https://ai.hackclub.com/proxy/v1", category: "aggregator", freeTier: true, note: "Free for Hack Club members (sign in at ai.hackclub.com to get a key); 500+ models" }),
  key({ id: "inclusionai", name: "InclusionAI (Ant Ling)", baseUrl: "https://api.ant-ling.com/v1", category: "frontier", freeTier: true, note: "Ant Group's Ling/Ring models; free daily token allowance" }),
  key({ id: "reka", name: "Reka", baseUrl: "https://api.reka.ai/v1", category: "frontier", note: "Reka and open models, pay as you go: add credit first. Key from developer.reka.ai" }),
  key({ id: "arcee", name: "Arcee AI", baseUrl: "https://api.arcee.ai/api/v1", category: "frontier", note: "Trinity models. Also free via OpenRouter's :free tier" }),
  key({ id: "hunyuan", name: "Tencent Hunyuan", baseUrl: "https://api.hunyuan.cloud.tencent.com/v1", category: "frontier", freeTier: true, note: "hunyuan-lite is permanently free (limited concurrency)" }),
  key({ id: "meta", name: "Meta Model API", baseUrl: "https://api.meta.ai/v1", category: "frontier", note: "Meta's Muse models, pay as you go. Key (starts with LLM_) from dev.meta.ai" }),
  key({ id: "modelscope", name: "ModelScope", baseUrl: "https://api-inference.modelscope.cn/v1", category: "inference", freeTier: true, note: "Alibaba's model hub: free daily API quota on popular open models (token from modelscope.cn)" }),
  key({ id: "giteeai", name: "Gitee AI", baseUrl: "https://ai.gitee.com/v1", category: "inference", freeTier: true, note: "Chinese open-model host with free models (names ending -Free)" }),
  key({ id: "nous", name: "Nous Portal", baseUrl: "https://inference-api.nousresearch.com/v1", category: "frontier", freeTier: true, note: "Nous Research (Hermes) plus many models; small monthly free credit, some :free models" }),
  key({ id: "arliai", name: "ArliAI", baseUrl: "https://api.arliai.com/v1", category: "inference", freeTier: true, note: "Open and roleplay models; has a free plan" }),
  key({ id: "codestral", name: "Mistral Codestral", baseUrl: "https://codestral.mistral.ai/v1", category: "frontier", freeTier: true, note: "Free Codestral key for coding use (separate from the main Mistral key; from console.mistral.ai)" }),
  key({ id: "aihubmix", name: "AiHubMix", baseUrl: "https://aihubmix.com/v1", category: "aggregator", freeTier: true, note: "600+ models behind one key; includes -free models" }),
  key({ id: "morph", name: "Morph", baseUrl: "https://api.morphllm.com/v1", category: "frontier", freeTier: true, note: "Fast code-editing models; free tier of 200 requests/month" }),
  key({ id: "spark", name: "iFlytek Spark", baseUrl: "https://spark-api-open.xf-yun.com/v1", category: "frontier", freeTier: true, note: "Spark Lite is permanently free (rate-limited). Use APIPassword as the key" }),
  key({ id: "cortecs", name: "Cortecs", baseUrl: "https://api.cortecs.ai/v1", category: "aggregator", note: "EU-hosted inference router with GDPR-friendly routing" }),
  key({ id: "ionet", name: "io.net Intelligence", baseUrl: "https://api.intelligence.io.solutions/api/v1", category: "inference", note: "Decentralised GPU network serving open models" }),
  key({ id: "moark", name: "Moark (Gitee AI Global)", baseUrl: "https://api.moark.ai/v1", category: "inference", note: "Open and Chinese models; international endpoint" }),
  key({ id: "cloudrift", name: "CloudRift", baseUrl: "https://inference.cloudrift.ai/v1", category: "inference", note: "Low-cost GPU inference for open models" }),
  key({ id: "poe", name: "Poe", baseUrl: "https://api.poe.com/v1", category: "aggregator", freeTier: true, note: "Poe API: ~280 bots and models on one key, paid from your Poe points (free daily allowance)" }),
  key({ id: "cline", name: "Cline", baseUrl: "https://api.cline.bot/v1", category: "aggregator", freeTier: true, note: "Cline's hosted gateway; includes free models for signed-in users" }),
  key({ id: "cometapi", name: "CometAPI", baseUrl: "https://api.cometapi.com/v1", category: "aggregator", freeTier: true, note: "500+ models behind one key; free starter credit" }),
  key({ id: "ai302", name: "302.AI", baseUrl: "https://api.302.ai/v1", category: "aggregator", note: "Pay-per-use aggregator with 300+ models" }),
  key({ id: "upstage", name: "Upstage Solar", baseUrl: "https://api.upstage.ai/v1", category: "frontier", freeTier: true, note: "Solar models; free starter credit for new accounts" }),
  key({ id: "writer", name: "Writer Palmyra", baseUrl: "https://api.writer.com/v1", category: "frontier", note: "Enterprise Palmyra models" }),
  key({ id: "krutrim", name: "Krutrim", baseUrl: "https://cloud.olakrutrim.com/v1", category: "frontier", freeTier: true, note: "Ola's Indian-language models with a free tier" }),
  key({ id: "doubao", name: "Doubao (Volcengine Ark)", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", category: "frontier", freeTier: true, note: "ByteDance's Doubao models; welcome token quota per model" }),
  key({ id: "stepfun", name: "StepFun", baseUrl: "https://api.stepfun.com/v1", category: "frontier", note: "Step models with long context and vision" }),
  key({ id: "xiaomi", name: "Xiaomi MiMo", baseUrl: "https://api.xiaomimimo.com/v1", category: "frontier", note: "Xiaomi's MiMo reasoning models" }),
  key({ id: "baichuan", name: "Baichuan", baseUrl: "https://api.baichuan-ai.com/v1", category: "frontier", note: "Baichuan's Chinese-language models; trial credit" }),
  key({ id: "berget", name: "Berget AI", baseUrl: "https://api.berget.ai/v1", category: "inference", note: "Swedish, EU-hosted open models" }),
  key({ id: "synthetic", name: "Synthetic", baseUrl: "https://api.synthetic.new/v1", category: "inference", note: "Subscription access to open coding models, private by default" }),
  // Aggregators
  key({ id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", category: "aggregator", freeTier: true, note: "Hundreds of models; has free ones" }),
  key({ id: "opencode", name: "OpenCode Zen", baseUrl: "https://opencode.ai/zen/v1", category: "aggregator", note: "Curated coding models, pay as you go. Free models only work inside OpenCode: anonymous API calls are refused (tested)" }),
  key({ id: "zenmux", name: "ZenMux", baseUrl: "https://zenmux.ai/api/v1", category: "aggregator", freeTier: true, note: "One key for many providers; includes some free models (names ending -free)" }),
  key({ id: "electronhub", name: "Electron Hub", baseUrl: "https://api.electronhub.ai/v1", category: "aggregator", freeTier: true, note: "Hundreds of models behind one key; includes :free models" }),
  key({ id: "aimlapi", name: "AI/ML API", baseUrl: "https://api.aimlapi.com/v1", category: "aggregator", note: "1,500+ models behind one key" }),
  key({ id: "glama", name: "Glama Gateway", baseUrl: "https://glama.ai/api/gateway/openai/v1", category: "aggregator", note: "Gateway over many model providers" }),
  key({ id: "requesty", name: "Requesty", baseUrl: "https://router.requesty.ai/v1", category: "aggregator", note: "LLM router with fallbacks and caching" }),
  key({ id: "helicone", name: "Helicone AI Gateway", baseUrl: "https://ai-gateway.helicone.ai/v1", category: "aggregator", note: "Gateway with built-in observability" }),
  key({ id: "vercel", name: "Vercel AI Gateway", baseUrl: "https://ai-gateway.vercel.sh/v1", category: "aggregator" }),

  // Hosted and anonymous: no account or key. Free public tiers with tight limits; prompts may be logged or
  // handled by third parties, so don't send confidential data. These services change often: run
  // `npm run check:keyless` in api/ to re-test them, and edit the URL under Providers if one moves.
  // Last tested live 2026-12-15 (model list + a real chat call, no Authorization header).
  keyless({ id: "pollinations", name: "Pollinations", baseUrl: "https://text.pollinations.ai/openai", freeTier: true, note: "Anonymous tier, one model (openai-fast). Very tight: 1 reply per 45 s per network, and sometimes flaky" }),
  keyless({ id: "kilo", name: "Kilo Gateway", baseUrl: "https://api.kilo.ai/api/gateway", freeTier: true, note: "Anonymous ~200 requests/hour per IP; only the free models (names ending :free, or kilo-auto/free) work. Prompts may be logged" }),
  keyless({ id: "ovhcloud", name: "OVHcloud AI Endpoints", baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1", freeTier: true, note: "Anonymous, 2 requests/minute per IP and model. Open-weight models; EU hosted, not stored" }),
  keyless({ id: "aihorde", name: "AI Horde", baseUrl: "https://oai.aihorde.net/v1", freeTier: true, note: "Community-run: volunteers' GPUs answer, so it can be slow and prompts are seen by them. ~20 open models, lowest queue priority" }),
  keyless({ id: "apillmfree", name: "APILLMFree", baseUrl: "https://api.apillmfree.com/v1", freeTier: true, note: "One model (free-ai). Operator unknown and advertised as uncensored: don't send anything private" }),
  keyless({ id: "llm7", name: "LLM7", type: "keyless-token", baseUrl: "https://api.llm7.io/v1", freeTier: true, note: "Only a few small models work anonymously (tiny allowance); most need an LLM7 API key and are pay-as-you-go. Add a key on the account" }),
  local({ id: "ollama", name: "Ollama (local)", baseUrl: "http://localhost:11434/v1", note: "Runs models on your own computer. Start it, pull a model (ollama pull llama3.2), and it appears here" }),
  local({ id: "lmstudio", name: "LM Studio (local)", baseUrl: "http://localhost:1234/v1", note: "Start the local server inside LM Studio and load a model" }),
  local({ id: "llamacpp", name: "llama.cpp server (local)", baseUrl: "http://localhost:8080/v1", note: "llama-server -m model.gguf --port 8080" }),
  local({ id: "vllm", name: "vLLM (local)", baseUrl: "http://localhost:8000/v1", note: "vllm serve <model>. Needs a GPU machine" }),
  local({ id: "localai", name: "LocalAI (local)", baseUrl: "http://localhost:8081/v1", note: "Drop-in OpenAI-compatible server; edit the port if you changed it" }),
  local({ id: "jan", name: "Jan (local)", baseUrl: "http://localhost:1337/v1", note: "Turn on the local API server in Jan's settings" }),
  // Added 2026-12-16. Endpoints were confirmed live (model list answers, chat refuses without a key); free-tier wording is from the providers' own pages and can change.
  key({ id: "llmgateway", name: "LLM Gateway", baseUrl: "https://api.llmgateway.io/v1", category: "aggregator", freeTier: true, note: "One key for 350+ models; a few are free, the rest bill per token" }),
  key({ id: "navy", name: "Navy AI", baseUrl: "https://api.navy/v1", category: "aggregator", freeTier: true, note: "Aggregator with many frontier and open models; some are free to use with a key" }),
  key({ id: "llmapi", name: "LLMAPI", baseUrl: "https://api.llmapi.ai/v1", category: "aggregator", note: "One OpenAI-compatible key for 300+ models" }),
  key({ id: "nanogpt", name: "NanoGPT", baseUrl: "https://nano-gpt.com/api/v1", category: "aggregator", note: "Pay as you go (no subscription) across 600+ text and image models" }),
  key({ id: "neuralwatt", name: "Neuralwatt", baseUrl: "https://api.neuralwatt.com/v1", category: "inference", note: "Energy-priced inference for open models" }),
  key({ id: "vultr", name: "Vultr Inference", baseUrl: "https://api.vultrinference.com/v1", category: "inference", note: "Serverless inference for open models, billed per token" }),
  key({ id: "sealion", name: "SEA-LION", baseUrl: "https://api.sea-lion.ai/v1", category: "inference", freeTier: true, note: "Free, rate-limited key. Open models tuned for Southeast Asian languages" }),
  key({ id: "qianfan", name: "Baidu Qianfan", baseUrl: "https://qianfan.baidubce.com/v2", category: "frontier", freeTier: true, note: "ERNIE models; some lighter ERNIE models are free" }),
  key({ id: "infini", name: "Infini-AI", baseUrl: "https://cloud.infini-ai.com/maas/v1", category: "inference", note: "Chinese open-model host with a free starter allowance" }),
  key({ id: "siray", name: "Siray", baseUrl: "https://api.siray.ai/v1", category: "aggregator", note: "Unified API for text, image and video models" }),
  key({ id: "agentrouter", name: "AgentRouter", baseUrl: "https://agentrouter.org/v1", category: "aggregator", freeTier: true, note: "Gateway for coding-agent models; signup credits" }),
  key({ id: "bytez", name: "Bytez", baseUrl: "https://api.bytez.com/models/v2/openai/v1", category: "inference", freeTier: true, note: "Large open-model catalog with a free tier" }),
  key({ id: "ai21", name: "AI21 Labs", baseUrl: "https://api.ai21.com/studio/v1", category: "frontier", freeTier: true, note: "Jamba models; free trial credits" }),
];

export const PRESETS: Preset[] = BASE_PRESETS.map((p) => ({ ...p, ...PRESET_INFO[p.id], ...presetMeta(p.id) }));
