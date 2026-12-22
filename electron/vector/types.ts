/** Shapes shared by the main process and the window (type-only there, apart from the PROVIDERS table). */

export type ProviderKind = 'openai' | 'anthropic' | 'gemini' | 'xai' | 'openrouter' | 'meta' | 'compatible' | 'ollama' | 'llama'
export type EditableKind = Exclude<ProviderKind, 'llama'>
export type Section = 'chat' | 'agents' | 'desktop'

/** Adding a provider that speaks one of the known protocols is one line here. */
export const PROVIDERS: Record<EditableKind, { label: string; baseUrl: string; protocol: 'responses' | 'messages' | 'gemini' | 'chat' | 'ollama'; key: 'required' | 'optional' | 'none'; keysAt: string; about: string }> = {
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', protocol: 'responses', key: 'required', keysAt: 'https://platform.openai.com/api-keys', about: 'GPT models' },
  anthropic: { label: 'Anthropic Claude', baseUrl: 'https://api.anthropic.com/v1', protocol: 'messages', key: 'required', keysAt: 'https://platform.claude.com/settings/keys', about: 'Claude models' },
  gemini: { label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', protocol: 'gemini', key: 'required', keysAt: 'https://aistudio.google.com/apikey', about: 'Gemini models' },
  xai: { label: 'xAI Grok', baseUrl: 'https://api.x.ai/v1', protocol: 'chat', key: 'required', keysAt: 'https://console.x.ai', about: 'Grok models' },
  openrouter: { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', protocol: 'chat', key: 'required', keysAt: 'https://openrouter.ai/keys', about: 'Many companies’ models with one key' },
  meta: { label: 'Meta Muse', baseUrl: 'https://api.meta.ai/v1', protocol: 'chat', key: 'required', keysAt: 'https://ai.developer.meta.com', about: 'Muse models' },
  compatible: { label: 'Custom (OpenAI-compatible)', baseUrl: '', protocol: 'chat', key: 'optional', keysAt: '', about: 'Any service or server that speaks the OpenAI chat format' },
  ollama: { label: 'Ollama', baseUrl: 'http://127.0.0.1:11434', protocol: 'ollama', key: 'none', keysAt: '', about: 'Models you run with Ollama' },
}

export interface VectorModel {
  id: string
  name: string
  images: boolean
  /** Can use tools. Agents and OS Agent need this. (`desktopTools` is what the 4.1 beta called it.) */
  tools?: boolean
  desktopTools?: boolean
  context?: number
  maxOutput?: number
  /** US dollars per token. Set by the provider's own list, by the price table, or by hand. */
  inputPrice?: number
  outputPrice?: number
  /** Added or edited by hand: "Find models" must not overwrite or drop it. */
  manual?: boolean
}

export interface ProviderKey { id: string; label: string; session?: boolean }
export interface ProviderProfile {
  id: string
  name: string
  kind: ProviderKind
  baseUrl: string
  models: VectorModel[]
  keys: ProviderKey[]
  keyId?: string
}
export interface ProviderDraft { id?: string; name: string; kind: EditableKind; baseUrl: string }
export interface ModelRef { providerId: string; modelId: string }

export interface VectorUsage {
  input?: number
  output?: number
  cached?: number
  cacheWrite?: number
  cost?: number
  /** True when the cost is worked out from list prices instead of being reported by the provider. */
  estimated?: boolean
  tokensPerSecond?: number
  promptSeconds?: number
}
export interface UsageRow { providerId: string; provider: string; modelId: string; requests: number; input: number; output: number; cost: number | null; unpriced: number }

export interface VectorAttachment { name: string; type: string; data: string }
export type StopKind = 'end' | 'length' | 'tools' | 'refusal'

export interface VectorMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  status: 'complete' | 'generating' | 'stopped' | 'failed' | 'interrupted'
  attachments: { name: string; type: string }[]
  model?: ModelRef
  usage?: VectorUsage
  error?: string
  stop?: StopKind
  /** How many earlier messages were left out so the request fits the model. */
  dropped?: number
}
export interface VectorChatSummary { id: string; title: string; updated: number }
export interface ChatOptions { instructions: string; contextTurns: number; temperature?: number; topP?: number; maxOutput?: number }
export interface VectorChat extends VectorChatSummary, ChatOptions {
  model?: ModelRef
  messages: VectorMessage[]
  revisions: { savedAt: number; messages: VectorMessage[] }[]
}
export interface GenerationInput extends ChatOptions {
  text: string
  attachments: VectorAttachment[]
  model: ModelRef
  chatId?: string
  replaceFrom?: string
}
export interface VectorChatEvent { chatId: string; messageId: string; delta?: string; finished?: boolean }

export type LocalBackend = 'auto' | 'cpu' | 'vulkan'
export type Fit = 'gpu' | 'split' | 'ram' | 'tight' | 'no'
export interface FitReport { fit: Fit; need: number; text: string }

export interface LocalModel {
  id: string
  runtime: 'llama' | 'ollama'
  name: string
  bytes: number
  format?: string
  family?: string
  quantization?: string
  loaded: boolean
  loading?: boolean
  vram?: number
  context?: number
  trainedContext?: number
  autoContext?: boolean
  layers?: number
  backend?: LocalBackend
  runningOn?: 'cpu' | 'vulkan'
  gpuLayers?: number
  tools?: boolean
  images?: boolean
  fit?: FitReport
  missing?: boolean
  lastBenchmark?: LocalStats
}
export interface LocalStats { promptTokens?: number; outputTokens?: number; promptSeconds?: number; generationSeconds?: number; tokensPerSecond?: number; at?: number }
export interface LocalModelEvent { name: string; status: string; completed?: number; total?: number; done?: boolean }

export interface GpuInfo { name: string; total?: number; used?: number; usage?: number; temperature?: number }
export interface HardwareInfo { cpu: string; threads: number; arch: string; ram: number; free: number; cpuUsage?: number; gpus: GpuInfo[]; gpuReady: boolean }

export interface HubModel { repo: string; downloads: number; likes: number; updated?: string; gated: boolean }
export interface HubFile { repo: string; name: string; files: { path: string; size: number; sha256?: string }[]; bytes: number; quantization?: string; fit: FitReport; recommended?: boolean }

export interface LocalServerState { running: boolean; port: number; url: string; key: string; error?: string }

// ---- one model step, as the Python tool loop (Agents, OS Agent) asks for it
export interface ToolSpec { name: string; description: string; inputSchema: Record<string, unknown> }
export interface ToolCall { id: string; name: string; arguments: Record<string, unknown>; invalid?: string }
export type Turn =
  | { role: 'user'; text: string; attachments?: VectorAttachment[] }
  | { role: 'assistant'; text: string; calls?: ToolCall[]; raw?: unknown; /** Earlier turns were shortened since: signatures tied to the exact conversation no longer hold. */ stale?: boolean }
  | { role: 'tool'; id: string; name: string; text: string; image?: string; error?: boolean }
export interface StepResult { text: string; calls: ToolCall[]; usage: VectorUsage; stop: StopKind; raw?: unknown }
