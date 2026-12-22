import { Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { client } from '../lib/backend'
import { applyTheme, setAppearance, setLook } from '../lib/appearance'
import { ACCENTS, PALETTES } from '../lib/theme'
import { agentName, useProvider } from '../lib/providers'
import { useStore } from '../store'
import type { Settings } from '../types'
import { openChat, useVector } from '../lib/vector'
import { createNew, sectionName } from './Sidebar'
import { cx } from './ui'

interface Cmd {
  id: string
  label: string
  group: string
  hint?: string
  disabled?: boolean
  run: () => void
}

/** Ctrl+Shift+P: every action in the app, searchable from the keyboard. */
export function CommandPalette() {
  const setUi = useStore((s) => s.setUi)
  const settings = useStore((s) => s.settings)
  const chats = useStore((s) => s.chats)
  const vectorChats = useVector((s) => s.chats)
  const workflows = useStore((s) => s.workflows)
  const agentState = useStore((s) => s.agentState)
  const provider = useProvider()
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const close = () => setUi({ palette: false })

  const cmds = useMemo<Cmd[]>(() => {
    const set = (patch: Partial<Settings>) => client.send({ type: 'settings.set', patch })
    const busy = agentState !== 'idle'
    const busyNow = busy
    const tab = (id: string, label: string): Cmd => ({ id: `tab-${id}`, group: 'Go to', label: `Settings: ${label}`, run: () => setUi({ settingsOpen: true, settingsTab: id }) })
    const out: Cmd[] = [
      { id: 'use-claude', group: 'AI', label: 'Use Claude for the next message', disabled: busyNow, run: () => { useStore.getState().setUi({ composeProvider: 'claude' }); set({ provider: 'claude' }) } },
      { id: 'use-other', group: 'AI', label: 'Use another model for the next message', disabled: busyNow, run: () => { useStore.getState().setUi({ composeProvider: 'other', view: 'chats' }); set({ provider: 'other' }) } },
      { id: 'use-chatgpt', group: 'AI', label: 'Use ChatGPT for the next message', disabled: busyNow, run: () => { useStore.getState().setUi({ composeProvider: 'chatgpt' }); set({ provider: 'chatgpt' }) } },
      ...(['chat', 'agents', 'chats', 'local', 'api'] as const).map((v): Cmd => ({ id: `go-${v}`, group: 'Go to', label: sectionName(v), run: () => setUi({ view: v }) })),
      { id: 'add-provider', group: 'Models', label: 'Add an API provider', run: () => { setUi({ view: 'api' }); createNew('api') } },
      { id: 'find-model', group: 'Models', label: 'Find a model to run on this computer', run: () => { setUi({ view: 'local' }); createNew('local') } },
      { id: 'go-chats', group: 'Go to', label: 'Chats', run: () => setUi({ view: 'chats' }) },
      { id: 'new-agent', group: 'Agents', label: 'New agent', run: () => setUi({ view: 'agents', agentDraft: {} }) },
      { id: 'account', group: 'Go to', label: 'DZA account & linked computers', run: () => setUi({ accountOpen: true }) },
      { id: 'computers', group: 'Agents', label: 'Computers', run: () => setUi({ view: 'agents', computersOpen: true }) },
      { id: 'stop-agents', group: 'Agents', label: 'Stop all agents', run: () => client.send({ type: 'agents.stop_all' }) },
      { id: 'new', group: 'Chat', label: 'New chat in AI Chat', run: () => { setUi({ view: 'chat' }); createNew('chat') } },
      { id: 'new-os', group: 'Chat', label: 'New chat in OS Agent', run: () => { setUi({ view: 'chats' }); createNew('chats') } },
      { id: 'stop', group: 'AI', label: `Stop ${agentName(provider)}`, hint: 'Esc Esc', disabled: !busy, run: () => client.send({ type: 'agent.stop' }) },
      { id: 'sidebar', group: 'View', label: 'Toggle sidebar', hint: 'Ctrl+B', run: () => setUi({ sidebarOpen: !useStore.getState().ui.sidebarOpen }) },
      { id: 'search', group: 'Chat', label: 'Search chats', hint: 'Ctrl+K', run: () => { setUi({ sidebarOpen: true, view: useStore.getState().ui.view === 'chats' ? 'chats' : 'chat' }); setTimeout(() => document.getElementById('chat-search')?.focus(), 80) } },
      { id: 'new-workflow', group: 'Workflows', label: 'New workflow', run: () => setUi({ workflowDraft: { name: '', prompt: '' } }) },
      tab('general', 'General'), tab('appearance', 'Appearance'), tab('account', 'Accounts'), tab('safety', 'Safety & control'), tab('voice', 'Voice'), tab('about', 'About'),
      { id: 'privacy', group: 'Go to', label: 'Privacy Policy', run: () => setUi({ legal: 'privacy' }) },
      { id: 'terms', group: 'Go to', label: 'Terms & Conditions', run: () => setUi({ legal: 'terms' }) },
      { id: 'whatsnew', group: 'Go to', label: 'What’s new in this version', run: () => setUi({ whatsNew: true }) },
      { id: 'update', group: 'App', label: 'Check for updates', run: () => { useStore.getState().setUpdate({ state: 'checking' }); void window.api?.checkForUpdates() } },
      { id: 'theme-light', group: 'Appearance', label: 'Theme: Light', run: () => set({ theme: 'light' }) },
      { id: 'theme-dark', group: 'Appearance', label: 'Theme: Dark', run: () => set({ theme: 'dark' }) },
      { id: 'theme-system', group: 'Appearance', label: 'Theme: Match system', run: () => set({ theme: 'system' }) },
      { id: 'customize', group: 'Appearance', label: 'Customize the look of the app', run: () => setUi({ customize: true }) },
      ...PALETTES.map((p): Cmd => ({ id: `palette-${p.id}`, group: 'Appearance', label: `Theme colours: ${p.name}`, hint: p.hint, run: () => setAppearance({ accent: '', look: { ...settings.look, palette: p.id, light: {}, dark: {} } }) })),
      ...settings.themes.map((t): Cmd => ({ id: `theme-${t.id}`, group: 'Appearance', label: `Your theme: ${t.name}`, run: () => applyTheme(t) })),
      ...ACCENTS.map((a): Cmd => ({ id: `accent-${a.name}`, group: 'Appearance', label: `Accent colour: ${a.name}`, run: () => setAppearance({ accent: a.hex }) })),
      ...[80, 90, 100, 110, 125, 150].map((z): Cmd => ({ id: `zoom-${z}`, group: 'Appearance', label: `Text size: ${z}%`, run: () => setLook({ zoom: z }) })),
      { id: 'density', group: 'Appearance', label: settings.density === 'compact' ? 'Density: Comfortable' : 'Density: Compact', run: () => set({ density: settings.density === 'compact' ? 'comfortable' : 'compact' }) },
      { id: 'appr-smart', group: 'Safety', label: 'Approvals: Smart (recommended)', run: () => set({ approval_mode: 'smart' }) },
      { id: 'appr-all', group: 'Safety', label: 'Approvals: Ask for everything', run: () => set({ approval_mode: 'all' }) },
      { id: 'glow', group: 'AI', label: `${settings.screen_glow ? 'Turn off' : 'Turn on'} screen glow`, run: () => set({ screen_glow: !settings.screen_glow }) },
      { id: 'notif', group: 'AI', label: `${settings.notifications ? 'Turn off' : 'Turn on'} desktop notifications`, run: () => set({ notifications: !settings.notifications }) },
      { id: 'speak', group: 'Voice', label: `${settings.speak_responses ? 'Stop' : 'Start'} speaking replies`, run: () => set({ speak_responses: !settings.speak_responses }) },
      ...workflows.map((w): Cmd => ({ id: `wf-${w.id}`, group: 'Workflows', label: `Run workflow: ${w.name}`, disabled: busy, run: () => { setUi({ view: 'chats' }); client.send({ type: 'workflows.run', id: w.id }) } })),
      ...workflows.map((w): Cmd => ({ id: `wfs-${w.id}`, group: 'Workflows', label: `Schedule workflow: ${w.name}`, run: () => setUi({ scheduleFor: w.id }) })),
      ...chats.slice(0, 30).map((c): Cmd => ({ id: `chat-${c.id}`, group: 'OS Agent', label: `Open chat: ${c.title}`, run: () => { setUi({ view: 'chats' }); client.send({ type: 'chat.load', id: c.id }) } })),
      ...vectorChats.slice(0, 30).map((c): Cmd => ({ id: `vchat-${c.id}`, group: 'AI Chat', label: `Open chat: ${c.title}`, run: () => { setUi({ view: 'chat' }); void openChat(c.id) } })),
    ]
    return out
  }, [settings, chats, vectorChats, workflows, agentState, setUi])

  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    return cmds.filter((c) => { const hay = `${c.label} ${c.group} ${c.hint ?? ''}`.toLowerCase(); return words.every((w) => hay.includes(w)) })
  }, [cmds, q])

  useEffect(() => setSel(0), [q])
  useEffect(() => { listRef.current?.querySelector('[data-sel="true"]')?.scrollIntoView({ block: 'nearest' }) }, [sel])

  const run = (c: Cmd | undefined) => {
    if (!c || c.disabled) return
    close()
    c.run()
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(shown.length - 1, s + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)) }
    else if (e.key === 'Enter') { e.preventDefault(); run(shown[sel]) }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() } // must not also close Settings behind it
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/40 p-6 pt-[14vh] backdrop-blur-[2px]" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div role="dialog" aria-label="Command palette" className="rise flex max-h-[60vh] w-full max-w-[560px] flex-col overflow-hidden rounded-2xl border border-line bg-bg shadow-2xl">
        <label className="flex items-center gap-2.5 border-b border-line px-4 py-3">
          <Search size={16} className="text-muted" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} placeholder="Type a command…" aria-label="Command" style={{ outline: 'none' }} className="selectable min-w-0 flex-1 bg-transparent text-[14.5px] outline-none placeholder:text-muted" />
          <kbd className="rounded border border-line px-1.5 font-mono text-[11px] text-muted">Esc</kbd>
        </label>
        <div ref={listRef} role="listbox" className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {shown.length === 0 && <div className="px-3 py-6 text-center text-[13px] text-muted">No matching command.</div>}
          {shown.map((c, i) => (
            <button key={c.id} role="option" aria-selected={i === sel} data-sel={i === sel} disabled={c.disabled} onMouseMove={() => setSel(i)} onClick={() => run(c)} className={cx('no-drag flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] disabled:opacity-40', i === sel && 'bg-hover')}>
              <span className="min-w-0 flex-1 truncate">{c.label}</span>
              {c.hint && <span className="shrink-0 text-[11.5px] text-muted">{c.hint}</span>}
              <span className="shrink-0 rounded-full bg-soft px-2 py-0.5 text-[10.5px] text-muted">{c.group}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
