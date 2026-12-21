import { ExternalLink, Mic, Paintbrush, ShieldCheck, SlidersHorizontal, Sparkles, UserRound } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { client } from '../lib/backend'
import { ACCENTS, APPEARANCE_DEFAULTS, GLOWS, SURFACES, isHex } from '../lib/theme'
import { CHATGPT_MODELS } from '../lib/providers'
import { voice } from '../lib/voice'
import { useStore } from '../store'
import type { Settings } from '../types'
import { DiagnosticsPanel } from './Diagnostics'
import { ProviderCard } from './ProviderCard'
import { Badge, Button, Modal, Toggle, cx } from './ui'
import { LOGIN_LABEL, OS_NAME } from '../lib/platform'

const TABS = [
  { id: 'general', label: 'General', icon: SlidersHorizontal },
  { id: 'appearance', label: 'Appearance', icon: Paintbrush },
  { id: 'account', label: 'Accounts', icon: UserRound },
  { id: 'safety', label: 'Safety & control', icon: ShieldCheck },
  { id: 'voice', label: 'Voice', icon: Mic },
  { id: 'about', label: 'About', icon: Sparkles },
] as const

const TEST_PROMPT = 'Connection test: take a screenshot, then tell me in one short sentence which app is in the foreground.'
const VOICES = ['en-US-AriaNeural', 'en-US-JennyNeural', 'en-US-GuyNeural', 'en-GB-SoniaNeural', 'en-GB-RyanNeural', 'en-AU-NatashaNeural', 'de-DE-KatjaNeural', 'fr-FR-DeniseNeural', 'es-ES-ElviraNeural']

function Row({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 border-b border-line/70 py-3.5 last:border-0">
      <div className="min-w-0">
        <div className="text-[14px] font-medium">{title}</div>
        {hint && <div className="mt-0.5 text-[12.5px] leading-snug text-muted">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

function Select<T extends string | number>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: Array<[T, string]>; label: string }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange((typeof value === 'number' ? Number(e.target.value) : e.target.value) as T)} className="no-drag h-9 min-w-[170px] rounded-xl border border-line bg-card px-3 text-[13.5px] outline-none focus:border-accent">
      {options.map(([v, l]) => (
        <option key={String(v)} value={v}>
          {l}
        </option>
      ))}
    </select>
  )
}

function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: Array<[T, string]>; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="no-drag flex rounded-xl border border-line bg-card p-0.5">
      {options.map(([v, l]) => (
        <button key={v} role="radio" aria-checked={value === v} onClick={() => onChange(v)} className={cx('h-8 rounded-[10px] px-3 text-[13px] transition-colors', value === v ? 'bg-accent text-accent-fg' : 'hover:bg-hover')}>
          {l}
        </button>
      ))}
    </div>
  )
}

/** Colour swatches + a custom colour picker. "" (the first swatch) = the built-in default. */
function ColorChoice({ value, onChange, presets, label }: { value: string; onChange: (hex: string) => void; presets: Array<{ name: string; hex: string }>; label: string }) {
  const [custom, setCustom] = useState(isHex(value) ? value : '#3B82C4')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => { if (isHex(value)) setCustom(value) }, [value])
  useEffect(() => () => clearTimeout(timer.current), [])
  const isPreset = presets.some((p) => p.hex.toLowerCase() === value.toLowerCase())
  const preview = (hex: string) => hex || (label === 'Accent colour' ? '#C96442' : '#FF8A4C')
  return (
    <div role="radiogroup" aria-label={label} className="no-drag flex max-w-[330px] flex-wrap items-center justify-end gap-2">
      {presets.map((p) => {
        const on = p.hex.toLowerCase() === value.toLowerCase()
        return (
          <button key={p.name} role="radio" aria-checked={on} aria-label={`${label}: ${p.name}`} title={p.name} onClick={() => onChange(p.hex)} className={cx('h-7 w-7 rounded-full border-2 transition-transform hover:scale-110', on ? 'border-ink' : 'border-line')} style={{ background: preview(p.hex) }} />
        )
      })}
      <label title="Pick any colour" className={cx('relative h-7 w-7 cursor-pointer overflow-hidden rounded-full border-2', value && !isPreset ? 'border-ink' : 'border-line')} style={{ background: 'conic-gradient(#f43f5e,#f59e0b,#22c55e,#06b6d4,#6366f1,#d946ef,#f43f5e)' }}>
        <input type="color" aria-label={`${label}: custom`} value={custom} onChange={(e) => { const v = e.target.value.toUpperCase(); setCustom(v); clearTimeout(timer.current); timer.current = setTimeout(() => onChange(v), 250) }} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
      </label>
    </div>
  )
}

