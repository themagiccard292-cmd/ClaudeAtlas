/** 'other' = a model from API Providers or Local Models; which one is in `other_model` / `model_ref`. */
export type Provider = 'claude' | 'chatgpt' | 'other'
/** The two that work through their own app and a subscription. */
export type Subscription = Exclude<Provider, 'other'>
/** Also carries the name, so it can be shown on computers that don't have the model. */
export interface OtherModel { providerId: string; modelId: string; name: string }
export type Role = 'user' | 'assistant' | 'action' | 'system'
export type ActionKind = 'mouse' | 'keyboard' | 'terminal' | 'screen' | 'uia' | 'web' | 'approval' | 'other'

export interface Item {
  id: string
  role: Role
  ts: number
  text?: string
  streaming?: boolean
  level?: 'info' | 'error'
  provider?: Provider
  model?: string // the model's name, when provider is 'other'
  // action items
  tool?: string
  summary?: string
  kind?: ActionKind
  status?: 'running' | 'done' | 'error'
  input?: Record<string, unknown>
  output?: string
  detail?: string
  shot?: string
  shot_size?: [number, number]
  coord?: [number, number]
}

export interface ChatMeta {
  id: string
  title: string
  updated: number
  created: number
  provider?: Provider
  model?: string // the model's name, when provider is 'other'
}
export interface ContextInfo {
  used: number
  window: number
  approx: boolean // ChatGPT: estimated from per-turn totals
}

export interface Chat {
  id: string
  title: string
  items: Item[]
  session_id?: string | null
  provider?: Provider
  context?: Partial<Record<Provider, ContextInfo>>
}
export interface Workflow {
  id: string
  name: string
  prompt: string
  created: number
  last_run: number | null
}

export interface Schedule {
  id: string
  workflow_id: string
  time: string // HH:MM, 24-hour
  days: number[] // 0 = Monday … 6 = Sunday
  enabled: boolean
  last_run: string | null
  created?: string
  missed?: string | null // 'YYYY-MM-DD HH:MM' of an occurrence that never ran
}

export interface AuthStatus {
  cli_found: boolean
  path: string
  version: string
  logged_in: boolean
  method: string
  provider: string
  email: string
  plan: string
  subscription_ok: boolean
  message: string
  install_command: string
  install_guide_url: string
}

/** Everything the Customize menu adds (mirrors backend/app/config.py Look). */
export interface Look {
  palette: 'graphite' | 'warm' | 'plum' | 'tide' | 'cool' | 'neutral' | 'contrast'
  light: Partial<Record<string, string>>
  dark: Partial<Record<string, string>>
  tint: 'chatgpt' | 'both' | 'off'
  zoom: number
  ui_font: string
  head_font: string
  chat_font: string
  code_font: string
  chat_size: number
  chat_leading: number
  roundness: number
  shadows: boolean
  sidebar_width: number
  chat_width: number
  motion: 'full' | 'calm' | 'off'
  bubbles: boolean
  marks: boolean
  voice_controls: boolean
  glow_width: number
  glow_strength: number
  cursor_size: number
  cursor_color: string
  hud_scale: number
}

export interface SavedTheme extends Pick<Settings, 'theme' | 'accent' | 'density' | 'glow_color' | 'hud_position' | 'screen_glow' | 'agent_cursor' | 'hud_enabled' | 'look'> {
  id: string
  name: string
}

export interface Settings {
  theme: 'light' | 'dark' | 'system'
  provider: Provider
  other_model: OtherModel | null
  codex_path: string
  chatgpt_model: string
  chatgpt_effort: '' | 'low' | 'medium' | 'high'
  claude_path: string
  model: string
  effort: '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  approval_mode: 'smart' | 'all' | 'never'
  screenshot_max_edge: number
  jpeg_quality: number
  auto_screenshot: boolean
  settle_ms: number
  max_actions: number
  human_mouse: boolean
  privacy_guard: boolean
  blocked_keywords: string
  draw_cursor: boolean
  hud_enabled: boolean
  minimize_mode: 'auto' | 'always' | 'never'
  accent: string
  look: Look
  themes: SavedTheme[]
  density: 'comfortable' | 'compact'
  glow_color: string
  hud_position: 'bottom' | 'top'
  notifications: boolean
  live_view: 'panel' | 'off'
  live_fps: number
  live_width: number
  live_quality: number
  screen_glow: boolean
  agent_cursor: boolean
  speak_responses: boolean
  stt_model: string
  stt_language: string
  tts_voice: string
  tts_rate: string
  hands_free: boolean
  live_voice: boolean
  wake_word_enabled: boolean
  wake_word: string
}

export type AgentState = 'idle' | 'running' | 'paused' | 'stopping'

export interface Approval {
  id: string
  kind: string
  summary: string
  details: string
  risk: 'none' | 'medium' | 'high'
  ts: number
}

export interface ReadyInfo {
  version: string
  platform: string
  screen: { width?: number; height?: number; scale?: number; shot_width?: number; shot_height?: number; error?: string }
  uia: boolean
  stt: boolean
  hotkeys: boolean
  os_errors: string[]
}

export interface BackendInfo {
  port: number
  token: string
  status: 'starting' | 'ready' | 'restarting' | 'failed' | 'stopped'
  error?: string
}

export type VoiceMode = 'idle' | 'listening' | 'transcribing' | 'speaking'

export interface Toast {
  id: number
  text: string
  kind: 'info' | 'error' | 'warn'
}

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'none' | 'downloading' | 'ready' | 'error' | 'unsupported'
  version?: string
  percent?: number
  message?: string
}

export interface AgentInfo {
  id: string
  name: string
  role: string
  provider: Provider
  model_ref?: OtherModel | null
  /** Claude / ChatGPT model of this agent; empty = the one chosen for OS Agent. */
  cli_model?: string
  mode: 'schedule' | 'standby' | 'once'
  interval_min: number
  enabled: boolean
  browser: boolean
  computers: string[]
  autonomy: 'ask_risky' | 'ask_all'
  next_run: number | null
  last_run: number | null
  last_status: string
  fails: number
  runs: number
  pending: number
  running: boolean
  phase: string
  since: number | null
  has_memory: boolean
  cloud_id?: string // a local copy of an account agent that this computer hosts
  /** set for agents that belong to the DZA account (they may run on another computer) */
  account?: { row: string; host: string | null; host_name: string; host_online: boolean; mine: boolean; warning?: string }
}

export interface AccountDevice {
  id: string
  name: string
  os: string
  runs_agents: boolean
  online: boolean
  last_seen: string | null
  trust: 'self' | 'trusted' | 'pending' | 'changed'
  fingerprint: string
  is_self: boolean
}

export interface AccountState {
  configured: boolean
  signed_in: boolean
  user: { email: string; name: string; avatar: string } | null
  device_id: string
  device_name: string
  fingerprint: string
  devices: AccountDevice[]
  allow_commands: boolean
  allow_screen: boolean
  runs_agents: boolean
  error: string
  notice: string
  busy: boolean
  login_pending: boolean
}

export interface Computer {
  id: string
  name: string
  kind: 'local' | 'ssh'
  host: string
  user: string
  port: number
  key_path: string
  os: 'windows' | 'linux' | 'mac'
}

export interface AgentLogEntry {
  ts: number
  kind: 'start' | 'say' | 'tool' | 'notify' | 'user' | 'end' | 'error'
  text: string
  detail?: string
}
