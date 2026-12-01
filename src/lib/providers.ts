import { useStore } from '../store'
import type { Provider } from '../types'

export const PROVIDERS: Record<Provider, { name: string; product: string; plan: string; tone: 'claude' | 'gpt' }> = {
  claude: { name: 'Claude', product: 'Claude Code', plan: 'Claude Pro', tone: 'claude' },
  chatgpt: { name: 'ChatGPT', product: 'Codex', plan: 'ChatGPT plan', tone: 'gpt' },
}
/** Everything ChatGPT-related is blue; Claude keeps its terracotta. */
export const CHATGPT_BLUE = '#2F6FEB'
export const CHATGPT_GLOW = '#3B8BFF'

export const agentName = (p: Provider | null | undefined): string => PROVIDERS[p ?? 'claude'].name

/** The AI the UI is "about" right now: the one running, else the one chosen for the next message, else the open chat's, else the default. */
export function useProvider(): Provider {
  return useStore((s) => {
    if (s.agentState !== 'idle' && s.runProvider) return s.runProvider
    if (s.ui.composeProvider) return s.ui.composeProvider
    const chat = s.activeChatId ? s.chats.find((c) => c.id === s.activeChatId) : undefined
    return chat?.provider ?? s.settings.provider
  })
}
