export type ProviderKind = 'openai' | 'anthropic' | 'gemini' | 'xai' | 'openrouter' | 'meta' | 'compatible' | 'ollama' | 'llama'

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error' | 'unsupported'
  version?: string
  percent?: number
  message?: string
}

export interface VectorModel {
  id: string
  name: string
  images: boolean
  desktopTools?: boolean
  context?: number
  inputPrice?: number
  outputPrice?: number
}

export interface ProviderProfile {
  id: string
  name: string
  kind: ProviderKind
  baseUrl: string
  models: VectorModel[]
  keys: { id: string; label: string }[]
  keyId?: string
}

export interface ProviderDraft {
  id?: string
  name: string
  kind: Exclude<ProviderKind, 'llama'>
  baseUrl: string
}

export interface ModelRef {
  providerId: string
  modelId: string
}

export interface VectorUsage {
  input?: number
  output?: number
  cost?: number
  estimated?: boolean
  tokensPerSecond?: number
  promptSeconds?: number
}

export interface VectorAttachment {
  name: string
  type: string
  data: string
}

export interface VectorMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  status: 'complete' | 'generating' | 'stopped' | 'failed' | 'interrupted'
  attachments: { name: string; type: string }[]
  model?: ModelRef
  usage?: VectorUsage
  error?: string
}

export interface VectorChatSummary {
  id: string
  title: string
  updated: number
}

export interface VectorChat extends VectorChatSummary {
  instructions: string
  contextTurns: number
  temperature?: number
  maxOutput?: number
  model?: ModelRef
  messages: VectorMessage[]
  revisions: { savedAt: number; messages: VectorMessage[] }[]
}

export interface GenerationInput {
  text: string
  attachments: VectorAttachment[]
  model: ModelRef
  instructions: string
  contextTurns: number
  temperature?: number
  maxOutput?: number
  chatId?: string
  replaceFrom?: string
}

export interface VectorChatEvent {
  chatId: string
  messageId: string
  delta?: string
  finished?: boolean
}

export interface LocalModel {
  name: string
  bytes: number
  format?: string
  family?: string
  quantization?: string
  loaded: boolean
  vram?: number
  context?: number
  managedId?: string
  backend?: 'auto' | 'cpu' | 'vulkan'
  gpuLayers?: number
  desktopTools?: boolean
  ramEstimate?: number
}

export interface LocalStats {
  promptTokens?: number
  outputTokens?: number
  promptSeconds?: number
  generationSeconds?: number
  tokensPerSecond?: number
}

export type LocalModelEvent = { name: string; status: string; completed?: number; total?: number }

export const PROVIDER_OPTIONS = {
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  anthropic: { label: 'Anthropic Claude', baseUrl: 'https://api.anthropic.com/v1' },
  gemini: { label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' },
  xai: { label: 'xAI Grok', baseUrl: 'https://api.x.ai/v1' },
  openrouter: { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  meta: { label: 'Meta Muse Model API', baseUrl: 'https://api.meta.ai/v1' },
  compatible: { label: 'OpenAI compatible', baseUrl: '' },
  ollama: { label: 'Ollama', baseUrl: 'http://127.0.0.1:11434' },
} satisfies Record<Exclude<ProviderKind, 'llama'>, { label: string; baseUrl: string }>
