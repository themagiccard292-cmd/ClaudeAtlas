import { create } from 'zustand'
import type { ChatOptions, HardwareInfo, LocalModel, LocalModelEvent, LocalServerState, ModelRef, ProviderProfile, Section, UsageRow, VectorAttachment, VectorChat, VectorChatSummary, VectorModel } from '../../electron/vector/types'
import { useStore } from '../store'
import type { OtherModel } from '../types'
import { client } from './backend'

/** The window's side of AI Chat, API Providers and Local Models. The work happens in the main process (electron/vector). */
export type { ModelRef, VectorModel } from '../../electron/vector/types'

export async function call<T = void>(op: string, arg?: unknown): Promise<T> {
  const r = await window.api?.vector(op, arg)
  if (!r) throw new Error('This only works in the desktop app.')
  if (r.error) throw new Error(r.error)
  return r.value as T
}
/** For buttons: does it, and shows what went wrong. Resolves to undefined on failure. */
export async function attempt<T>(work: Promise<T>): Promise<T | undefined> {
  try { return await work } catch (e) { useStore.getState().toast(e instanceof Error ? e.message : String(e), 'error'); return undefined }
}

export interface Draft { text: string; files: VectorAttachment[]; editing?: string }
const EMPTY: Draft = { text: '', files: [] }
export const OPTIONS: ChatOptions = { instructions: '', contextTurns: 1000 }

interface VectorState {
  loaded: boolean
  profiles: ProviderProfile[]
  defaults: Partial<Record<Section, ModelRef>>
  usage: UsageRow[]
  month: UsageRow[]
  chats: VectorChatSummary[]
  query: string
  chat: VectorChat | null
  running: string[]
  /** Options and model of a chat that doesn't exist yet. */
  options: ChatOptions
  model?: ModelRef
  drafts: Record<string, Draft>
  local: LocalModel[]
  ollama: boolean
  server?: LocalServerState
  hardware?: HardwareInfo
  jobs: Record<string, LocalModelEvent>
  localTab: 'mine' | 'find' | 'server'
  providerId: string | null
  dialog: { kind: 'provider'; id?: string } | { kind: 'model'; id: string; model?: VectorModel } | { kind: 'local'; id: string } | { kind: 'options' } | { kind: 'versions' } | null
}
export const useVector = create<VectorState>(() => ({
  loaded: false, profiles: [], defaults: {}, usage: [], month: [], chats: [], query: '', chat: null, running: [], options: OPTIONS, drafts: {}, local: [], ollama: false, jobs: {}, localTab: 'mine', providerId: null, dialog: null,
}))
const set = useVector.setState
const get = useVector.getState

export async function refreshProviders(): Promise<void> {
  const v = await call<Pick<VectorState, 'profiles' | 'defaults' | 'usage' | 'month'>>('providers')
  set({ ...v, loaded: true })
}
export async function refreshChats(): Promise<void> { set({ chats: await call<VectorChatSummary[]>('chats', get().query) }) }
export async function refreshLocal(): Promise<void> {
  const v = await call<{ models: LocalModel[]; ollama: boolean; server: LocalServerState }>('local')
  set({ local: v.models, ollama: v.ollama, server: v.server })
}
/** After anything that changes a local model: the list, and the model pickers that offer it. */
export const refreshModels = () => Promise.all([refreshLocal(), refreshProviders()]).then(() => undefined)

export async function openChat(id: string | null): Promise<void> {
  if (!id) { set((s) => ({ chat: null, options: OPTIONS, model: s.chat?.model ?? s.model })); return }
  const chat = await attempt(call<VectorChat | undefined>('chat', id))
  if (chat) set({ chat })
}
export const draftKey = () => get().chat?.id ?? 'new'
export const useDraft = (): Draft => useVector((s) => s.drafts[s.chat?.id ?? 'new'] ?? EMPTY)
export function setDraft(p: Partial<Draft>, key = draftKey()): void { set((s) => ({ drafts: { ...s.drafts, [key]: { ...EMPTY, ...s.drafts[key], ...p } } })) }

