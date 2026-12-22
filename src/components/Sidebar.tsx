import { AudioLines, Bot, Cloud, Clock, Download, HardDrive, LoaderCircle, MessageSquarePlus, MessagesSquare, MonitorCog, Palette, Play, Plug, Plus, Search, Settings as Cog, Trash2, Volume2, Zap } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { client } from '../lib/backend'
import { voice } from '../lib/voice'
import { useStore, type View } from '../store'
import type { Subscription } from '../types'
import { BRAND } from '../lib/changelog'
import { attempt, bytes, call, openChat, refreshChats, useVector } from '../lib/vector'
import { confirmThen } from './Confirm'
import { describeSchedule, missedLabel } from './ScheduleDialog'
import { PROVIDERS, agentName, dotColor, useProvider } from '../lib/providers'
import { agentStatus } from './AgentsView'
import { useAllAgents } from '../lib/agentApi'
import { Badge, Button, IconButton, Modal, Toggle, VectorMark, cx } from './ui'

function group<T extends { updated: number }>(chats: T[]): Array<[string, T[]]> {
  const now = new Date()
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000
  const buckets: Record<string, T[]> = { Today: [], Yesterday: [], 'Previous 7 days': [], Older: [] }
  for (const c of chats) {
    const age = start - c.updated
    if (age < 0) buckets.Today.push(c)
    else if (age < 86400) buckets.Yesterday.push(c)
    else if (age < 7 * 86400) buckets['Previous 7 days'].push(c)
    else buckets.Older.push(c)
  }
  return Object.entries(buckets).filter(([, v]) => v.length)
}

export function WorkflowDialog() {
  const draft = useStore((s) => s.ui.workflowDraft)
  const setUi = useStore((s) => s.setUi)
  const [name, setName] = useState(draft?.name ?? '')
  const [prompt, setPrompt] = useState(draft?.prompt ?? '')
  if (!draft) return null
  const close = () => setUi({ workflowDraft: null })
  const save = () => {
    if (!prompt.trim()) return
    client.send({ type: 'workflows.save', id: draft.id, name: name.trim() || 'Untitled workflow', prompt: prompt.trim() })
    close()
  }
  return (
    <Modal title={draft.id ? 'Edit workflow' : 'Save automation workflow'} onClose={close} width="max-w-[520px]">
      <div className="space-y-3 p-5">
        <label className="block text-[13px] font-medium">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder="e.g. Morning routine" className="selectable mt-1 h-10 w-full rounded-xl border border-line bg-card px-3 text-[14px] outline-none focus:border-accent" />
        </label>
        <label className="block text-[13px] font-medium">
          What should the AI do?
          <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={5} className="selectable mt-1 w-full resize-none rounded-xl border border-line bg-card px-3 py-2 text-[14px] outline-none focus:border-accent" />
        </label>
        <div className="flex justify-end gap-2 pt-1">
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={!prompt.trim()}>
            Save workflow
          </Button>
        </div>
      </div>
    </Modal>
  )
}

