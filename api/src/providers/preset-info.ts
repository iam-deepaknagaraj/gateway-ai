// Human-readable details for each preset: what the provider is, its website, and where to get an API key.
export interface PresetInfo {
  description: string;
  website: string;
  /** Page where you create an API key (omitted for no-auth providers). */
  keyUrl?: string;
  /** What the account needs before its models will answer, when a key alone isn't enough. */
  setup?: string;
}

export const PRESET_INFO: Record<string, PresetInfo> = {
  "cloudflare-aig": { description: "Cloudflare's gateway that sits in front of many model providers, adding caching, rate limiting, logging and fallback. One endpoint reaches OpenAI, Anthropic, Workers AI, Gemini, Groq and more.", website: "https://developers.cloudflare.com/ai-gateway/", keyUrl: "https://dash.cloudflare.com/profile/api-tokens" },
  "cloudflare-workers": { description: "Run open-weight models (Llama, Qwen, Gemma, Mistral, gpt-oss) on Cloudflare's global network. The free plan includes 10,000 neurons per day.", website: "https://developers.cloudflare.com/workers-ai/", keyUrl: "https://dash.cloudflare.com/profile/api-tokens" },
  openai: { description: "Maker of the GPT and o-series models, plus image, speech and embedding models. The reference API most tools are built against.", website: "https://openai.com/api/", keyUrl: "https://platform.openai.com/api-keys" },
  anthropic: { description: "Maker of the Claude models, known for strong coding, long context and careful instruction following. Uses its own Messages API, which the gateway translates to OpenAI format.", website: "https://www.anthropic.com/api", keyUrl: "https://console.anthropic.com/settings/keys" },
  gemini: { description: "Google's Gemini models through Google AI Studio, with long context windows, image input and a generous free tier.", website: "https://ai.google.dev/", keyUrl: "https://aistudio.google.com/apikey" },
  mistral: { description: "French AI lab offering Mistral Large, Medium and Small, Pixtral vision and open-weight models. Has a free experimentation tier.", website: "https://mistral.ai/", keyUrl: "https://console.mistral.ai/api-keys", setup: "Choose a plan in the Mistral console first (the free experimentation tier counts). Without one, models answer \"You need a subscription\"." },
  xai: { description: "xAI's Grok models, with real-time knowledge and long context.", website: "https://x.ai/api", keyUrl: "https://console.x.ai/" },
  deepseek: { description: "DeepSeek's chat and reasoning models, known for very low prices and strong coding and maths.", website: "https://www.deepseek.com/", keyUrl: "https://platform.deepseek.com/api_keys" },
  cohere: { description: "Enterprise-focused Command models for chat, retrieval and tool use, plus embeddings and rerankers. A free trial key is available.", website: "https://cohere.com/", keyUrl: "https://dashboard.cohere.com/api-keys" },
  perplexity: { description: "Sonar models that search the web and answer with citations, useful when answers must be current.", website: "https://www.perplexity.ai/hub/api", keyUrl: "https://www.perplexity.ai/settings/api" },
  moonshot: { description: "Moonshot AI's Kimi models, strong at long context, agentic tasks and coding.", website: "https://www.moonshot.ai/", keyUrl: "https://platform.moonshot.ai/console/api-keys" },
  zai: { description: "Z.ai (Zhipu) international platform for the GLM family of models, including coding-focused plans.", website: "https://z.ai/", keyUrl: "https://z.ai/manage-apikey/apikey-list", setup: "The account needs a balance or a resource package. Without one, models answer \"Insufficient balance or no resource package\"." },
  qwen: { description: "Alibaba Cloud Model Studio (DashScope), serving the Qwen family of chat, coding and vision models. International endpoint.", website: "https://www.alibabacloud.com/en/solutions/generative-ai/qwen", keyUrl: "https://bailian.console.alibabacloud.com/?apiKey=1" },
  zhipu: { description: "Zhipu AI's BigModel platform for the GLM models, with free flash models and strong Chinese-language support.", website: "https://open.bigmodel.cn/", keyUrl: "https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys" },
  minimax: { description: "MiniMax's text models with very long context windows and agent-oriented abilities.", website: "https://www.minimax.io/", keyUrl: "https://platform.minimax.io/user-center/basic-information/interface-key" },
  groq: { description: "Ultra-fast inference on custom LPU chips for open models like Llama, gpt-oss and Qwen. A free tier with per-model daily limits.", website: "https://groq.com/", keyUrl: "https://console.groq.com/keys" },
  cerebras: { description: "Wafer-scale hardware that serves open models at extremely high speed. The free tier gives about a million tokens a day.", website: "https://www.cerebras.ai/inference", keyUrl: "https://cloud.cerebras.ai/platform" },
  sambanova: { description: "SambaNova Cloud serves large open models such as Llama and DeepSeek quickly on its own chips, with a free tier.", website: "https://sambanova.ai/", keyUrl: "https://cloud.sambanova.ai/apis" },
  together: { description: "Serverless and dedicated inference for a wide range of open models, plus fine-tuning.", website: "https://www.together.ai/", keyUrl: "https://api.together.ai/settings/api-keys" },
  fireworks: { description: "Fast, production-grade inference for open models with function calling, JSON mode and fine-tuning.", website: "https://fireworks.ai/", keyUrl: "https://fireworks.ai/account/api-keys" },
  deepinfra: { description: "Pay-per-token hosting for hundreds of open models at low prices, including vision and embedding models.", website: "https://deepinfra.com/", keyUrl: "https://deepinfra.com/dash/api_keys" },
  hyperbolic: { description: "GPU marketplace with inexpensive API access to open text, image and audio models.", website: "https://hyperbolic.xyz/", keyUrl: "https://app.hyperbolic.xyz/settings" },
  nebius: { description: "Nebius AI Studio (Token Factory) hosts open models on European GPU infrastructure at competitive prices.", website: "https://nebius.com/ai-studio", keyUrl: "https://studio.nebius.com/settings/api-keys" },
  novita: { description: "Affordable inference for open LLMs, image and video models, with a pay-as-you-go model.", website: "https://novita.ai/", keyUrl: "https://novita.ai/settings/key-management" },
  siliconflow: { description: "Chinese inference platform with a large catalogue of open models, including several permanently free ones.", website: "https://www.siliconflow.com/", keyUrl: "https://cloud.siliconflow.com/account/ak", setup: "The account needs a balance before chat models answer. Without one you see \"account balance is insufficient\", even for models listed as free here." },
  nvidia: { description: "NVIDIA NIM hosts 70+ open and partner models on build.nvidia.com with a free developer key and no card needed.", website: "https://build.nvidia.com/", keyUrl: "https://build.nvidia.com/settings/api-keys" },
  huggingface: { description: "Hugging Face Inference Providers routes one token to many serving partners for open models. Free accounts get a small monthly credit.", website: "https://huggingface.co/docs/inference-providers", keyUrl: "https://huggingface.co/settings/tokens", setup: "Models need available credit. If they answer \"Purchase pre-paid credits\", buy credits or subscribe to PRO." },
  ollamacloud: { description: "Ollama's hosted service for running large open models (gpt-oss, DeepSeek, Qwen, GLM) without local hardware. Free tier with light usage.", website: "https://ollama.com/cloud", keyUrl: "https://ollama.com/settings/keys", setup: "Most cloud models need usage credits or a subscription. Without them they answer \"Add usage credits or subscribe\"." },
  scaleway: { description: "European cloud's Generative APIs: open models hosted in EU data centres, with a free token allowance for new accounts.", website: "https://www.scaleway.com/en/generative-apis/", keyUrl: "https://console.scaleway.com/iam/api-keys" },
  chutes: { description: "Decentralised GPU network serving open models, many inside trusted execution environments (TEE).", website: "https://chutes.ai/", keyUrl: "https://chutes.ai/app/api" },
  parasail: { description: "On-demand open-weight model hosting with dedicated and serverless options.", website: "https://www.parasail.io/", keyUrl: "https://www.saas.parasail.io/keys" },
  friendli: { description: "FriendliAI serves open models on serverless endpoints with an optimised inference engine.", website: "https://friendli.ai/", keyUrl: "https://friendli.ai/suite/setting/tokens" },
  inferencenet: { description: "Low-cost open model inference with batch and real-time options.", website: "https://inference.net/", keyUrl: "https://inference.net/dashboard/api-keys" },
  gmi: { description: "GMI Cloud provides GPU infrastructure and an inference API for open and proprietary models.", website: "https://www.gmicloud.ai/", keyUrl: "https://console.gmicloud.ai/" },
  nscale: { description: "Nscale is a European GPU cloud with serverless inference for open models and new-user credits.", website: "https://www.nscale.com/", keyUrl: "https://console.nscale.com/" },
  baseten: { description: "Baseten Model APIs host popular open models on production inference infrastructure.", website: "https://www.baseten.co/", keyUrl: "https://app.baseten.co/settings/api_keys" },
  atlascloud: { description: "Atlas Cloud offers open and frontier models, plus image and video generation, behind a single API.", website: "https://www.atlascloud.ai/", keyUrl: "https://console.atlascloud.ai/" },
  venice: { description: "Privacy-focused AI that doesn't log prompts and offers uncensored open models.", website: "https://venice.ai/", keyUrl: "https://venice.ai/settings/api" },
  mancer: { description: "Hosts open models tuned for creative writing and roleplay, with generous context.", website: "https://mancer.tech/", keyUrl: "https://mancer.tech/" },
  sarvam: { description: "Indian AI lab with models built for Indic languages and local use cases.", website: "https://www.sarvam.ai/", keyUrl: "https://dashboard.sarvam.ai/" },
  inception: { description: "Mercury diffusion language models that generate text in parallel, giving very fast responses.", website: "https://www.inceptionlabs.ai/", keyUrl: "https://platform.inceptionlabs.ai/" },
  longcat: { description: "Meituan's LongCat models, with a large free daily token allowance during public beta.", website: "https://longcat.chat/", keyUrl: "https://longcat.chat/platform/api_keys" },
  publicai: { description: "Non-profit community inference for sovereign and multilingual open models, rate-limited but free.", website: "https://publicai.co/", keyUrl: "https://platform.publicai.co/" },
  bazaarlink: { description: "Aggregator with a permanent free tier; its auto:free model routes to whichever free model is available.", website: "https://bazaarlink.ai/", keyUrl: "https://bazaarlink.ai/" },
  hackclub: { description: "Free AI access for Hack Club members (teen hackers), exposing hundreds of models through one proxy.", website: "https://ai.hackclub.com/", keyUrl: "https://ai.hackclub.com/" },
  inclusionai: { description: "Ant Group's Ling and Ring models, with a free daily token allowance on the developer portal.", website: "https://developer.ant-ling.com/", keyUrl: "https://developer.ant-ling.com/" },
  reka: { description: "Reka's API for its multimodal models and several open ones. Prepaid: add credit before the key can make requests.", website: "https://reka.ai/", keyUrl: "https://developer.reka.ai/keys", setup: "Prepaid: add credit at developer.reka.ai before using the key. A key on an empty account can be refused." },
  arcee: { description: "Arcee AI's Trinity open models, also available free through OpenRouter's :free tier.", website: "https://www.arcee.ai/", keyUrl: "https://chat.arcee.ai/" },
  hunyuan: { description: "Tencent's Hunyuan models; hunyuan-lite is permanently free with limited concurrency.", website: "https://hunyuan.tencent.com/", keyUrl: "https://console.cloud.tencent.com/hunyuan/api-key" },
  meta: { description: "Meta's official Model API, serving the Muse family through an OpenAI-compatible endpoint. Paid, billed per token. Replaces the old Llama API address.", website: "https://dev.meta.ai/", keyUrl: "https://dev.meta.ai/", setup: "Paid, billed per token. Use a Model API key (starts with LLM_) from dev.meta.ai; old Llama API keys don't apply to this address." },
  modelscope: { description: "Alibaba's open model hub (the Chinese Hugging Face), with free daily API quota on popular open models.", website: "https://modelscope.cn/", keyUrl: "https://modelscope.cn/my/myaccesstoken" },
  giteeai: { description: "Gitee AI is a Chinese open-model host with a large catalogue and several free models.", website: "https://ai.gitee.com/", keyUrl: "https://ai.gitee.com/dashboard/settings/tokens" },
  nous: { description: "Nous Research's portal for Hermes and many other models, with a small monthly free credit.", website: "https://portal.nousresearch.com/", keyUrl: "https://portal.nousresearch.com/" },
  arliai: { description: "ArliAI hosts open and roleplay models with a free plan and flat-rate subscriptions.", website: "https://www.arliai.com/", keyUrl: "https://www.arliai.com/account" },
  codestral: { description: "Mistral's Codestral code models on a dedicated endpoint with a free key for coding use.", website: "https://mistral.ai/news/codestral", keyUrl: "https://console.mistral.ai/codestral" },
  aihubmix: { description: "Gateway to 600+ models from many vendors with one key, including some free models.", website: "https://aihubmix.com/", keyUrl: "https://aihubmix.com/token" },
  morph: { description: "Fast models specialised in applying code edits, with a free tier of 200 requests a month.", website: "https://morphllm.com/", keyUrl: "https://morphllm.com/dashboard" },
  spark: { description: "iFlytek's Spark models; Spark Lite is permanently free with a rate limit. Use the APIPassword as the key.", website: "https://xinghuo.xfyun.cn/", keyUrl: "https://console.xfyun.cn/services/cbm" },
  cortecs: { description: "European inference router that picks compliant providers, with GDPR-friendly routing.", website: "https://cortecs.ai/", keyUrl: "https://cortecs.ai/userArea/apiKeys" },
  ionet: { description: "io.net Intelligence serves open models on a decentralised GPU network.", website: "https://io.net/intelligence", keyUrl: "https://ai.io.net/ai/api-keys" },
  moark: { description: "International endpoint of Gitee AI with open and Chinese models.", website: "https://moark.ai/", keyUrl: "https://moark.ai/" },
  cloudrift: { description: "Low-cost GPU cloud with a simple inference API for open models.", website: "https://www.cloudrift.ai/", keyUrl: "https://www.cloudrift.ai/" },
  openrouter: { description: "Marketplace API routing to hundreds of models from every major vendor, with unified billing. Models ending :free cost nothing.", website: "https://openrouter.ai/", keyUrl: "https://openrouter.ai/settings/keys" },
  opencode: { description: "OpenCode Zen is a curated set of models tested for coding agents, including some free ones.", website: "https://opencode.ai/zen", keyUrl: "https://opencode.ai/auth" },
  zenmux: { description: "One key for many providers, with automatic fallback and some free models.", website: "https://zenmux.ai/", keyUrl: "https://zenmux.ai/settings/keys" },
  electronhub: { description: "Hundreds of models behind one key, including free ones, aimed at developers and hobbyists.", website: "https://electronhub.ai/", keyUrl: "https://playground.electronhub.ai/console" },
  aimlapi: { description: "A single API for 1,500+ models: chat, image, video and audio.", website: "https://aimlapi.com/", keyUrl: "https://aimlapi.com/app/keys" },
  glama: { description: "Gateway over many model providers, from the team behind the Glama MCP directory.", website: "https://glama.ai/gateway", keyUrl: "https://glama.ai/settings/gateway/api-keys" },
  requesty: { description: "LLM router with automatic fallbacks, caching and cost analytics.", website: "https://www.requesty.ai/", keyUrl: "https://app.requesty.ai/api-keys" },
  helicone: { description: "AI gateway from Helicone with built-in observability, caching and provider fallback.", website: "https://www.helicone.ai/", keyUrl: "https://us.helicone.ai/settings/api-keys" },
  vercel: { description: "Vercel's AI Gateway: one endpoint and key for hundreds of models with fallback and spend tracking.", website: "https://vercel.com/ai-gateway", keyUrl: "https://vercel.com/dashboard/ai-gateway", setup: "Vercel's free credit works only after you add a credit card in the Vercel dashboard under AI Gateway. Without one, models answer HTTP 403." },
  pollinations: { description: "Free, open-source generative AI platform for text, image and audio with no signup. Heavily rate-limited and sometimes flaky.", website: "https://pollinations.ai/" },
  kilo: { description: "Free gateway from the Kilo Code project. Works anonymously; some models are free, others need an account.", website: "https://kilo.ai/" },
  ovhcloud: { description: "OVHcloud AI Endpoints: European-hosted open models that can be tried anonymously, at about 2 requests per minute per IP.", website: "https://www.ovhcloud.com/en/public-cloud/ai-endpoints/" },
  aihorde: { description: "Community-run volunteer network where people donate GPU time. Free and anonymous, but queued, so replies can be slow.", website: "https://aihorde.net/" },
  apillmfree: { description: "A free anonymous OpenAI-compatible endpoint exposing a single shared model. Treat it as best effort.", website: "https://apillmfree.com/" },
  poe: { description: "Quora's Poe exposes around 280 models and community bots through one OpenAI-compatible key. Usage is paid from your Poe points, and free accounts get a daily allowance.", website: "https://poe.com/api", keyUrl: "https://poe.com/api_key" },
  cline: { description: "The gateway behind the Cline coding agent, offering several free models and paid frontier models on one account.", website: "https://cline.bot/", keyUrl: "https://app.cline.bot/" },
  cometapi: { description: "An aggregator with 500+ models from many vendors on one key, with a small free starter credit.", website: "https://www.cometapi.com/", keyUrl: "https://api.cometapi.com/console/token" },
  ai302: { description: "302.AI is a pay-per-use aggregator of 300+ models for chat, image, video and search.", website: "https://302.ai/", keyUrl: "https://dash.302.ai/apis/list" },
  upstage: { description: "Upstage's Solar models, strong at document understanding and Korean/English, with a free starter credit.", website: "https://www.upstage.ai/", keyUrl: "https://console.upstage.ai/api-keys" },
  writer: { description: "Writer's Palmyra models, built for enterprise writing, finance and healthcare tasks with strong guardrails.", website: "https://writer.com/", keyUrl: "https://app.writer.com/aistudio" },
  krutrim: { description: "Ola Krutrim's cloud serving Indic-language and open models, with a free usage tier.", website: "https://cloud.olakrutrim.com/", keyUrl: "https://cloud.olakrutrim.com/console/inference-service" },
  doubao: { description: "ByteDance's Doubao models on Volcengine Ark, strong in Chinese and multimodal tasks, with a welcome token quota per model.", website: "https://www.volcengine.com/product/doubao", keyUrl: "https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey" },
  stepfun: { description: "StepFun's Step models with long context, reasoning and vision capabilities.", website: "https://platform.stepfun.com/", keyUrl: "https://platform.stepfun.com/interface-key" },
  xiaomi: { description: "Xiaomi's MiMo family of open reasoning and coding models.", website: "https://mimo.xiaomi.com/", keyUrl: "https://platform.xiaomimimo.com/" },
  baichuan: { description: "Baichuan Inc.'s Chinese-language models for chat, knowledge and healthcare use cases; new accounts get a trial credit.", website: "https://platform.baichuan-ai.com/", keyUrl: "https://platform.baichuan-ai.com/console/apikey" },
  berget: { description: "Sovereign, EU-hosted inference of open models from Sweden, with a focus on privacy and GDPR.", website: "https://berget.ai/", keyUrl: "https://console.berget.ai/" },
  synthetic: { description: "Subscription access to open coding and reasoning models with privacy by default and no prompt training.", website: "https://synthetic.new/", keyUrl: "https://synthetic.new/user-settings/api" },
  llm7: { description: "LLM7.io offers a free OpenAI-compatible endpoint. Works with a free token; many models need one.", website: "https://llm7.io/", keyUrl: "https://token.llm7.io/" },
  ollama: { description: "Ollama runs open models such as Llama, Qwen and Gemma on your own computer, with an OpenAI-compatible server. Free and private.", website: "https://ollama.com/" },
  lmstudio: { description: "LM Studio is a desktop app for downloading and running open models locally, with a built-in OpenAI-compatible server.", website: "https://lmstudio.ai/" },
  llamacpp: { description: "llama.cpp is the open-source engine behind many local apps; its llama-server exposes an OpenAI-compatible API for GGUF models.", website: "https://github.com/ggml-org/llama.cpp" },
  vllm: { description: "vLLM is a fast open-source inference server for GPUs that speaks the OpenAI API. Good for self-hosting larger models.", website: "https://docs.vllm.ai/" },
  localai: { description: "LocalAI is an open-source, self-hosted drop-in replacement for the OpenAI API that runs models on ordinary hardware.", website: "https://localai.io/" },
  jan: { description: "Jan is an open-source desktop app that runs models offline and can serve them through a local OpenAI-compatible API.", website: "https://jan.ai/" },
  llmgateway: { description: "LLM Gateway is a unified OpenAI-compatible API over hundreds of models from many labs, with usage analytics and a few free models.", website: "https://llmgateway.io/", keyUrl: "https://llmgateway.io/dashboard", setup: "Most models need credits, or your own key for that lab added in the LLM Gateway dashboard. Otherwise they answer \"No API key set for provider\"." },
  navy: { description: "Navy AI is an aggregator that exposes frontier and open models, including some free ones, behind one OpenAI-compatible key.", website: "https://api.navy/", keyUrl: "https://api.navy/" },
  llmapi: { description: "LLMAPI gives one OpenAI-compatible key for hundreds of models from OpenAI, Anthropic, Google, MiniMax and open-weight labs.", website: "https://llmapi.ai/", keyUrl: "https://llmapi.ai/dashboard" },
  nanogpt: { description: "NanoGPT is a pay-as-you-go gateway to hundreds of text and image models with no subscription and privacy-focused billing.", website: "https://nano-gpt.com/", keyUrl: "https://nano-gpt.com/api" },
  neuralwatt: { description: "Neuralwatt serves open models with pricing based on the energy used, through an OpenAI-compatible API.", website: "https://neuralwatt.com/", keyUrl: "https://portal.neuralwatt.com/" },
  vultr: { description: "Vultr Cloud Inference runs open models serverlessly on Vultr's GPUs and bills per token through an OpenAI-compatible API.", website: "https://www.vultr.com/products/cloud-inference/", keyUrl: "https://my.vultr.com/" },
  sealion: { description: "SEA-LION from AI Singapore is a family of open models tuned for Southeast Asian languages, available with a free API key.", website: "https://sea-lion.ai/", keyUrl: "https://playground.sea-lion.ai/key-manager" },
  qianfan: { description: "Baidu Qianfan is Baidu's model platform with the ERNIE family and many open models behind an OpenAI-compatible API.", website: "https://qianfan.cloud.baidu.com/", keyUrl: "https://console.bce.baidu.com/qianfan/ais/console/apiKey" },
  infini: { description: "Infini-AI is a Chinese model-as-a-service platform hosting open models such as DeepSeek and Qwen with a starter allowance.", website: "https://cloud.infini-ai.com/", keyUrl: "https://cloud.infini-ai.com/genstudio/apikey" },
  siray: { description: "Siray offers one API for text, image and video generation models from many labs.", website: "https://siray.ai/", keyUrl: "https://siray.ai/" },
  agentrouter: { description: "AgentRouter is a gateway aimed at coding agents, giving access to strong coding models with signup credits.", website: "https://agentrouter.org/", keyUrl: "https://agentrouter.org/console/token" },
  bytez: { description: "Bytez hosts a very large catalog of open models and exposes them through an OpenAI-compatible endpoint with a free tier.", website: "https://bytez.com/", keyUrl: "https://bytez.com/api" },
  ai21: { description: "AI21 Labs builds the Jamba family of long-context hybrid models, available through its API with free trial credits.", website: "https://www.ai21.com/", keyUrl: "https://studio.ai21.com/account/api-key" },
  "github": { description: "GitHub's hosted catalogue of models from OpenAI, Meta, Mistral, DeepSeek and others. Free for prototyping with a GitHub token, with low per-minute and daily limits.", website: "https://github.com/marketplace/models", keyUrl: "https://github.com/settings/personal-access-tokens" },
  "featherless": { description: "Serverless hosting for a very large catalogue of open-weight models from Hugging Face, on a flat subscription rather than per-token billing.", website: "https://featherless.ai/", keyUrl: "https://featherless.ai/account/api-keys" },
  "digitalocean": { description: "DigitalOcean's serverless inference for open and partner models, billed per token on your DigitalOcean account.", website: "https://www.digitalocean.com/products/gradient/platform", keyUrl: "https://cloud.digitalocean.com/gen-ai/model-access-keys" },
  "wandb": { description: "Weights & Biases Inference serves open models on CoreWeave infrastructure with usage tracking in W&B. Needs a W&B API key.", website: "https://wandb.ai/site/inference", keyUrl: "https://wandb.ai/authorize" },
  "avian": { description: "Inference API for open models with an OpenAI-compatible endpoint, billed per token.", website: "https://avian.io/", keyUrl: "https://avian.io/platform" },
  "lemonfox": { description: "Low-priced API for open chat models, plus speech-to-text, text-to-speech and image generation.", website: "https://www.lemonfox.ai/", keyUrl: "https://www.lemonfox.ai/apis/keys" },
  "kimicode": { description: "Moonshot AI's Kimi Code plan, for coding tools. A separate key and endpoint from the Moonshot platform API.", website: "https://www.kimi.com/code", keyUrl: "https://www.kimi.com/code/console" },
  "ionos": { description: "IONOS's AI Model Hub serves open models from data centres in Germany, for teams that want EU data residency.", website: "https://cloud.ionos.com/managed/ai-model-hub", keyUrl: "https://dcd.ionos.com/latest/" },
  "stackit": { description: "STACKIT's AI Model Serving offers open models hosted in German data centres, for teams that want EU data residency.", website: "https://stackit.com/en/products/data-ai/ai-model-serving", keyUrl: "https://portal.stackit.cloud/" },
  "sophnet": { description: "SophNet is a platform serving DeepSeek, Qwen and other open models through an OpenAI-compatible API.", website: "https://www.sophnet.com/", keyUrl: "https://www.sophnet.com/#/project/key" },
  "tokenflux": { description: "A unified API that routes to many model providers behind a single key.", website: "https://tokenflux.ai/", keyUrl: "https://tokenflux.ai/dashboard/api-keys" },
  "cherryin": { description: "The API service of the Cherry Studio team, giving one key for many models.", website: "https://open.cherryin.ai/", keyUrl: "https://open.cherryin.ai/console/token" },
  "dmxapi": { description: "A China-based gateway that offers many international and Chinese models behind one OpenAI-compatible key.", website: "https://www.dmxapi.cn/", keyUrl: "https://www.dmxapi.cn/token" },
  "ocoolai": { description: "An aggregator that provides many commercial and open models behind one OpenAI-compatible key.", website: "https://one.ocoolai.com/", keyUrl: "https://one.ocoolai.com/token" },
  "jiekou": { description: "A unified API for text, image and video models from many providers.", website: "https://jiekou.ai/", keyUrl: "https://jiekou.ai/settings/key-management" },
  "minimax-cn": { description: "MiniMax's mainland China endpoint. Keys from platform.minimaxi.com work here, not on the international endpoint.", website: "https://platform.minimaxi.com/", keyUrl: "https://platform.minimaxi.com/user-center/basic-information/interface-key" },
  "moonshot-cn": { description: "Moonshot AI's mainland China endpoint for the Kimi models. Keys from platform.moonshot.cn work here, not on the international endpoint.", website: "https://platform.moonshot.cn/", keyUrl: "https://platform.moonshot.cn/console/api-keys" },
  "dashscope-cn": { description: "Alibaba Cloud Model Studio's mainland China endpoint for Qwen models. Keys from the China console work here, not on the international endpoint.", website: "https://bailian.console.aliyun.com/", keyUrl: "https://bailian.console.aliyun.com/?apiKey=1" },
  "zai-coding": { description: "Z.ai's GLM Coding Plan subscription, which uses its own endpoint. It works with the same key as the Z.ai platform once you subscribe.", website: "https://z.ai/subscribe", keyUrl: "https://z.ai/manage-apikey/apikey-list" },
  "burncloud": { description: "A unified API that gives access to many commercial and open models with one key.", website: "https://www.burncloud.com/", keyUrl: "https://ai.burncloud.com/token" },
  "tensorix": { description: "Inference API for open models with an OpenAI-compatible endpoint, billed per token.", website: "https://tensorix.ai/", keyUrl: "https://app.tensorix.ai/" },
  "tetrate": { description: "Tetrate's router sends requests to many hosted models behind one OpenAI-compatible key.", website: "https://router.tetrate.ai/", keyUrl: "https://router.tetrate.ai/" },
  "nebula": { description: "Nebula Block's inference service for open chat, image and video models on its GPU cloud.", website: "https://www.nebulablock.com/", keyUrl: "https://dashboard.nebulablock.com/" },
  "hpcai": { description: "HPC-AI's inference API for open models with an OpenAI-compatible endpoint.", website: "https://hpc-ai.com/", keyUrl: "https://www.hpc-ai.com/account/apikeys" },
  "fastrouter": { description: "An LLM router that gives one key and one endpoint for many models.", website: "https://fastrouter.ai/", keyUrl: "https://go.fastrouter.ai/" },
  "koboldcpp": { description: "Single-file runner for GGUF models, popular for roleplay and writing. Runs on your own computer.", website: "https://github.com/LostRuins/koboldcpp" },
  "tabbyapi": { description: "Fast API server for ExLlama models on NVIDIA GPUs. Runs on your own machine.", website: "https://github.com/theroyallab/tabbyAPI" },
  "sglang": { description: "High-throughput serving engine for open models, with an OpenAI-compatible server. Runs on your own GPU machine.", website: "https://github.com/sgl-project/sglang" },
  "xinference": { description: "Open-source server that runs language, embedding and image models on your own hardware.", website: "https://github.com/xorbitsai/inference" },
  "dockermr": { description: "Docker Desktop's built-in runner for open models. Runs on your own computer.", website: "https://docs.docker.com/ai/model-runner/" },
  "lemonade": { description: "AMD's open-source local server for running models on your PC's GPU and NPU.", website: "https://lemonade-server.ai/" },
  "litellm": { description: "Your own LiteLLM proxy, so anything it routes appears here too.", website: "https://docs.litellm.ai/docs/simple_proxy" },
  "aionlabs": { description: "AionLabs offers its own Aion models plus selected open models through an OpenAI-compatible API.", website: "https://www.aionlabs.ai/", keyUrl: "https://www.aionlabs.ai/" },
  "agnes": { description: "Agnes AI's API hub gives access to several hosted models behind one OpenAI-compatible key.", website: "https://agnes-ai.com/", keyUrl: "https://agnes-ai.com/" },
  "anyapi": { description: "A unified API for many models. Its free plan has no card requirement and a daily token cap on its free and basic models.", website: "https://anyapi.ai/", keyUrl: "https://anyapi.ai/" },
  "powertokens": { description: "A model gateway with at least one free model. Rate limits can answer 429 under load, which the gateway handles with its normal cooldown.", website: "https://powertokens.ai/", keyUrl: "https://powertokens.ai/" },
  "airforce": { description: "A community gateway with hundreds of resold models. Around 20 are free on a free account (the Mistral family); the rest need a subscription or balance and answer 402, which the gateway skips.", website: "https://api.airforce/", keyUrl: "https://api.airforce/dashboard" },
  "naga": { description: "NagaAI is a model aggregator with one OpenAI-compatible key for many commercial and open models.", website: "https://naga.ac/", keyUrl: "https://naga.ac/dashboard" },
  "siliconflow-cn": { description: "SiliconFlow's mainland China endpoint. Keys from cloud.siliconflow.cn work here, not on the international endpoint.", website: "https://www.siliconflow.cn/", keyUrl: "https://cloud.siliconflow.cn/account/ak" },
  "byteplus": { description: "ByteDance's BytePlus ModelArk serves the Doubao and Seed models outside China.", website: "https://www.byteplus.com/en/product/modelark", keyUrl: "https://console.byteplus.com/ark" },
  "sensenova": { description: "SenseTime's SenseNova platform for its SenseChat language models.", website: "https://platform.sensenova.cn/", keyUrl: "https://platform.sensenova.cn/" },
  "lkeap": { description: "Tencent Cloud's large-model knowledge engine API, serving DeepSeek models on Tencent infrastructure.", website: "https://cloud.tencent.com/product/lkeap", keyUrl: "https://console.cloud.tencent.com/lkeap" },
  "naver": { description: "Naver's HyperCLOVA X models through CLOVA Studio, strong in Korean.", website: "https://clovastudio.ncloud.com/", keyUrl: "https://clovastudio.ncloud.com/" },
  "sakana": { description: "Sakana AI's hosted models through an OpenAI-compatible API.", website: "https://sakana.ai/", keyUrl: "https://sakana.ai/" },
  "abacus": { description: "Abacus.AI's RouteLLM chooses among many models per request behind one OpenAI-compatible key.", website: "https://abacus.ai/", keyUrl: "https://abacus.ai/app/route-llm-apis" },
  "braintrust": { description: "Braintrust's AI proxy reaches many model providers with one key, adding caching and logging for evaluations.", website: "https://www.braintrust.dev/docs/guides/proxy", keyUrl: "https://www.braintrust.dev/app" },
  "verda": { description: "Verda, formerly DataCrunch, is a European GPU cloud that also serves open models through an API.", website: "https://verda.com/", keyUrl: "https://console.verda.com/" },
  "morpheus": { description: "Morpheus's gateway to a decentralized network of open models.", website: "https://mor.org/", keyUrl: "https://mor.org/" },
  "asi1": { description: "The ASI:One models from the Artificial Superintelligence Alliance, through an OpenAI-compatible API.", website: "https://asi1.ai/", keyUrl: "https://asi1.ai/" },
  "freeinference": { description: "Free hosted chat models behind an OpenAI-compatible API.", website: "https://freeinference.org/", keyUrl: "https://freeinference.org/" },
  "freemodel": { description: "A gateway that serves several chat models, some of them free.", website: "https://freemodel.in/", keyUrl: "https://freemodel.in/" },
  "inferbase": { description: "Managed inference gateway; the free plan shares monthly and daily allowances.", website: "https://inferbase.ai/", keyUrl: "https://inferbase.ai/" },
  "iteracompute": { description: "OpenAI-compatible gateway with a free monthly token allowance.", website: "https://iteracompute.com/", keyUrl: "https://iteracompute.com/" },
  "kiosapi": { description: "Indonesian gateway to hosted models, with a few free routes.", website: "https://kiosapi.id/", keyUrl: "https://kiosapi.id/" },
  "llmtr": { description: "Gateway with a few zero-priced models that renew daily.", website: "https://llmtr.com/", keyUrl: "https://llmtr.com/" },
  "lucidity": { description: "Composite gateway; model names ending in :free are free.", website: "https://lucidity.sh/", keyUrl: "https://lucidity.sh/" },
  "meldport": { description: "Gateway with free (:free) chat routes.", website: "https://meldport.com/", keyUrl: "https://meldport.com/" },
  "novai": { description: "Gateway with a daily free allowance on selected GLM models.", website: "https://aiapi-pro.com/", keyUrl: "https://aiapi-pro.com/" },
  "plugsky": { description: "Gateway with permanent free chat aliases.", website: "https://plugsky.com/", keyUrl: "https://plugsky.com/" },
  "router9": { description: "Router over many models; the free plan shares monthly credits.", website: "https://router9.com/", keyUrl: "https://router9.com/" },
  "typhoon": { description: "Thai-focused models with an ongoing free, rate-limited API.", website: "https://opentyphoon.ai/", keyUrl: "https://opentyphoon.ai/" },
  "cheapllm": { description: "Host for a single model with a small free tier.", website: "https://cheapllm.shop/", keyUrl: "https://cheapllm.shop/" },
  "gizmo": { description: "Gateway with recurring-free :free routes.", website: "https://gizmoplatforms.com/", keyUrl: "https://gizmoplatforms.com/" },
  "nabh": { description: "Gateway with a free plan; /models also lists paid models.", website: "https://nabh.cloud/", keyUrl: "https://nabh.cloud/" },
  "septor": { description: "Gateway whose zero-price models share a daily quota.", website: "https://septorlabs.com/", keyUrl: "https://septorlabs.com/" },
  "simplellm": { description: "European host with free-... model routes.", website: "https://simplellm.eu/", keyUrl: "https://simplellm.eu/" },
  "zro": { description: "MoonMath.ai's host with free DeepSeek usage that resets daily.", website: "https://zro.moonmath.ai/", keyUrl: "https://zro.moonmath.ai/" },
  "dreamprompting": { description: "Gateway with some free routes.", website: "https://dreamprompting.com/", keyUrl: "https://dreamprompting.com/" },
  "tokenreply": { description: "Relay with a mix of free, trial and paid models.", website: "https://tokenreply.com/", keyUrl: "https://tokenreply.com/" },
  "clod": { description: "Gateway with a large roster of hosted models.", website: "https://clod.io/", keyUrl: "https://clod.io/" },
  "kado": { description: "Gateway to hosted models.", website: "https://kado.so/", keyUrl: "https://kado.so/" },
  "meganova": { description: "Gateway with a large roster of hosted models.", website: "https://meganova.ai/", keyUrl: "https://meganova.ai/" },
  "munito": { description: "Inference host for open models.", website: "https://munito.ai/", keyUrl: "https://munito.ai/" },
  "ainative": { description: "Gateway to hosted models.", website: "https://ainative.studio/", keyUrl: "https://ainative.studio/" },
  "bai": { description: "OpenAI-compatible gateway.", website: "https://b.ai/", keyUrl: "https://b.ai/" },
  "pollinations-key": { description: "Pollinations' keyed API with a large model roster.", website: "https://gen.pollinations.ai/", keyUrl: "https://gen.pollinations.ai/" },
};