function AutoLaunch() {
  const [on, setOn] = useState(false)
  useEffect(() => { void window.api?.getAutoLaunch().then(setOn) }, [])
  return <Toggle label={LOGIN_LABEL} checked={on} onChange={(v) => void window.api?.setAutoLaunch(v).then(setOn)} />
}

function UpdateControl() {
  const u = useStore((s) => s.update)
  const setUpdate = useStore((s) => s.setUpdate)
  const check = () => {
    setUpdate({ state: 'checking' })
    // if the main process never answers (e.g. a stale build without the handler) don't spin forever
    const t = setTimeout(() => useStore.getState().update.state === 'checking' && setUpdate({ state: 'error', message: 'No answer from the updater.' }), 40_000)
    void Promise.resolve(window.api?.checkForUpdates()).catch((e: unknown) => setUpdate({ state: 'error', message: e instanceof Error ? e.message : 'Update check failed.' })).finally(() => clearTimeout(t))
  }
  const msg =
    u.state === 'checking' ? 'Checking for updates…'
    : u.state === 'none' ? `You’re up to date${u.version ? ` (v${u.version})` : ''}.`
    : u.state === 'available' ? `Update ${u.version ?? ''} is available.`
    : u.state === 'downloading' ? `Downloading update${u.version ? ` ${u.version}` : ''}… ${u.percent ?? 0}%`
    : u.state === 'ready' ? (u.message ?? `Update ${u.version ?? ''} is ready to install.`)
    : u.state === 'unsupported' ? (u.message ?? 'Updates are not available in this build.')
    : u.state === 'error' ? `Couldn’t check for updates: ${u.message ?? 'unknown error'}`
    : 'Choose when to download and install an available update.'
  return (
    <div className="flex flex-wrap items-center gap-3">
      {u.state === 'ready' || u.state === 'available' ? (
        <Button size="lg" variant="primary" className="h-12 px-8 text-base" onClick={() => void (u.state === 'ready' ? window.api?.installUpdate() : window.api?.downloadUpdate())}>
          {u.state === 'ready' ? 'Install and restart' : 'Download update'}
        </Button>
      ) : (
        <Button size="lg" onClick={check} disabled={u.state === 'checking' || u.state === 'downloading'}>
          {u.state === 'checking' ? 'Checking…' : 'Check for updates'}
        </Button>
      )}
      <span className={cx('text-[12.5px]', u.state === 'error' ? 'text-danger' : u.state === 'none' ? 'text-ok' : 'text-muted')} role="status">{msg}</span>
    </div>
  )
}