/** The chat's own model, else the last one used, else the default, else the only one there is. */
export function chatModel(s: VectorState): ModelRef | undefined {
  const ok = (r?: ModelRef) => (r && findModel(s.profiles, r) ? r : undefined)
  const all = s.profiles.flatMap((p) => p.models.map((m) => ({ providerId: p.id, modelId: m.id })))
  return ok(s.chat?.model) ?? (s.chat ? undefined : ok(s.model)) ?? ok(s.defaults.chat) ?? (all.length === 1 ? all[0] : undefined)
}
export function findModel(profiles: ProviderProfile[], ref?: ModelRef): { profile: ProviderProfile; model: VectorModel } | undefined {
  const profile = profiles.find((p) => p.id === ref?.providerId)
  const model = profile?.models.find((m) => m.id === ref?.modelId)
  return profile && model && { profile, model }
}
export const canUseTools = (m: VectorModel): boolean => m.tools ?? m.desktopTools ?? false

export async function setOptions(o: Partial<ChatOptions & { model: ModelRef }>): Promise<void> {
  const { chat } = get()
  if (!chat) { const { model, ...rest } = o; set((s) => ({ options: { ...s.options, ...rest }, model: model ?? s.model })); return }
  const { instructions, contextTurns, temperature, topP, maxOutput, model } = { ...chat, ...o }
  const saved = await attempt(call('chat.options', { id: chat.id, options: { instructions, contextTurns, temperature, topP, maxOutput, model } }).then(() => true))
  if (saved) set((s) => (s.chat?.id === chat.id ? { chat: { ...s.chat, ...o } } : {}))
}

export async function sendChat(input: { text: string; files?: VectorAttachment[]; replaceFrom?: string }): Promise<boolean> {
  const s = get()
  const model = chatModel(s)
  if (!model) { useStore.getState().toast('Choose a model first.', 'warn'); return false }
  const o = s.chat ?? s.options
  const chat = await attempt(call<VectorChat>('chat.start', { chatId: s.chat?.id, replaceFrom: input.replaceFrom, text: input.text, attachments: input.files ?? [], model,
    instructions: o.instructions, contextTurns: o.contextTurns, temperature: o.temperature, topP: o.topP, maxOutput: o.maxOutput }))
  if (!chat) return false
  // still looking at the same place? (the user may have opened another chat in the meantime)
  if (get().chat?.id === s.chat?.id) set({ chat })
  set((v) => ({ model, running: [...v.running.filter((x) => x !== chat.id), ...(chat.messages.at(-1)?.status === 'generating' ? [chat.id] : [])] }))
  void refreshChats()
  return true
}

/** One-time setup in the main window: load everything and follow progress. */
export function startVector(): () => void {
  const api = window.api
  if (!api?.vector) return () => undefined
  void refreshProviders().catch(() => undefined)
  void refreshChats().catch(() => undefined)
  void call<string[]>('chat.running').then((running) => set({ running })).catch(() => undefined)
  // words arrive faster than the screen refreshes: collect them and paint once per frame
  let pending = new Map<string, string>(), frame = 0
  const paint = () => {
    frame = 0
    const add = pending
    pending = new Map()
    set((s) => (s.chat?.messages.some((m) => add.has(m.id)) ? { chat: { ...s.chat, messages: s.chat.messages.map((m) => (add.has(m.id) ? { ...m, text: m.text + add.get(m.id) } : m)) } } : {}))
  }
  const offChat = api.onVectorChat((e) => {
    if (e.delta) {
      pending.set(e.messageId, (pending.get(e.messageId) ?? '') + e.delta)
      frame ||= requestAnimationFrame(paint)
    }
    if (!e.finished) return
    set((s) => ({ running: s.running.filter((x) => x !== e.chatId) }))
    void call<VectorChat | undefined>('chat', e.chatId).then((chat) => { pending.delete(e.messageId); if (chat && get().chat?.id === e.chatId) set({ chat }) }).catch(() => undefined)
    void refreshProviders().catch(() => undefined) // usage totals
    void refreshChats().catch(() => undefined)
  })
  const offLocal = api.onVectorLocal((e) => {
    set((s) => { const { [e.name]: _old, ...jobs } = s.jobs; return { jobs: e.done ? jobs : { ...jobs, [e.name]: e } } })
    if (e.done) void refreshModels().catch(() => undefined)
  })
  return () => { offChat(); offLocal(); cancelAnimationFrame(frame) }
}
export const vectorBusy = () => get().running.length > 0 || Object.keys(get().jobs).length > 0