/* ───────── catalog metadata: popularity, recency and what each provider offers ───────── */

export type Capability = "text" | "reasoning" | "vision" | "image" | "video";
export interface PresetMeta {
  popular: boolean;
  /** Date the preset joined the catalog (ISO). "Latest" shows the recent ones. */
  added: string;
  /** What the provider typically offers. Everyone has text; this is a guide, check the provider for exact models. */
  caps: Capability[];
}

const list = (s: string) => s.trim().split(/\s+/);
const POPULAR = new Set(list("openai anthropic gemini mistral xai deepseek groq cerebras together fireworks openrouter nvidia huggingface github cohere perplexity sambanova qwen moonshot cloudflare-workers ollamacloud zai"));
const REASONING = new Set(list(`poe cline cometapi ai302 stepfun xiaomi doubao synthetic berget openai anthropic gemini deepseek xai qwen zai moonshot minimax groq cerebras sambanova together fireworks deepinfra nebius novita siliconflow nvidia huggingface github ollamacloud openrouter opencode zenmux electronhub aimlapi vercel kilo ovhcloud scaleway chutes parasail friendli nscale baseten atlascloud venice hunyuan longcat inclusionai nous modelscope giteeai moark cloudflare-workers cloudflare-aig hyperbolic requesty helicone glama aihubmix cortecs ionet zhipu arcee meta llm7 pollinations mistral cohere perplexity bazaarlink gmi hackclub cloudrift sarvam reka`));
const VISION = new Set(list(`poe cline cometapi ai302 stepfun doubao upstage openai anthropic gemini mistral xai qwen zai moonshot minimax together fireworks deepinfra nebius novita siliconflow nvidia huggingface github ollamacloud openrouter opencode zenmux electronhub aimlapi vercel kilo ovhcloud scaleway chutes parasail friendli nscale atlascloud venice hunyuan nous modelscope giteeai moark cloudflare-workers cloudflare-aig hyperbolic requesty helicone glama aihubmix cortecs ionet zhipu meta groq sambanova reka pollinations llm7 cohere bazaarlink hackclub gmi baseten cloudrift`));
const IMAGE = new Set(list(`poe cometapi ai302 doubao openai gemini xai together fireworks deepinfra novita siliconflow nvidia huggingface openrouter zenmux electronhub aimlapi vercel atlascloud venice hyperbolic cloudflare-workers cloudflare-aig pollinations aihorde zhipu minimax qwen modelscope giteeai moark aihubmix nscale nebius ovhcloud chutes`));
const VIDEO = new Set(list(`poe cometapi ai302 doubao openai gemini minimax zhipu qwen novita atlascloud aimlapi electronhub siliconflow together pollinations huggingface giteeai moark zenmux vercel openrouter venice chutes aihubmix`));