export function Sidebar() {
  const { chats, workflows, schedules, activeChatId, auth, settings, conn, agentState } = useStore(useShallow((s) => ({ chats: s.chats, workflows: s.workflows, schedules: s.schedules, activeChatId: s.activeChatId, auth: s.auth, settings: s.settings, conn: s.conn, agentState: s.agentState })))
  const setUi = useStore((s) => s.setUi)
  const [query, setQuery] = useState('')
  const update = useStore((s) => s.update)
  const busy = agentState !== 'idle'
  const view = useStore((s) => s.ui.view)
  const current = useProvider()
  const codex = useStore((s) => s.codex)
  const provider: Subscription = current === 'chatgpt' || (current === 'other' && !auth?.subscription_ok && !!codex?.subscription_ok) ? 'chatgpt' : 'claude' // the account shown at the bottom
  const acct = provider === 'chatgpt' ? codex : auth
  const initial = (acct?.email || PROVIDERS[provider].name)[0].toUpperCase()
  const signedIn = useStore((s) => !!s.account?.signed_in)
  const patch = (p: Record<string, unknown>) => client.send({ type: 'settings.set', patch: p })

  return (
    <aside className="flex h-full w-(--sidebar-w) shrink-0 flex-col border-r border-line bg-soft">
      <div className="drag h-10 shrink-0" />
      <div className="drag flex items-center gap-2.5 px-5 pb-3"><VectorMark size={24} /><span className="truncate font-serif text-[18px] font-medium tracking-tight">{BRAND}</span></div>
      <Nav />
      <div className="mx-6 mb-2 border-t border-line" />
      <div className="px-3 pb-2">
        <button onClick={() => createNew()} className="no-drag flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-[14px] font-medium text-accent transition-colors hover:bg-hover">
          {view === 'chats' || view === 'chat' ? <MessageSquarePlus size={18} /> : <Plus size={18} />} {NEW[view]}
        </button>
      </div>

      {(update.state === 'ready' || update.state === 'downloading') && (
        <div className="px-3 pb-2">
          {update.state === 'ready' ? (
            <button onClick={() => void window.api?.installUpdate()} className="no-drag flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-accent text-[15px] font-semibold text-accent-fg shadow-md transition hover:bg-accent-hover active:scale-[.98]">
              <Download size={18} /> Update to v{update.version}
            </button>
          ) : (
            <div className="rounded-xl border border-line bg-card px-3 py-2 text-[12.5px]">Downloading update… {update.percent ?? 0}%<div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-hover"><div className="h-full bg-accent" style={{ width: `${update.percent ?? 0}%` }} /></div></div>
          )}
        </div>
      )}
      {view === 'agents' ? <AgentSideList /> : view === 'chat' ? <VectorHistory /> : view === 'api' ? <ProviderList /> : view === 'local' ? <LocalList /> : (
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        <div className="mb-1 mt-2 flex items-center justify-between px-3">
          <span className="text-[11.5px] font-semibold uppercase tracking-wide text-muted">Workflows</span>
          <IconButton label="New workflow" className="h-6 w-6" onClick={() => setUi({ workflowDraft: { name: '', prompt: '' } })}>
            <Plus size={15} />
          </IconButton>
        </div>
        {workflows.length === 0 && <p className="px-3 py-1 text-[12.5px] text-muted">Save a prompt you reuse, then run it in one click.</p>}
        {workflows.map((w) => {
          const sch = schedules.find((x) => x.workflow_id === w.id)
          return (
            <div key={w.id} className="group rounded-xl px-3 py-1.5 hover:bg-hover">
             <div className="flex items-center gap-1">
              <Zap size={14} className="shrink-0 text-accent" />
              <span className="min-w-0 flex-1" title={w.prompt}>
                <span className="block truncate text-[13.5px]">{w.name}</span>
                {sch && <span className={cx('flex items-center gap-1 text-[11px]', sch.enabled ? 'text-accent' : 'text-muted line-through')}><Clock size={10} /> {describeSchedule(sch.days, sch.time)}</span>}
              </span>
              <IconButton label={`Schedule ${w.name}`} className={cx('h-6 w-6', sch ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')} onClick={() => setUi({ scheduleFor: w.id })}>
                <Clock size={13} />
              </IconButton>
              <IconButton label={`Run ${w.name}`} className="h-6 w-6 opacity-0 group-hover:opacity-100" disabled={busy} onClick={() => client.send({ type: 'workflows.run', id: w.id })}>
                <Play size={13} />
              </IconButton>
              <IconButton label={`Delete ${w.name}`} className="h-6 w-6 opacity-0 group-hover:opacity-100" onClick={() => client.send({ type: 'workflows.delete', id: w.id })}>
                <Trash2 size={13} />
              </IconButton>
             </div>
              {sch?.missed && (
                <div className="mt-1 flex items-center gap-2 pl-[22px] text-[11.5px] text-warn">
                  <span className="min-w-0 flex-1 truncate">Missed {missedLabel(sch.missed)}</span>
                  <button onClick={() => client.send({ type: 'schedules.run_now', id: sch.id })} disabled={busy} className="no-drag shrink-0 rounded-md border border-warn/40 px-2 py-0.5 font-medium hover:bg-warn/10 disabled:opacity-40">Run now</button>
                  <button onClick={() => client.send({ type: 'schedules.dismiss', id: sch.id })} className="no-drag shrink-0 rounded-md px-1.5 py-0.5 text-muted hover:text-ink">Dismiss</button>
                </div>
              )}
            </div>
          )
        })}

        <History className="mt-5" list={chats} active={activeChatId} empty="Your conversations will appear here." query={query} onQuery={setQuery} search={chats.length > 3}
          hint={(c) => agentName(c.provider, c.model)} dot={(c) => dotColor(c.provider)}
          onOpen={(id) => client.send({ type: 'chat.load', id })} onRename={(id, title) => client.send({ type: 'chat.rename', id, title })} onDelete={(id) => client.send({ type: 'chat.delete', id })} />
      </div>
      )}

      {settings.look.voice_controls && <div className="space-y-1 border-t border-line px-3 py-2.5">
        <div className="px-2 pb-0.5 text-[11.5px] font-semibold uppercase tracking-wide text-muted">Voice</div>
        <label className="flex items-center gap-2.5 px-2 py-1 text-[13px]">
          <AudioLines size={15} className="text-muted" />
          <span className="flex-1">Hands-free listening</span>
          <Toggle label="Hands-free listening" checked={settings.hands_free} onChange={(v) => { patch({ hands_free: v }); void voice.setHandsFree(v) }} />
        </label>
        <label className="flex items-center gap-2.5 px-2 py-1 text-[13px]">
          <Volume2 size={15} className="text-muted" />
          <span className="flex-1">Speak replies</span>
          <Toggle label="Speak replies" checked={settings.speak_responses} onChange={(v) => patch({ speak_responses: v })} />
        </label>
      </div>}

      <div className="flex items-center gap-1.5 border-t border-line p-3">
        <button onClick={() => setUi({ settingsOpen: true, settingsTab: 'account' })} className="no-drag flex min-w-0 flex-1 items-center gap-2.5 rounded-xl p-1.5 text-left transition-colors hover:bg-hover" title="Account & usage">
          <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent font-semibold text-accent-fg">
            {initial}
            <span className={cx('absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-soft', conn === 'open' ? 'bg-ok' : 'bg-warn')} />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-medium">{acct?.email || (acct?.subscription_ok ? `${PROVIDERS[provider].name} account` : 'Accounts')}</span>
            <Badge tone="accent" className="mt-0.5 whitespace-nowrap">{acct?.subscription_ok ? `${PROVIDERS[provider].name} ${acct.plan || 'subscription'}` : 'Not connected'}</Badge>
          </span>
        </button>
        <IconButton label="Customize the look" onClick={() => setUi({ customize: true })}>
          <Palette size={18} />
        </IconButton>
        <IconButton label="DZA account & linked computers" onClick={() => setUi({ accountOpen: true })}>
          <Cloud size={18} className={signedIn ? 'text-accent' : undefined} />
        </IconButton>
        <IconButton label="Settings" onClick={() => setUi({ settingsOpen: true, settingsTab: 'general' })}>
          <Cog size={18} />
        </IconButton>
      </div>
    </aside>
  )
}

const SECTIONS: Array<{ id: View; label: string; icon: typeof Bot }> = [
  { id: 'chat', label: 'AI Chat', icon: MessagesSquare }, { id: 'agents', label: 'Agents', icon: Bot }, { id: 'chats', label: 'OS Agent', icon: MonitorCog }, { id: 'local', label: 'Local Models', icon: HardDrive }, { id: 'api', label: 'API Providers', icon: Plug },
]
export const sectionName = (v: View): string => SECTIONS.find((s) => s.id === v)?.label ?? ''
const NEW: Record<View, string> = { chat: 'New chat', agents: 'New agent', chats: 'New chat', local: 'Add model', api: 'Add provider' }

/** The accent button under the sections, and Ctrl+N. */
export function createNew(view: View = useStore.getState().ui.view): void {
  const st = useStore.getState()
  if (view === 'chat') void openChat(null)
  else if (view === 'agents') st.setUi({ agentDraft: {}, agentId: null })
  else if (view === 'local') useVector.setState({ localTab: 'find' })
  else if (view === 'api') useVector.setState({ dialog: { kind: 'provider' } })
  else st.newChat()
}

function Nav() {
  const view = useStore((s) => s.ui.view)
  const working = useStore((s) => s.agents.filter((a) => a.running && !a.cloud_id).length + s.accountAgents.filter((a) => a.running).length)
  const busy = useStore((s) => s.agentState !== 'idle')
  const writing = useVector((s) => s.running.length > 0)
  const getting = useVector((s) => Object.keys(s.jobs).length > 0)
  const setUi = useStore((s) => s.setUi)
  const dot = (id: View) => (id === 'chats' && busy) || (id === 'chat' && writing) || (id === 'local' && getting)
  return (
    <nav aria-label="Sections" className="no-drag space-y-0.5 px-3 pb-3">
      {SECTIONS.map(({ id, label, icon: Icon }) => (
        <button key={id} aria-current={view === id ? 'page' : undefined} onClick={() => setUi({ view: id })} className={cx('flex h-9 w-full items-center gap-2.5 rounded-xl px-3 text-[14px] transition-colors', view === id ? 'bg-card font-medium shadow-sm' : 'text-muted hover:bg-hover hover:text-ink')}>
          <Icon size={17} className="shrink-0" /><span className="truncate">{label}</span>
          {id === 'agents' && working > 0 && <span className="ml-auto rounded-full bg-accent px-1.5 text-[10.5px] leading-4 text-accent-fg">{working}</span>}
          {dot(id) && <LoaderCircle size={13} className="spin ml-auto text-muted" aria-label="Working" />}
        </button>
      ))}
    </nav>
  )
}

/** Chats by date: click to open, double-click to rename. */
function History<T extends { id: string; title: string; updated: number }>({ list, active, empty, query, onQuery, search, hint, dot, onOpen, onRename, onDelete, className }: {
  list: T[]; active: string | null; empty: string; query: string; onQuery: (q: string) => void; search: boolean; hint?: (c: T) => string; dot: (c: T) => string; onOpen: (id: string) => void; onRename: (id: string, title: string) => void; onDelete: (id: string) => void; className?: string
}) {
  const [renaming, setRenaming] = useState<string | null>(null)
  const grouped = useMemo(() => group(list.filter((c) => !hint || c.title.toLowerCase().includes(query.trim().toLowerCase()))), [list, query]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className={cx('mb-1 px-3 text-[11.5px] font-semibold uppercase tracking-wide text-muted', className)}>Recents</div>
      {(search || query) && (
        <label className="mx-1 mb-2 flex items-center gap-2 rounded-xl border border-line bg-card px-2.5 py-1.5 text-[13px]">
          <Search size={14} className="text-muted" />
          <input id="chat-search" value={query} onChange={(e) => onQuery(e.target.value)} placeholder="Search chats (Ctrl+K)" aria-label="Search chats" className="selectable min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted" />
        </label>
      )}
      {grouped.length === 0 && <p className="px-3 py-1 text-[12.5px] text-muted">{query ? 'Nothing found.' : empty}</p>}
      {grouped.map(([label, chats]) => (
        <div key={label} className="mb-2">
          <div className="px-3 py-1 text-[11.5px] text-muted">{label}</div>
          {chats.map((c) => (
            <div key={c.id} className={cx('group flex items-center rounded-xl pr-1.5 hover:bg-hover', c.id === active && 'bg-hover')}>
              {renaming === c.id ? (
                <input autoFocus defaultValue={c.title} aria-label="Rename chat" onBlur={() => setRenaming(null)} onKeyDown={(e) => {
                  if (e.key === 'Escape') setRenaming(null)
                  if (e.key === 'Enter') { onRename(c.id, (e.target as HTMLInputElement).value); setRenaming(null) }
                }} className="selectable mx-1 my-0.5 min-w-0 flex-1 rounded-lg border border-accent bg-card px-2 py-1 text-[13.5px] outline-none" />
              ) : (
                <button onClick={() => onOpen(c.id)} onDoubleClick={() => setRenaming(c.id)} className="flex min-w-0 flex-1 items-center gap-2 truncate px-3 py-1.5 text-left text-[13.5px]" title={`${c.title}${hint ? ` — ${hint(c)}` : ''} (double-click to rename)`}>
                  {dot(c) && <span aria-label={hint?.(c)} className={cx('h-2 w-2 shrink-0 rounded-full', dot(c))} />}
                  <span className="truncate">{c.title}</span>
                </button>
              )}
              <IconButton label="Delete chat" className="h-6 w-6 opacity-0 focus-visible:opacity-100 group-hover:opacity-100" onClick={() => onDelete(c.id)}>
                <Trash2 size={13} />
              </IconButton>
            </div>
          ))}
        </div>
      ))}
    </>
  )
}

/** AI Chat: the search also looks inside the messages. */
function VectorHistory() {
  const chats = useVector((s) => s.chats)
  const active = useVector((s) => s.chat?.id ?? null)
  const running = useVector((s) => s.running)
  const query = useVector((s) => s.query)
  const list = useMemo(() => chats.map((c) => ({ ...c, updated: c.updated / 1000 })), [chats])
  useEffect(() => { const t = setTimeout(() => void refreshChats().catch(() => undefined), query ? 200 : 0); return () => clearTimeout(t) }, [query])
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
      <History className="mt-2" list={list} active={active} empty="Your chats will appear here." query={query} onQuery={(q) => useVector.setState({ query: q })} search={chats.length > 3} dot={(c) => (running.includes(c.id) ? 'bg-accent pulse-ring' : '')} onOpen={(id) => void openChat(id)}
        onRename={(id, title) => void attempt(call('chat.rename', { id, title }).then(refreshChats)).then(() => { if (useVector.getState().chat?.id === id) void openChat(id) })}
        onDelete={(id) => confirmThen({ title: 'Delete this chat?', text: 'The chat, its attachments and its earlier versions are erased from this computer.', action: 'Delete', run: () => void attempt(call('chat.delete', id).then(refreshChats)).then(() => { if (useVector.getState().chat?.id === id) void openChat(null) }) })} />
    </div>
  )
}

function SideList({ title, empty, rows }: { title: string; empty: string; rows: Array<{ id: string; name: string; detail: string; dot: string; on: boolean; open: () => void }> }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
      <div className="mb-1 mt-2 px-3 text-[11.5px] font-semibold uppercase tracking-wide text-muted">{title}</div>
      {rows.length === 0 && <p className="px-3 py-1 text-[12.5px] text-muted">{empty}</p>}
      {rows.map((r) => (
        <button key={r.id} onClick={r.open} className={cx('no-drag flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left hover:bg-hover', r.on && 'bg-hover')} title={r.name}>
          <span className={cx('h-2 w-2 shrink-0 rounded-full', r.dot)} />
          <span className="min-w-0 flex-1"><span className="block truncate text-[13.5px]">{r.name}</span><span className="block truncate text-[11.5px] text-muted">{r.detail}</span></span>
        </button>
      ))}
    </div>
  )
}
function ProviderList() {
  const profiles = useVector((s) => s.profiles)
  const id = useVector((s) => s.providerId)
  return <SideList title="Your providers" empty="None yet. Add one to get started." rows={profiles.filter((p) => p.kind !== 'llama').map((p) => ({ id: p.id, name: p.name, detail: p.models.length ? `${p.models.length} model${p.models.length === 1 ? '' : 's'}` : 'No models yet', dot: p.models.length ? 'bg-ok' : 'bg-warn', on: p.id === id, open: () => useVector.setState({ providerId: p.id }) }))} />
}
function LocalList() {
  const models = useVector((s) => s.local)
  return <SideList title="Your models" empty="None yet. Add one to get started." rows={models.map((m) => ({ id: m.runtime + m.id, name: m.name, detail: m.missing ? 'File not found' : m.loaded ? 'Loaded' : `${bytes(m.bytes)}${m.quantization ? ` · ${m.quantization}` : ''}`, dot: m.missing ? 'bg-danger' : m.loaded ? 'bg-ok' : 'bg-line', on: false, open: () => { useVector.setState({ localTab: 'mine' }); setTimeout(() => document.querySelector(`[data-local-model="${CSS.escape(m.id)}"]`)?.scrollIntoView({ block: 'center' }), 50) } }))} />
}

