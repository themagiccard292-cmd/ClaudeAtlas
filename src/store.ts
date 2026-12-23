import { create } from 'zustand'
import type { BackendEvent, ConnState } from './lib/backend'
import { pendingAppearance } from './lib/appearance'
import { LOOK_DEFAULTS } from './lib/theme'
import type { OtherModel, Subscription, AccountState, AgentInfo, AgentLogEntry, Computer, ContextInfo, Provider, UpdateStatus, AgentState, Approval, AuthStatus, BackendInfo, Chat, ChatMeta, Item, ReadyInfo, Schedule, Settings, Toast, VoiceMode, Workflow } from './types'

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  provider: 'claude',
  other_model: null,
  codex_path: '',
  chatgpt_model: '',
  chatgpt_effort: '',
  claude_path: '',
  model: '',
  effort: '',
  approval_mode: 'smart',
  screenshot_max_edge: 1280,
  jpeg_quality: 72,
  auto_screenshot: true,
  settle_ms: 350,
  max_actions: 150,
  human_mouse: true,
  privacy_guard: true,
  blocked_keywords: '',
  draw_cursor: true,
  hud_enabled: true,
  minimize_mode: 'auto',
  accent: '',
  look: LOOK_DEFAULTS,
  themes: [],
  density: 'comfortable',
  glow_color: '',
  hud_position: 'bottom',
  notifications: true,
  live_view: 'off',
  live_fps: 10,
  live_width: 960,
  live_quality: 55,
  screen_glow: true,
  agent_cursor: true,
  speak_responses: false,
  stt_model: 'base.en',
  stt_language: 'en',
  tts_voice: 'en-US-AriaNeural',
  tts_rate: '+0%',
  hands_free: false,
  live_voice: false,
  wake_word_enabled: false,
  wake_word: 'hey claude',
}

/** The sections. 'chats' is the OS Agent (the name is older than the others). */
export type View = 'chat' | 'agents' | 'chats' | 'local' | 'api'
const VIEWS: View[] = ['chat', 'agents', 'chats', 'local', 'api']
const lastView = (): View => { try { const v = localStorage.getItem('view') as View; return VIEWS.includes(v) ? v : 'chats' } catch { return 'chats' } }

interface LoginFlow {
  active: boolean
  url: string
  error: string
}

interface State {
  conn: ConnState
  backend: BackendInfo | null
  ready: ReadyInfo | null
  settings: Settings
  auth: AuthStatus | null
  codex: AuthStatus | null
  login: Record<Subscription, LoginFlow>
  install: Record<Subscription, { active: boolean; lines: string[]; error: string }>
  runProvider: Provider | null
  context: Partial<Record<Provider, ContextInfo>>
  agents: AgentInfo[]
  account: AccountState | null
  accountAgents: AgentInfo[]
  remoteActive: { device: string; what: string; ts: number } | null
  agentsPaused: boolean
  browserReady: boolean
  computers: Computer[]
  agentLogs: Record<string, AgentLogEntry[]>
  agentMemory: Record<string, string>
  computerTests: Record<string, { ok: boolean; detail: string }>
  update: UpdateStatus
  chats: ChatMeta[]
  workflows: Workflow[]
  schedules: Schedule[]
  activeChatId: string | null
  items: Item[]
  agentState: AgentState
  runningChatId: string | null
  approvals: Approval[]
  voice: { mode: VoiceMode; level: number; micError: string; lastTranscript: string; heard: string; modelState: 'idle' | 'loading' | 'ready' | 'error'; modelMessage: string }
  hud: { status: string; steps: number }
  toasts: Toast[]
  ui: { sidebarOpen: boolean; settingsOpen: boolean; settingsTab: string; workflowDraft: { name: string; prompt: string; id?: string } | null; livePanel: boolean; whatsNew: boolean; view: View; agentId: string | null; agentDraft: Partial<AgentInfo> | null; computersOpen: boolean; accountOpen: boolean; customize: boolean; palette: boolean; scheduleFor: string | null; legal: 'privacy' | 'terms' | null; composeProvider: Provider | null }

  setUpdate(u: UpdateStatus): void
  setConn(c: ConnState): void
  setBackend(b: BackendInfo | null): void
  setVoice(p: Partial<State['voice']>): void
  newChat(): void
  setUi(p: Partial<State['ui']>): void
  toast(text: string, kind?: Toast['kind']): void
  dismissToast(id: number): void
  handleEvent(e: BackendEvent): void
}

let toastSeq = 1

