import { AudioLines, Bot, Cloud, Clock, Cpu, Download, KeyRound, MessageSquarePlus, Monitor, Play, Plus, Search, Settings as Cog, Trash2, Volume2, Zap } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { client } from '../lib/backend'
import { voice } from '../lib/voice'
import { useStore, workspaceLabels, type Workspace } from '../store'
import type { ChatMeta } from '../types'
import { describeSchedule, missedLabel } from './ScheduleDialog'
import { PROVIDERS, useProvider } from '../lib/providers'
import { agentStatus } from './AgentsView'
import { useAllAgents } from '../lib/agentApi'
import { Badge, Button, IconButton, Modal, Toggle, VectorMark, cx } from './ui'
import { VectorChatSidebar } from './VectorChat'

function group(chats: ChatMeta[]): Array<[string, ChatMeta[]]> {
  const now = new Date()
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000
  const buckets: Record<string, ChatMeta[]> = { Today: [], Yesterday: [], 'Previous 7 days': [], Older: [] }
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
  const [renaming, setRenaming] = useState<string | null>(null)
  const update = useStore((s) => s.update)
  const filtered = useMemo(() => chats.filter((c) => c.title.toLowerCase().includes(query.trim().toLowerCase())), [chats, query])
  const grouped = useMemo(() => group(filtered), [filtered])
  const busy = agentState !== 'idle'
  const view = useStore((s) => s.ui.view)
  const provider = useProvider()
  const codex = useStore((s) => s.codex)
  const acct = provider === 'chatgpt' ? codex : auth
  const initial = (acct?.email || PROVIDERS[provider].name)[0].toUpperCase()
  const signedIn = useStore((s) => !!s.account?.signed_in)
  const patch = (p: Record<string, unknown>) => client.send({ type: 'settings.set', patch: p })

  return (
    <aside className="flex h-full w-[284px] shrink-0 flex-col border-r border-line bg-soft">
      <div className="drag flex h-10 shrink-0 items-center gap-2 px-4"><VectorMark size={24} /><span className="text-[14px] font-semibold">DZA Vector</span></div>
      <ModeSwitch />
      {(view === 'agents' || view === 'chats') && <div className="px-3 pb-2">
        {view === 'agents' ? (
          <button onClick={() => setUi({ agentDraft: {}, agentId: null })} className="no-drag flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-[14px] font-medium text-accent transition-colors hover:bg-hover">
            <Plus size={18} /> New agent
          </button>
        ) : (
          <button
            onClick={() => {
              useStore.getState().newChat()
            }}
            className="no-drag flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-[14px] font-medium text-accent transition-colors hover:bg-hover"
          >
            <MessageSquarePlus size={18} /> New chat
          </button>
        )}
      </div>}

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
      {view === 'ai-chat' ? <VectorChatSidebar /> : view === 'agents' ? <AgentSideList /> : view !== 'chats' ? <div className="flex-1" /> : (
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

        <div className="mb-1 mt-5 px-3 text-[11.5px] font-semibold uppercase tracking-wide text-muted">Recents</div>
        {chats.length > 3 && (
          <label className="mx-1 mb-2 flex items-center gap-2 rounded-xl border border-line bg-card px-2.5 py-1.5 text-[13px]">
            <Search size={14} className="text-muted" />
            <input id="chat-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chats (Ctrl+K)" aria-label="Search chats" className="selectable min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted" />
          </label>
        )}
        {grouped.length === 0 && <p className="px-3 py-1 text-[12.5px] text-muted">Your conversations will appear here.</p>}
        {grouped.map(([label, list]) => (
          <div key={label} className="mb-2">
            <div className="px-3 py-1 text-[11.5px] text-muted">{label}</div>
            {list.map((c) => (
              <div key={c.id} className={cx('group flex items-center rounded-xl pr-1.5 hover:bg-hover', c.id === activeChatId && 'bg-hover')}>
                {renaming === c.id ? (
                  <input autoFocus defaultValue={c.title} aria-label="Rename chat" onBlur={() => setRenaming(null)} onKeyDown={(e) => {
                    if (e.key === 'Escape') setRenaming(null)
                    if (e.key === 'Enter') { client.send({ type: 'chat.rename', id: c.id, title: (e.target as HTMLInputElement).value }); setRenaming(null) }
                  }} className="selectable mx-1 my-0.5 min-w-0 flex-1 rounded-lg border border-accent bg-card px-2 py-1 text-[13.5px] outline-none" />
                ) : (
                  <button onClick={() => client.send({ type: 'chat.load', id: c.id })} onDoubleClick={() => setRenaming(c.id)} className="flex min-w-0 flex-1 items-center gap-2 truncate px-3 py-1.5 text-left text-[13.5px]" title={`${c.title} — ${PROVIDERS[c.provider ?? 'claude'].name} (double-click to rename)`}>
                    <span aria-label={PROVIDERS[c.provider ?? 'claude'].name} className={cx('h-2 w-2 shrink-0 rounded-full', c.provider === 'chatgpt' ? 'bg-gpt' : 'bg-claude')} />
                    <span className="truncate">{c.title}</span>
                  </button>
                )}
                <IconButton label="Delete chat" className="h-6 w-6 opacity-0 group-hover:opacity-100" onClick={() => client.send({ type: 'chat.delete', id: c.id })}>
                  <Trash2 size={13} />
                </IconButton>
              </div>
            ))}
          </div>
        ))}
      </div>
      )}

      {view === 'chats' && <div className="space-y-1 border-t border-line px-3 py-2.5">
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
        {(view === 'chats' || view === 'agents') ? <button onClick={() => setUi({ settingsOpen: true, settingsTab: 'account' })} className="no-drag flex min-w-0 flex-1 items-center gap-2.5 rounded-xl p-1.5 text-left transition-colors hover:bg-hover" title="Account & usage">
          <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent font-semibold text-accent-fg">
            {initial}
            <span className={cx('absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-soft', conn === 'open' ? 'bg-ok' : 'bg-warn')} />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-medium">{acct?.email || `${PROVIDERS[provider].name} account`}</span>
            <Badge tone="accent" className="mt-0.5">{PROVIDERS[provider].name} {acct?.plan || 'subscription'}</Badge>
          </span>
        </button> : <Button variant="ghost" className="flex-1 justify-start" onClick={() => setUi({ settingsOpen: true, settingsTab: 'general' })}><Cog size={16} /> Settings</Button>}
        <IconButton label="DZA account & linked computers" onClick={() => setUi({ accountOpen: true })}>
          <Cloud size={18} className={signedIn ? 'text-accent' : undefined} />
        </IconButton>
        {(view === 'chats' || view === 'agents') && <IconButton label="Settings" onClick={() => setUi({ settingsOpen: true, settingsTab: 'general' })}>
          <Cog size={18} />
        </IconButton>}
      </div>
    </aside>
  )
}

const sections = [
  ['ai-chat', MessageSquarePlus], ['agents', Bot], ['chats', Monitor], ['local-models', Cpu], ['providers', KeyRound],
] as const satisfies ReadonlyArray<readonly [Workspace, typeof Bot]>

function ModeSwitch() {
  const view = useStore((s) => s.ui.view)
  const working = useStore((s) => s.agents.filter((a) => a.running && !a.cloud_id).length + s.accountAgents.filter((a) => a.running).length)
  const setUi = useStore((s) => s.setUi)
  return (
    <nav aria-label="Workspaces" className="no-drag mx-3 mb-2 space-y-0.5 border-b border-line py-1 pb-2">
      {sections.map(([id, Icon]) => <button key={id} aria-current={view === id ? 'page' : undefined} onClick={() => setUi({ view: id })}
        className={cx('flex h-8 w-full items-center gap-2.5 rounded-[10px] px-3 text-left text-[13px] font-medium transition-colors', view === id ? 'bg-card text-accent shadow-sm' : 'text-muted hover:bg-hover hover:text-ink')}>
        <Icon size={15} /> {workspaceLabels[id]}{id === 'agents' && working > 0 && <span className="rounded-full bg-accent px-1.5 text-[10.5px] leading-4 text-accent-fg">{working}</span>}
      </button>)}
    </nav>
  )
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
            <span className={cx('h-2 w-2 shrink-0 rounded-full', a.model_ref ? 'bg-accent' : a.provider === 'chatgpt' ? 'bg-gpt' : 'bg-claude')} aria-label={a.model_ref ? 'API or local model' : PROVIDERS[a.provider].name} />
          </button>
        )
      })}
      <div className="mt-3 px-1"><button onClick={() => setUi({ computersOpen: true })} className="no-drag w-full rounded-xl px-3 py-2 text-left text-[13px] text-muted hover:bg-hover hover:text-ink">Manage computers…</button></div>
    </div>
  )
}
