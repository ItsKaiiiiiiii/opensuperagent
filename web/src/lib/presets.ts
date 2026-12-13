export interface ProviderPreset {
  name: string;
  baseUrl: string;
  protocol: "openai-compatible" | "anthropic";
  /** i18n key suffix for the display label. */
  key: string;
}

/**
 * Custom protocol entries first, then mainstream hosted providers
 * (aligned with pi-ai's built-in provider catalog).
 */
export const PROVIDER_PRESETS: ProviderPreset[] = [
  { key: "custom-openai", name: "自定义 (OpenAI 协议)", baseUrl: "", protocol: "openai-compatible" },
  { key: "custom-anthropic", name: "自定义 (Anthropic 协议)", baseUrl: "", protocol: "anthropic" },
  { key: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com", protocol: "openai-compatible" },
  { key: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", protocol: "openai-compatible" },
  { key: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com", protocol: "anthropic" },
  { key: "moonshot-cn", name: "Moonshot 月之暗面(国内)", baseUrl: "https://api.moonshot.cn/v1", protocol: "openai-compatible" },
  { key: "moonshot", name: "Moonshot AI(国际)", baseUrl: "https://api.moonshot.ai/v1", protocol: "openai-compatible" },
  { key: "zai", name: "智谱 z.ai", baseUrl: "https://open.bigmodel.cn/api/paas/v4", protocol: "openai-compatible" },
  { key: "minimax-cn", name: "MiniMax(国内)", baseUrl: "https://api.minimaxi.com/anthropic", protocol: "anthropic" },
  { key: "minimax", name: "MiniMax(国际)", baseUrl: "https://api.minimax.io/anthropic", protocol: "anthropic" },
  { key: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", protocol: "openai-compatible" },
  { key: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", protocol: "openai-compatible" },
  { key: "xai", name: "xAI", baseUrl: "https://api.x.ai/v1", protocol: "openai-compatible" },
  { key: "mistral", name: "Mistral", baseUrl: "https://api.mistral.ai/v1", protocol: "openai-compatible" },
  { key: "together", name: "Together", baseUrl: "https://api.together.ai/v1", protocol: "openai-compatible" },
  { key: "fireworks", name: "Fireworks", baseUrl: "https://api.fireworks.ai/inference/v1", protocol: "openai-compatible" },
  { key: "cerebras", name: "Cerebras", baseUrl: "https://api.cerebras.ai/v1", protocol: "openai-compatible" },
  { key: "ollama", name: "Ollama(本地)", baseUrl: "http://127.0.0.1:11434/v1", protocol: "openai-compatible" },
  { key: "huggingface", name: "Hugging Face", baseUrl: "https://router.huggingface.co/v1", protocol: "openai-compatible" },
];