/** What the backend sends for one account agent (definition + last status pushed by the computer that runs it). */
interface AccountAgentRow {
  id: string
  host_device: string | null
  host_name: string
  host_online: boolean
  mine: boolean
  warning?: string
  name: string
  role: string
  provider: Provider
  model_ref?: OtherModel | null
  cli_model?: string
  mode: AgentInfo['mode']
  interval_min: number
  enabled: boolean
  browser: boolean
  computers: string[]
  autonomy: AgentInfo['autonomy']
  status: Partial<AgentInfo> & { running?: boolean; phase?: string }
}

export const toAccountAgent = (r: AccountAgentRow): AgentInfo => ({
  id: `cloud:${r.id}`,
  name: r.name,
  role: r.role,
  provider: r.provider,
  model_ref: r.model_ref ?? null,
  cli_model: r.cli_model ?? '',
  mode: r.mode,
  interval_min: r.interval_min,
  enabled: r.enabled && (r.status.fails ?? 0) < 3, // the definition decides; the host only overrides it after repeated failures
  browser: r.browser,
  computers: r.computers ?? [],
  autonomy: r.autonomy,
  next_run: r.status.next_run ?? null,
  last_run: r.status.last_run ?? null,
  last_status: r.status.last_status ?? '',
  fails: r.status.fails ?? 0,
  runs: r.status.runs ?? 0,
  pending: r.status.pending ?? 0,
  running: !!r.status.running,
  phase: r.status.phase ?? '',
  since: null,
  has_memory: false,
  account: { row: r.id, host: r.host_device, host_name: r.host_name, host_online: r.host_online, mine: r.mine, warning: r.warning || '' },
})

/** This computer's own agents plus the account's agents (the local copies of account agents are hidden: the account entry shows them). */
export const mergeAgents = (local: AgentInfo[], account: AgentInfo[]): AgentInfo[] => [...local.filter((a) => !a.cloud_id), ...account]