// ---------------------------------------------------------------- words and numbers
export const bytes = (n: number): string => (n >= 1e9 * 1.0737 ? `${(n / 2 ** 30).toFixed(n < 10 * 2 ** 30 ? 1 : 0)} GB` : `${Math.max(1, Math.round(n / 2 ** 20))} MB`)
export const tokens = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}M` : n >= 1000 ? `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k` : String(n))
export const money = (n: number): string => (n === 0 ? '$0' : n < 0.0001 ? '<$0.0001' : `$${n.toFixed(n < 0.01 ? 4 : n < 1 ? 3 : 2)}`)
export const perMillion = (n?: number): string | undefined => (n === undefined ? undefined : `$${Number((n * 1e6).toPrecision(4))}`)

/** A number typed by hand; empty means "not set". NaN when it isn't a number. */
export const optional = (text: string): number | undefined => (text.trim() === '' ? undefined : Number(text.replace(/[\s,](?=\d{3}\b)/g, '').replace(',', '.')))

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
export async function readFiles(list: Iterable<File>): Promise<VectorAttachment[]> {
  const out: VectorAttachment[] = []
  for (const f of list) {
    const type = IMAGE_TYPES.includes(f.type) ? f.type : f.type === 'application/pdf' ? f.type : 'text/plain'
    const limit = type === 'text/plain' ? 2 ** 20 : type === 'application/pdf' ? 16 * 2 ** 20 : 8 * 2 ** 20
    if (f.size > limit) { useStore.getState().toast(`“${f.name}” is too big. Pictures can be up to 8 MB, PDFs 16 MB and text files 1 MB.`, 'warn'); continue }
    const url = await new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error); r.readAsDataURL(f) }).catch(() => '')
    const data = url.slice(url.indexOf(',') + 1)
    if (!url || !data || url === 'data:') { useStore.getState().toast(`“${f.name}” is empty or could not be read.`, 'warn'); continue }
    if (type === 'text/plain' && /[\x00]/.test(atob(data.slice(0, 40_000 - (40_000 % 4))))) { useStore.getState().toast(`“${f.name}” isn’t a kind of file a chat can read. Use pictures, PDFs or text files.`, 'warn'); continue }
    out.push({ name: f.name || 'picture', type, data })
  }
  return out
}

// ---------------------------------------------------------------- the model behind "Other" in OS Agent
export const named = (ref: ModelRef): OtherModel => ({ providerId: ref.providerId, modelId: ref.modelId, name: findModel(get().profiles, ref)?.model.name ?? ref.modelId })
export function setOther(ref: ModelRef | undefined): void {
  void attempt(call('default.set', { section: 'desktop', ref }).then(refreshProviders).then(() => { client.send({ type: 'settings.set', patch: { other_model: ref ? named(ref) : null } }) }))
}
/** What to start with when "Other" is chosen for the first time. */
export function suggestTools(section: Section): ModelRef | undefined {
  const { defaults, profiles } = get()
  const all = profiles.flatMap((p) => p.models.filter(canUseTools).map((m) => ({ providerId: p.id, modelId: m.id })))
  return defaults[section] ?? (all.length === 1 ? all[0] : undefined)
}