function AgentSideList() {
  const agents = useAllAgents()
  const id = useStore((s) => s.ui.agentId)
  const setUi = useStore((s) => s.setUi)
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
      <div className="mb-1 mt-2 px-3 text-[11.5px] font-semibold uppercase tracking-wide text-muted">Your agents</div>
      {agents.length === 0 && <p className="px-3 py-1 text-[12.5px] text-muted">No agents yet. Create one to get started.</p>}
      {agents.map((a) => {
        const st = agentStatus(a)
        return (
          <button key={a.id} onClick={() => setUi({ agentId: a.id })} className={cx('no-drag flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left hover:bg-hover', a.id === id && 'bg-hover')} title={`${a.name} — ${st.label}`}>
            <span className={cx('h-2 w-2 shrink-0 rounded-full', { accent: 'bg-accent pulse-ring', warn: 'bg-warn', danger: 'bg-danger', muted: 'bg-line', ok: 'bg-ok' }[st.tone])} />
            <span className="min-w-0 flex-1"><span className="block truncate text-[13.5px]">{a.name}</span><span className="block truncate text-[11.5px] text-muted">{st.label}{a.account && !a.account.mine ? ` · ${a.account.host_name}` : ''}</span></span>
            {a.account && <Cloud size={12} className="shrink-0 text-muted" aria-label="Account agent" />}
            <span className={cx('h-2 w-2 shrink-0 rounded-full', dotColor(a.provider))} aria-label={agentName(a.provider, a.model_ref?.name)} />
          </button>
        )
      })}
      <div className="mt-3 px-1"><button onClick={() => setUi({ computersOpen: true })} className="no-drag w-full rounded-xl px-3 py-2 text-left text-[13px] text-muted hover:bg-hover hover:text-ink">Manage computers…</button></div>
    </div>
  )
}