export const useStore = create<State>((set, get) => ({
  conn: 'connecting',
  backend: null,
  ready: null,
  settings: DEFAULT_SETTINGS,
  auth: null,
  codex: null,
  login: { claude: { active: false, url: '', error: '' }, chatgpt: { active: false, url: '', error: '' } },
  install: { claude: { active: false, lines: [], error: '' }, chatgpt: { active: false, lines: [], error: '' } },
  runProvider: null,
  context: {},
  agents: [],
  account: null,
  accountAgents: [],
  remoteActive: null,
  agentsPaused: false,
  browserReady: false,
  computers: [],
  agentLogs: {},
  agentMemory: {},
  computerTests: {},
  update: { state: 'idle' },
  chats: [],
  workflows: [],
  schedules: [],
  activeChatId: null,
  items: [],
  agentState: 'idle',
  runningChatId: null,
  approvals: [],
  voice: { mode: 'idle', level: 0, micError: '', lastTranscript: '', heard: '', modelState: 'idle', modelMessage: '' },
  hud: { status: '', steps: 0 },
  toasts: [],
  ui: { sidebarOpen: true, settingsOpen: false, settingsTab: 'general', workflowDraft: null, livePanel: false, whatsNew: false, view: lastView(), agentId: null, agentDraft: null, computersOpen: false, accountOpen: false, customize: false, palette: false, scheduleFor: null, legal: null, composeProvider: null },

  setUpdate: (update) => set({ update }),
  setConn: (conn) => set({ conn }),
  setBackend: (backend) => set({ backend }),
  setVoice: (p) => set((s) => ({ voice: { ...s.voice, ...p } })),
  newChat: () => set((s) => ({ activeChatId: null, items: [], context: {}, ui: { ...s.ui, composeProvider: null } })),
  setUi: (p) => {
    if (p.view) try { localStorage.setItem('view', p.view) } catch { /* storage unavailable: start in OS Agent next time */ }
    set((s) => ({ ui: { ...s.ui, ...p } }))
  },
  toast: (text, kind = 'info') => {
    const id = toastSeq++
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, kind }] }))
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 8000 : 4500)
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  handleEvent: (e) => {
    const s = get()
    switch (e.type) {
      case 'ready':
        // fires on every (re)connect: drop approvals from a previous backend; the new one re-sends the real pending ones
        set({ ready: e as unknown as ReadyInfo, approvals: [] })
        break
      case 'settings':
        set({ settings: { ...DEFAULT_SETTINGS, ...(e.settings as Settings), ...pendingAppearance() } }) // a slider still being dragged wins over the echo of its earlier value
        break
      case 'auth.status': {
        const { type: _t, ...auth } = e
        set({ auth: auth as unknown as AuthStatus, login: auth.subscription_ok ? { ...s.login, claude: { active: false, url: '', error: '' } } : s.login })
        break
      }
      case 'codex.status': {
        const { type: _t, ...codex } = e
        set({ codex: codex as unknown as AuthStatus, login: codex.subscription_ok ? { ...s.login, chatgpt: { active: false, url: '', error: '' } } : s.login })
        break
      }
      case 'auth.login.started': {
        const w: Subscription = e.which === 'chatgpt' ? 'chatgpt' : 'claude'
        set({ login: { ...s.login, [w]: { active: !!e.started, url: '', error: e.started ? '' : s.login[w].error } } })
        break
      }
      case 'auth.login.url': {
        const w: Subscription = e.which === 'chatgpt' ? 'chatgpt' : 'claude'
        set({ login: { ...s.login, [w]: { ...s.login[w], url: e.url as string } } })
        break
      }
      case 'auth.login.done': {
        const w: Subscription = e.which === 'chatgpt' ? 'chatgpt' : 'claude'
        set({ login: { ...s.login, [w]: { active: false, url: '', error: e.ok ? '' : (e.detail as string) || 'Sign-in did not complete.' } } })
        break
      }
      case 'auth.install.started': {
        const w: Subscription = e.which === 'chatgpt' ? 'chatgpt' : 'claude'
        set({ install: { ...s.install, [w]: { active: !!e.started, lines: [], error: '' } } })
        break
      }
      case 'auth.install.line': {
        const w: Subscription = e.which === 'chatgpt' ? 'chatgpt' : 'claude'
        set({ install: { ...s.install, [w]: { ...s.install[w], lines: [...s.install[w].lines.slice(-5), e.line as string] } } })
        break
      }
      case 'auth.install.done': {
        const w: Subscription = e.which === 'chatgpt' ? 'chatgpt' : 'claude'
        set({ install: { ...s.install, [w]: { active: false, lines: s.install[w].lines, error: e.ok ? '' : (e.detail as string) || 'Installation did not finish.' } } })
        break
      }
      case 'chats': {
        const chats = e.chats as ChatMeta[]
        // the open chat was deleted: don't keep showing a ghost
        set(s.activeChatId && !chats.some((c) => c.id === s.activeChatId) ? { chats, activeChatId: null, items: [] } : { chats })
        break
      }
      case 'workflows':
        set({ workflows: e.workflows as Workflow[] })
        break
      case 'schedules':
        set({ schedules: e.schedules as Schedule[] })
        break
      case 'diagnostics':
        window.dispatchEvent(new CustomEvent('diagnostics', { detail: e.text as string }))
        break
      case 'chat.opened': {
        const chat = e.chat as Chat
        set({ activeChatId: chat.id, items: chat.items, context: chat.context ?? {}, ui: { ...s.ui, composeProvider: null } })
        break
      }
      case 'context': {
        if (e.chat_id !== s.activeChatId) break
        const p = (e.provider === 'chatgpt' ? 'chatgpt' : 'claude') as Provider
        const prev = s.context[p]
        set({ context: { ...s.context, [p]: { used: e.used as number, window: e.window as number, approx: !!e.approx } } })
        const pct = e.percent as number
        if (pct >= 90 && !(prev && Math.round((prev.used * 100) / prev.window) >= 90)) s.toast(`This chat’s context is ${pct}% full — start a new chat soon so answers stay sharp.`, 'warn')
        break
      }
      case 'agents': {
        const agents = e.agents as AgentInfo[]
        set({ agents, agentsPaused: !!e.paused, browserReady: !!e.browser_ready, ui: s.ui.agentId && !agents.some((a) => a.id === s.ui.agentId) ? { ...s.ui, agentId: null } : s.ui })
        break
      }
      case 'computers':
        set({ computers: e.computers as Computer[] })
        break
      case 'account': {
        const { type: _t, ...acct } = e
        const a = acct as unknown as AccountState
        if (!a.signed_in && s.accountAgents.length) set({ account: a, accountAgents: [] })
        else set({ account: a })
        if (s.account?.signed_in && !a.signed_in && a.notice) s.toast(a.notice, 'warn')
        break
      }
      case 'account.agents': {
        const accountAgents = (e.agents as AccountAgentRow[]).map(toAccountAgent)
        set({ accountAgents, ui: s.ui.agentId?.startsWith('cloud:') && !accountAgents.some((a) => a.id === s.ui.agentId) ? { ...s.ui, agentId: null } : s.ui })
        break
      }
      case 'account.login.url':
        void window.api?.openExternal(e.url as string)
        break
      case 'cloud.agents.log':
        set({ agentLogs: { ...s.agentLogs, [`cloud:${e.agent_id as string}`]: e.entries as AgentLogEntry[] }, agentMemory: { ...s.agentMemory, [`cloud:${e.agent_id as string}`]: (e.memory as string) || '' } })
        break
      case 'remote.activity':
        set({ remoteActive: e.ts ? { device: e.device as string, what: e.what as string, ts: Date.now() } : null })
        break
      case 'computers.test':
        set({ computerTests: { ...s.computerTests, [e.id as string]: { ok: !!e.ok, detail: (e.detail as string) || '' } } })
        break
      case 'agent.log': {
        const id = e.agent_id as string
        if (!(id in s.agentLogs)) break // not opened yet: loaded in full when it is
        set({ agentLogs: { ...s.agentLogs, [id]: [...s.agentLogs[id].slice(-299), e.entry as AgentLogEntry] } })
        break
      }
      case 'agents.log':
        set({ agentLogs: { ...s.agentLogs, [e.agent_id as string]: e.entries as AgentLogEntry[] }, agentMemory: { ...s.agentMemory, [e.agent_id as string]: (e.memory as string) || '' } })
        break
      case 'agent.notify':
        s.toast(`${e.agent as string}: ${e.title as string}`, 'info')
        break
      case 'state':
        set({ agentState: e.state as AgentState, runningChatId: (e.chat_id as string | null) ?? null, runProvider: e.state === 'idle' ? null : (e.provider as Provider | null) ?? s.runProvider, ...(e.state === 'idle' ? { hud: { status: '', steps: 0 } } : {}) })
        break
      case 'item': {
        const item = e.item as Item
        if (item.role === 'action') set({ hud: { status: item.summary ?? '', steps: s.hud.steps + 1 } })
        else if (item.role === 'assistant' && item.text) set({ hud: { ...s.hud, status: item.text.slice(0, 140) } })
        if (e.chat_id === s.activeChatId) set({ items: [...s.items, item] })
        break
      }
      case 'item.update': {
        const patch = e.patch as Partial<Item>
        if (patch.text && s.agentState !== 'idle') set({ hud: { ...s.hud, status: patch.text.slice(0, 140) } }) // HUD has no active chat
        if (e.chat_id === s.activeChatId) set({ items: s.items.map((it) => (it.id === e.id ? { ...it, ...patch } : it)) })
        break
      }
      case 'approval.request': {
        const { type: _t, ...a } = e
        set({ approvals: [...s.approvals.filter((x) => x.id !== a.id), a as unknown as Approval] })
        break
      }
      case 'approval.resolved':
        set({ approvals: s.approvals.filter((a) => a.id !== e.id) })
        break
      case 'kill':
        s.toast(`Stopped — ${e.reason as string}`, 'warn')
        break
      case 'run.finished':
        if (e.status === 'error') s.toast('The run ended with an error — see the chat for details.', 'error')
        break
      case 'voice.error':
        set({ voice: { ...s.voice, heard: '' } })
        s.toast(e.message as string, 'error')
        break
      case 'voice.heard': // work while I speak: the sentence so far
        set({ voice: { ...s.voice, heard: (e.text as string) || '' } })
        break
      case 'voice.transcript':
        set({ voice: { ...s.voice, heard: '', lastTranscript: (e.text as string) || '' } })
        if (e.ignored && e.reason) s.toast(`Ignored: “${e.text as string}” (${e.reason as string})`, 'info')
        else if (e.ignored) s.toast('I didn’t catch that — try again a bit closer to the mic.', 'info')
        break
      case 'voice.model':
        set({ voice: { ...s.voice, modelState: e.state as 'idle' | 'loading' | 'ready' | 'error', modelMessage: (e.message as string) || '' } })
        if (e.state === 'error' && e.message) s.toast(e.message as string, 'error')
        break
      case 'voice.status':
        set({ voice: { ...s.voice, mode: e.state === 'transcribing' ? 'transcribing' : s.voice.mode === 'transcribing' ? 'idle' : s.voice.mode } })
        break
      case 'live.error':
        window.dispatchEvent(new CustomEvent('live-error', { detail: e.message as string }))
        break
      case 'error':
        s.toast(e.message as string, 'error')
        break
    }
  },
}))