const ADDED: Record<string, string> = {};
for (const id of list("freeinference freemodel inferbase iteracompute kiosapi llmtr lucidity meldport novai plugsky router9 typhoon cheapllm gizmo nabh septor simplellm zro dreamprompting tokenreply clod kado meganova munito ainative bai pollinations-key")) ADDED[id] = "2026-12-18";
for (const id of list("ollama lmstudio llamacpp vllm localai jan")) ADDED[id] = "2026-12-16";
for (const id of list("llmgateway navy llmapi nanogpt neuralwatt vultr sealion qianfan infini siray agentrouter bytez ai21")) ADDED[id] = "2026-12-16";
for (const id of list("poe cline cometapi ai302 upstage writer krutrim doubao stepfun xiaomi baichuan berget synthetic")) ADDED[id] = "2026-12-16";
for (const id of list("modelscope giteeai nous arliai codestral aihubmix morph spark cortecs ionet moark cloudrift")) ADDED[id] = "2026-12-16";
for (const id of list("meta longcat publicai bazaarlink hackclub inclusionai reka arcee hunyuan")) ADDED[id] = "2026-12-15";
for (const id of list("ollamacloud scaleway chutes parasail friendli inferencenet gmi nscale baseten atlascloud venice mancer sarvam inception zenmux electronhub aimlapi glama requesty helicone")) ADDED[id] = "2026-12-14";
for (const id of list("cloudflare-aig cloudflare-workers zhipu opencode pollinations kilo ovhcloud aihorde apillmfree llm7")) ADDED[id] = "2026-12-10";

export function presetMeta(id: string): PresetMeta {
  const caps: Capability[] = ["text"];
  if (REASONING.has(id)) caps.push("reasoning");
  if (VISION.has(id)) caps.push("vision");
  if (IMAGE.has(id)) caps.push("image");
  if (VIDEO.has(id)) caps.push("video");
  return { popular: POPULAR.has(id), added: ADDED[id] ?? "2026-10-01", caps };
}
