import { useStore } from '../store'
import type { Provider, Subscription } from '../types'

export const PROVIDERS: Record<Subscription, { name: string; product: string; plan: string; tone: 'claude' | 'gpt' }> = {
  claude: { name: 'Claude', product: 'Claude Code', plan: 'Claude Pro', tone: 'claude' },
  chatgpt: { name: 'ChatGPT', product: 'Codex', plan: 'ChatGPT plan', tone: 'gpt' },
}
/** Everything ChatGPT-related is blue; Claude keeps its terracotta. */
export const CHATGPT_BLUE = '#2F6FEB'
export const CHATGPT_GLOW = '#3B8BFF'

/** `model`: the name of the model, for 'other'. */
export const agentName = (p: Provider | null | undefined, model?: string): string => (p === 'other' ? model || useStore.getState().settings.other_model?.name || 'The model' : PROVIDERS[p ?? 'claude'].name)
/** The colour that stands for an AI: Claude's terracotta, ChatGPT's blue, the app's own accent for every other model. */
export const dotColor = (p: Provider | null | undefined): string => (p === 'other' ? 'bg-accent' : p === 'chatgpt' ? 'bg-gpt' : 'bg-claude')

/** The AI the UI is "about" right now: the one running, else the one chosen for the next message, else the open chat's, else the default. */
/** The AI that answers the next message, as shown under the message box. */
export function providerOf(s: ReturnType<typeof useStore.getState>): Provider {
  if (s.agentState !== 'idle' && s.runProvider) return s.runProvider
  if (s.ui.composeProvider) return s.ui.composeProvider
  const chat = s.activeChatId ? s.chats.find((c) => c.id === s.activeChatId) : undefined
  return chat?.provider ?? s.settings.provider
}
export const useProvider = (): Provider => useStore(providerOf)

export interface GptModel {
  id: string
  name: string
  desc: string
  minCli?: string // Codex CLI version this model needs
}

/** The ChatGPT lineup in Codex (OpenAI's "Models" page). "" = let Codex choose for your plan. Which ones you can use depends on your ChatGPT plan. */
export const CHATGPT_MODELS: GptModel[] = [
  { id: '', name: 'Default', desc: 'Whatever Codex picks for your ChatGPT plan' },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', desc: 'Most capable — demanding code, apps and research' },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', desc: 'Everyday coding, writing and multi-step work' },
  { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', desc: 'Close to GPT-6 Astra for complex work, lower cost' },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', desc: 'Fast and efficient — visuals and computer use', minCli: '0.159.0' },
  { id: 'gpt-6-astra', name: 'GPT-6 Astra', desc: 'Reasoning plus computer use for complex work' },
  { id: 'gpt-6-luna', name: 'GPT-6 Luna', desc: 'Most efficient — focused, repeatable tasks' },
]

export const CLAUDE_MODELS: Array<{ id: string; name: string; desc: string }> = [
  { id: '', name: 'Default', desc: 'Whatever Claude Code picks for your plan' },
  { id: 'opus', name: 'Opus', desc: 'Most capable, best for complex tasks' },
  { id: 'sonnet', name: 'Sonnet', desc: 'Fast and smart for everyday tasks' },
  { id: 'haiku', name: 'Haiku', desc: 'Fastest, lightest on your plan limit' },
]

export const gptModelName = (id: string): string => CHATGPT_MODELS.find((m) => m.id === id)?.name ?? (id || 'Default')

/** Is the installed Codex ("codex-cli 0.150.0") at least `min`? null = can't tell. */
export function cliAtLeast(version: string | undefined, min: string): boolean | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(version ?? '')
  if (!m) return null
  const have = [Number(m[1]), Number(m[2]), Number(m[3])]
  const need = min.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (have[i] !== need[i]) return have[i] > need[i]
  return true
}
