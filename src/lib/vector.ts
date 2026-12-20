import { create } from 'zustand'
import type { ModelRef, ProviderProfile, VectorChat, VectorChatEvent } from '../../electron/vectorTypes'

export async function vector<T>(operation: string, arg?: unknown): Promise<T> {
  if (!window.api) throw new Error('Open DZA Vector in the desktop app to use this workspace.')
  return window.api.vector(operation, arg) as Promise<T>
}

export const describeError = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')

export const modelKey = (ref: ModelRef): string => JSON.stringify([ref.providerId, ref.modelId])
export const parseModel = (key: string): ModelRef | undefined => {
  if (!key) return undefined
  const [providerId, modelId] = JSON.parse(key) as [string, string]
  return { providerId, modelId }
}

interface VectorState {
  chat?: VectorChat
  profiles: ProviderProfile[]
  defaultModel?: ModelRef
  agentDefault?: ModelRef
  desktopDefault?: ModelRef
  listVersion: number
  selection: number
  setProfiles(profiles: ProviderProfile[]): void
  open(id: string): Promise<void>
  newChat(): void
  accept(chat: VectorChat, selection: number): void
  receive(event: VectorChatEvent): void
  refresh(): Promise<void>
}

export const useVector = create<VectorState>((set, get) => ({
  profiles: [],
  listVersion: 0,
  selection: 0,
  setProfiles: (profiles) => set({ profiles }),
  open: async (id) => {
    const selection = get().selection + 1
    set({ selection })
    const chat = await vector<VectorChat | undefined>('chat', id)
    if (get().selection === selection) set({ chat })
  },
  newChat: () => set((st) => ({ chat: undefined, selection: st.selection + 1 })),
  accept: (chat, selection) => set((st) => ({ chat: st.selection === selection ? chat : st.chat, listVersion: st.listVersion + 1 })),
  receive: ({ chatId, messageId, delta, finished }) => {
    if (finished) {
      const selection = get().selection
      set((st) => ({ listVersion: st.listVersion + 1 }))
      if (get().chat?.id === chatId) void vector<VectorChat | undefined>('chat', chatId).then((chat) => {
        if (chat && get().selection === selection && get().chat?.id === chatId) set({ chat })
      }).catch(() => undefined)
    } else if (delta) set((st) => {
      if (st.chat?.id !== chatId) return st
      return { chat: { ...st.chat, messages: st.chat.messages.map((message) =>
        message.id === messageId && message.status === 'generating' ? { ...message, text: message.text + delta } : message) } }
    })
  },
  refresh: async () => {
    const [profiles, defaultModel, agentDefault, desktopDefault] = await Promise.all([
      vector<ProviderProfile[]>('profiles'),
      vector<ModelRef | undefined>('chat.default'),
      vector<ModelRef | undefined>('agents.default'),
      vector<ModelRef | undefined>('desktop.default'),
    ])
    set({ profiles, defaultModel, agentDefault, desktopDefault })
  },
}))