export function SettingsModal() {
  const vectorPalette = useStore((s) => s.ui.vectorPalette)
  const { ui, settings, auth, codex, ready, setUi } = useStore(useShallow((s) => ({ ui: s.ui, settings: s.settings, auth: s.auth, codex: s.codex, ready: s.ready, setUi: s.setUi })))
  const set = (patch: Partial<Settings>) => client.send({ type: 'settings.set', patch })
  const open = (url: string) => void window.api?.openExternal(url)
  const tab = ui.settingsTab
  const close = () => setUi({ settingsOpen: false })

  return (
    <Modal title="Settings" onClose={close}>
      <div className="flex min-h-0 flex-1" style={{ height: 540 }}>
        <nav className="w-[200px] shrink-0 space-y-0.5 border-r border-line bg-soft p-3">
          {TABS.map((t) => (
            <button key={t.id} onClick={() => setUi({ settingsTab: t.id })} className={cx('no-drag flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] transition-colors hover:bg-hover', tab === t.id && 'bg-hover font-medium')}>
              <t.icon size={16} className="text-muted" /> {t.label}
            </button>
          ))}
        </nav>
        <div className="selectable min-w-0 flex-1 overflow-y-auto px-6 py-2">
          {tab === 'general' && (
            <>
              <Row title="Claude model" hint="Passed to Claude Code (--model). Which models you can use depends on your Claude plan. (For ChatGPT, see Accounts.)">
                <Select label="Model" value={settings.model} onChange={(v) => set({ model: v })} options={[['', 'Claude Code default'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']]} />
              </Row>
              <Row title="Thinking effort" hint="Higher = more careful but slower and uses more of your plan’s limit.">
                <Select label="Effort" value={settings.effort} onChange={(v) => set({ effort: v })} options={[['', 'Default'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high'], ['max', 'Max']]} />
              </Row>
              <Row title="Live view" hint="Watch the AI control your screen in real time: a panel inside this app (great with two monitors), or off.">
                <Select label="Live view" value={settings.live_view} onChange={(v) => set({ live_view: v })} options={[['panel', 'Panel in this window'], ['off', 'Off']]} />
              </Row>
              <Row title="Glow around the screen" hint="A glowing edge shows whenever the AI is controlling your PC — orange for Claude, blue for ChatGPT. Not visible to the AI.">
                <Toggle label="Screen glow" checked={settings.screen_glow} onChange={(v) => set({ screen_glow: v })} />
              </Row>
              <Row title="Show the AI’s cursor on my screen" hint="A labelled cursor and click ripples drawn over your real desktop so you can follow what it does.">
                <Toggle label="AI cursor overlay" checked={settings.agent_cursor} onChange={(v) => set({ agent_cursor: v })} />
              </Row>
              <Row title="Live view smoothness" hint="Higher = smoother video, more CPU.">
                <Select label="Live fps" value={settings.live_fps} onChange={(v) => set({ live_fps: v })} options={[[5, '5 fps'], [10, '10 fps (default)'], [15, '15 fps'], [20, '20 fps']]} />
              </Row>
              <Row title="Live view quality">
                <Select label="Live width" value={settings.live_width} onChange={(v) => set({ live_width: v })} options={[[640, 'Low (640 px)'], [960, 'Medium (960 px)'], [1280, 'High (1280 px)'], [1920, 'Full (1920 px)']]} />
              </Row>
              <Row title="Desktop notifications" hint={`A ${OS_NAME} notification when the AI finishes, needs your approval or a scheduled task starts — shown only while this window is in the background.`}>
                <Toggle label="Desktop notifications" checked={settings.notifications} onChange={(v) => set({ notifications: v })} />
              </Row>
              <Row title={LOGIN_LABEL} hint={`Open DZA Vector automatically when you sign in to ${OS_NAME} (installed version).`}>
                <AutoLaunch />
              </Row>
              <Row title="Minimize this window while the AI works" hint="Smart: it only steps aside when it is covering most of your screen. The Mini-HUD stays available either way.">
                <Select label="Minimize while the AI works" value={settings.minimize_mode} onChange={(v) => set({ minimize_mode: v })} options={[['auto', 'Only if it’s in the way'], ['always', 'Always'], ['never', 'Never']]} />
              </Row>
              <Row title="Floating Mini-HUD while the AI works" hint="Shrinks this window into an always-on-top pill with a STOP / TAKE OVER button.">
                <Toggle label="Mini-HUD" checked={settings.hud_enabled} onChange={(v) => set({ hud_enabled: v })} />
              </Row>
            </>
          )}

          {tab === 'appearance' && (
            <>
              <Row title="Theme" hint={`Light, dark, or follow ${OS_NAME}.`}>
                <Segmented label="Theme" value={settings.theme} onChange={(v) => set({ theme: v })} options={[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]} />
              </Row>
              <Row title="Converge palette" hint="Use DZA Vector's navy, teal, and mint colours.">
                <Toggle label="Converge palette" checked={vectorPalette} onChange={(value) => {
                  try { localStorage.setItem('vectorPalette', String(value)) } catch { /* Appearance still applies for this session. */ }
                  useStore.getState().setUi({ vectorPalette: value })
                }} />
              </Row>
              <Row title="Accent colour" hint="Buttons, highlights and the mini-HUD.">
                <ColorChoice label="Accent colour" value={settings.accent} onChange={(hex) => set({ accent: hex })} presets={ACCENTS} />
              </Row>
              <div className="border-b border-line/70 py-3.5">
                <div className="text-[14px] font-medium">Style</div>
                <div className="mt-0.5 text-[12.5px] text-muted">The overall colour feel of the app.</div>
                <div role="radiogroup" aria-label="Style" className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {SURFACES.map((s) => {
                    const dark = settings.theme === 'dark' || (settings.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
                    const [bg, card, line] = dark ? s.dark : s.light
                    const on = settings.surface === s.id
                    return (
                      <button key={s.id} role="radio" aria-checked={on} aria-label={`Style: ${s.name}`} title={s.hint} onClick={() => set({ surface: s.id })} className={cx('no-drag rounded-xl border-2 p-1.5 text-left transition-colors', on ? 'border-accent' : 'border-line hover:border-muted')}>
                        <div className="flex h-12 items-end gap-1 rounded-lg p-1.5" style={{ background: bg, border: `1px solid ${line}` }}>
                          <span className="h-6 w-1/2 rounded" style={{ background: card, border: `1px solid ${line}` }} />
                          <span className="h-3 w-1/3 rounded bg-accent" />
                        </div>
                        <div className="mt-1.5 px-0.5 text-[12.5px] font-medium">{s.name}</div>
                      </button>
                    )
                  })}
                </div>
              </div>
              <Row title="Text size" hint="Scales the whole app window.">
                <Segmented label="Text size" value={settings.font_scale} onChange={(v) => set({ font_scale: v })} options={[['small', 'S'], ['medium', 'M'], ['large', 'L'], ['xlarge', 'XL']]} />
              </Row>
              <Row title="Chat font" hint="Sans-serif, or a serif for a more book-like feel.">
                <Segmented label="Chat font" value={settings.chat_font} onChange={(v) => set({ chat_font: v })} options={[['sans', 'Sans'], ['serif', 'Serif']]} />
              </Row>
              <Row title="Density" hint="Compact fits more of the conversation on screen.">
                <Segmented label="Density" value={settings.density} onChange={(v) => set({ density: v })} options={[['comfortable', 'Comfortable'], ['compact', 'Compact']]} />
              </Row>
              <Row title="Screen glow colour" hint="The edge glow shown while the AI controls your PC (empty = orange for Claude, blue for ChatGPT).">
                <ColorChoice label="Glow colour" value={settings.glow_color} onChange={(hex) => set({ glow_color: hex })} presets={GLOWS} />
              </Row>
              <Row title="Mini-HUD position" hint="Where the floating pill sits while the AI works.">
                <Segmented label="Mini-HUD position" value={settings.hud_position} onChange={(v) => set({ hud_position: v })} options={[['bottom', 'Bottom'], ['top', 'Top']]} />
              </Row>
              <div className="my-4 rounded-2xl border border-line bg-card p-4">
                <div className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-muted">Preview</div>
                <div className="chat-text text-[14.5px] leading-[1.65]">I opened Notepad and typed your note. Anything else?</div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button variant="primary" size="sm">Approve</Button>
                  <Button size="sm">Deny</Button>
                  <Badge tone="accent">Claude Pro</Badge>
                </div>
              </div>
              <div className="pb-4">
                <Button onClick={() => set({ ...APPEARANCE_DEFAULTS })}>Reset appearance to defaults</Button>
              </div>
            </>
          )}

          {tab === 'account' && (
            <>
              <div className="my-4 grid gap-3">
                <ProviderCard which="claude" settings />
                <ProviderCard which="chatgpt" settings />
                <p className="text-[12.5px] leading-relaxed text-muted">Everything runs on your own subscriptions through the official Claude Code and OpenAI Codex apps on this PC. No API key is used or stored, and this app never sees your passwords, cookies or tokens.</p>
              </div>
              <Row title="Default AI for new chats" hint="Each chat remembers its AI. You can switch AI inside a chat from the prompt bar.">
                <Segmented label="Default AI" value={settings.provider} onChange={(v) => set({ provider: v })} options={[['claude', 'Claude'], ['chatgpt', 'ChatGPT']]} />
              </Row>
              <Row title="Claude Code location" hint={auth?.path ? <span className="break-all font-mono text-[11.5px]">{auth.path}</span> : 'Not found'}>
                <input aria-label="Claude Code path" defaultValue={settings.claude_path} placeholder="Auto-detect" onBlur={(e) => e.target.value !== settings.claude_path && set({ claude_path: e.target.value.trim() })} className="selectable no-drag h-9 w-[220px] rounded-xl border border-line bg-card px-3 text-[13px] outline-none focus:border-accent" />
              </Row>
              <Row title="Codex (ChatGPT) location" hint={codex?.path ? <span className="break-all font-mono text-[11.5px]">{codex.path}</span> : 'Not found'}>
                <input aria-label="Codex path" defaultValue={settings.codex_path} placeholder="Auto-detect" onBlur={(e) => e.target.value !== settings.codex_path && set({ codex_path: e.target.value.trim() })} className="selectable no-drag h-9 w-[220px] rounded-xl border border-line bg-card px-3 text-[13px] outline-none focus:border-gpt" />
              </Row>
              <Row title="ChatGPT model" hint="Pick from the prompt bar menu, or type any model name here. Leave empty for Codex’s default for your plan.">
                <input aria-label="ChatGPT model" list="chatgpt-models" defaultValue={settings.chatgpt_model} placeholder="Default" onBlur={(e) => e.target.value.trim() !== settings.chatgpt_model && set({ chatgpt_model: e.target.value.trim() })} className="selectable no-drag h-9 w-[220px] rounded-xl border border-line bg-card px-3 text-[13px] outline-none focus:border-gpt" />
              </Row>
              <datalist id="chatgpt-models">{CHATGPT_MODELS.filter((m) => m.id).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</datalist>
              <Row title="Test the connection" hint="Runs a tiny task (takes a screenshot) to verify sign-in and the OS bridge end-to-end — and that the AI can really see the screen. Uses a little of your plan.">
                <div className="flex gap-2">
                  <Button disabled={!auth?.subscription_ok} onClick={() => { close(); client.send({ type: 'chat.send', chat_id: null, provider: 'claude', text: TEST_PROMPT }) }}>Test Claude</Button>
                  <Button disabled={!codex?.subscription_ok} className="!border-gpt/50 !text-gpt" onClick={() => { close(); client.send({ type: 'chat.send', chat_id: null, provider: 'chatgpt', text: TEST_PROMPT }) }}>Test ChatGPT</Button>
                </div>
              </Row>
              <Row title="Plan usage" hint="See how much of your Claude plan you have used.">
                <Button size="sm" onClick={() => open('https://claude.ai/settings/usage')}><ExternalLink size={14} /> Claude usage</Button>
              </Row>
            </>
          )}

          {tab === 'safety' && (
            <>
              <Row title="Approval prompts" hint="Smart: asks before deleting, sending, buying, admin or system changes. Ask for everything: asks before every click/keystroke/command. Never ask: fully autonomous (not recommended).">
                <Select label="Approval mode" value={settings.approval_mode} onChange={(v) => set({ approval_mode: v })} options={[['smart', 'Smart (recommended)'], ['all', 'Ask for everything'], ['never', 'Never ask (risky)']]} />
              </Row>
              <Row title="Privacy Guard" hint="Hides sensitive things from the AI: banking and payment pages, password managers, e-mail, password fields, e-mail addresses, card numbers, secrets and graphic/adult pages. Refuses commands that read saved passwords. Sign-ins ALWAYS ask you first, even with approvals off.">
                <Toggle label="Privacy Guard" checked={settings.privacy_guard} onChange={(v) => { if (v || window.confirm('Turn OFF the Privacy Guard?\n\nThe AI will be able to see banking pages, passwords on screen, e-mail and other sensitive content.')) set({ privacy_guard: v }) }} />
              </Row>
              <Row title="Extra words to hide" hint="Comma-separated words. Any window or web address containing one is hidden from the AI.">
                <input aria-label="Extra blocked words" defaultValue={settings.blocked_keywords} placeholder="e.g. payroll, medical" onBlur={(e) => e.target.value !== settings.blocked_keywords && set({ blocked_keywords: e.target.value })} className="selectable no-drag h-9 w-[220px] rounded-xl border border-line bg-card px-3 text-[13px] outline-none focus:border-accent" />
              </Row>
              <Row title="Max actions per run" hint="A runaway agent is stopped after this many OS actions.">
                <Select label="Max actions" value={settings.max_actions} onChange={(v) => set({ max_actions: v })} options={[[30, '30'], [75, '75'], [150, '150'], [300, '300'], [1000, '1000']]} />
              </Row>
              <Row title="Screenshot size" hint="Longest edge in pixels. Smaller is faster and uses less of your plan; larger reads tiny text better.">
                <Select label="Screenshot size" value={settings.screenshot_max_edge} onChange={(v) => set({ screenshot_max_edge: v })} options={[[1024, '1024 px'], [1280, '1280 px (default)'], [1568, '1568 px']]} />
              </Row>
              <Row title="Verify every action with a screenshot" hint="The AI sees the result of each click/keystroke immediately.">
                <Toggle label="Auto screenshot" checked={settings.auto_screenshot} onChange={(v) => set({ auto_screenshot: v })} />
              </Row>
              <Row title="Human-like mouse movement">
                <Toggle label="Human mouse" checked={settings.human_mouse} onChange={(v) => set({ human_mouse: v })} />
              </Row>
              <div className="my-4 rounded-2xl border border-line bg-card p-4 text-[13px] leading-relaxed">
                <div className="mb-1 font-medium">Kill switch</div>
                Press <kbd className="rounded border border-line px-1 font-mono text-[12px]">Esc</kbd> twice quickly, or <kbd className="rounded border border-line px-1 font-mono text-[12px]">Ctrl+Shift+Esc</kbd>, at any time to instantly halt all mouse/keyboard control and end the run.
                {ready && !ready.hotkeys && <div className="mt-2 text-warn">The global hotkey hook did not start on this PC, so use the STOP button.</div>}
              </div>
            </>
          )}

          {tab === 'voice' && (
            <>
              <Row title="Hands-free listening" hint="Always listening; speaking interrupts the AI immediately.">
                <Toggle label="Hands-free" checked={settings.hands_free} onChange={(v) => { set({ hands_free: v }); void voice.setHandsFree(v) }} />
              </Row>
              <Row title="Require wake word" hint={`In hands-free mode only act on speech starting with “${settings.wake_word}”.`}>
                <Toggle label="Wake word" checked={settings.wake_word_enabled} onChange={(v) => set({ wake_word_enabled: v })} />
              </Row>
              <Row title="Wake phrase">
                <input aria-label="Wake phrase" defaultValue={settings.wake_word} onBlur={(e) => e.target.value.trim() && e.target.value !== settings.wake_word && set({ wake_word: e.target.value.trim().toLowerCase() })} className="selectable no-drag h-9 w-[200px] rounded-xl border border-line bg-card px-3 text-[13.5px] outline-none focus:border-accent" />
              </Row>
              <Row title="Speak replies" hint="Text-to-speech with edge-tts — no key needed.">
                <Toggle label="Speak replies" checked={settings.speak_responses} onChange={(v) => set({ speak_responses: v })} />
              </Row>
              <Row title="Voice">
                <Select label="Voice" value={settings.tts_voice} onChange={(v) => set({ tts_voice: v })} options={VOICES.map((v) => [v, v.replace('Neural', '')] as [string, string])} />
              </Row>
              <Row title="Speech recognition model" hint={ready?.stt === false ? 'faster-whisper is not available in this build.' : 'Runs locally with faster-whisper. Downloaded once on first use (tiny ≈ 75 MB, base ≈ 140 MB, small ≈ 460 MB).'}>
                <Select label="STT model" value={settings.stt_model} onChange={(v) => set({ stt_model: v })} options={[['tiny.en', 'tiny (English, fastest)'], ['base.en', 'base (English)'], ['small.en', 'small (English, accurate)'], ['base', 'base (multilingual)'], ['small', 'small (multilingual)']]} />
              </Row>
              <Row title="Language" hint="ISO code like en, de, fr — or empty to auto-detect (multilingual models).">
                <input aria-label="Language" defaultValue={settings.stt_language} onBlur={(e) => e.target.value !== settings.stt_language && set({ stt_language: e.target.value.trim() })} className="selectable no-drag h-9 w-[100px] rounded-xl border border-line bg-card px-3 text-[13.5px] outline-none focus:border-accent" />
              </Row>
            </>
          )}

          {tab === 'about' && (
            <div className="space-y-3 py-4 text-[13.5px] leading-relaxed">
              <div className="font-serif text-xl font-semibold">DZA Vector {ready?.version}</div>
              <div className="-mt-2 text-[12px] font-medium uppercase tracking-[0.25em] text-muted">By DZA devs</div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => { setUi({ settingsOpen: false, whatsNew: true }) }}>What’s new in this version</Button>
                <Button size="sm" onClick={() => setUi({ legal: 'privacy' })}>Privacy Policy</Button>
                <Button size="sm" onClick={() => setUi({ legal: 'terms' })}>Terms &amp; Conditions</Button>
              </div>
              <div className="rounded-xl border border-line bg-card p-3 text-[12.5px] leading-relaxed text-muted">
                <b className="text-ink">Shortcuts</b> · Ctrl+Shift+P command palette · Ctrl+N new chat · Ctrl+K search chats · Ctrl+B sidebar · Ctrl+, settings · Alt+Space talk · Esc Esc stop · Ctrl+Alt+Y / N approve / deny
              </div>
              <div className="flex items-center gap-3">
                <UpdateControl />
              </div>
              <DiagnosticsPanel />
              <p className="text-muted">Operates {OS_NAME === 'Linux' ? 'your Linux desktop (X11)' : 'Windows'} through the official Claude Code and OpenAI Codex apps, signed in with your own Claude and/or ChatGPT subscription. OS control (mouse, keyboard, screen, UI Automation on Windows, PowerShell on Windows / bash on Linux) runs locally in a sidecar process and is exposed to Claude Code over a private, token-protected local MCP bridge.</p>
              <div className="rounded-xl border border-line bg-card p-3 font-mono text-[12px] text-muted">
                screen: {ready?.screen.width}×{ready?.screen.height} → screenshots {ready?.screen.shot_width}×{ready?.screen.shot_height}
                <br />UI Automation: {ready?.uia ? 'available' : 'unavailable'} · speech recognition: {ready?.stt ? 'available' : 'unavailable'}
                {ready?.os_errors?.map((e) => <div key={e} className="text-danger">{e}</div>)}
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}
