import { Bell, Bot, Bug, Clock, Cloud, Globe, Laptop, MessageSquare, OctagonX, Pause, Play, Plus, Server, Square, Trash2, Wrench } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { client } from '../lib/backend'
import { agentApi, localCopyId, useAllAgents } from '../lib/agentApi'
import { PROVIDERS } from '../lib/providers'
import { useStore } from '../store'
import type { AgentInfo, AgentLogEntry } from '../types'
import { Button, IconButton, RobotMark, Toggle, cx } from './ui'

/** Human text + colour for an agent's state. */
export function agentStatus(a: AgentInfo): { label: string; tone: 'accent' | 'warn' | 'danger' | 'muted' | 'ok' } {
  if (a.running) return a.phase.includes('approval') ? { label: 'Waiting for your approval', tone: 'warn' } : { label: 'Working…', tone: 'accent' }
  if (!a.enabled) return a.fails >= 3 ? { label: 'Paused after repeated problems', tone: 'danger' } : { label: 'Off', tone: 'muted' }
  if (a.last_status && !['done', ''].includes(a.last_status) && !/stopped|interrupted/.test(a.last_status)) return { label: `Last run failed: ${a.last_status}`, tone: 'danger' }
  return { label: a.pending ? `${a.pending} message${a.pending > 1 ? 's' : ''} waiting` : 'Idle', tone: a.pending ? 'warn' : 'ok' }
}

export function relTime(ts: number | null | undefined, now = Date.now() / 1000): string {
  if (!ts) return ''
  const d = ts - now
  if (d <= 30) return 'now'
  if (d < 3600) return `in ${Math.round(d / 60)} min`
  if (d < 86400) return `in ${Math.round(d / 3600)} h`
  return `in ${Math.round(d / 86400)} d`
}
const ago = (ts: number | null | undefined, now = Date.now() / 1000): string => {
  if (!ts) return 'never'
  const d = now - ts
  return d < 90 ? 'just now' : d < 3600 ? `${Math.round(d / 60)} min ago` : d < 86400 ? `${Math.round(d / 3600)} h ago` : `${Math.round(d / 86400)} d ago`
}

export function nextText(a: AgentInfo): string {
  if (!a.enabled) return ''
  if (a.next_run) return `Next run ${relTime(a.next_run)}`
  return a.mode === 'standby' ? 'Wakes when you message it' : a.mode === 'once' ? 'Runs once' : ''
}

export function AiBadge({ provider, model }: { provider: AgentInfo['provider']; model?: AgentInfo['model_ref'] }) {
  if (model) return <span className="max-w-[200px] truncate rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent" title={model.modelId}>API or local model</span>
  return <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium', provider === 'chatgpt' ? 'bg-gpt/15 text-gpt' : 'bg-claude/15 text-claude')}><span className={cx('h-1.5 w-1.5 rounded-full', provider === 'chatgpt' ? 'bg-gpt' : 'bg-claude')} />{PROVIDERS[provider].name}</span>
}

const dot = (tone: ReturnType<typeof agentStatus>['tone']) => ({ accent: 'bg-accent pulse-ring', warn: 'bg-warn', danger: 'bg-danger', muted: 'bg-line', ok: 'bg-ok' }[tone])
const toneText = (tone: ReturnType<typeof agentStatus>['tone']) => ({ accent: 'text-accent', warn: 'text-warn', danger: 'text-danger', muted: 'text-muted', ok: 'text-muted' }[tone])

export const TEMPLATES: Array<{ title: string; desc: string; draft: Partial<AgentInfo> }> = [
  { title: 'Morning briefing', desc: 'Reads your favourite news sites every morning and sends you a short summary.', draft: { name: 'Morning briefing', role: 'Every morning, open the news sites I care about (BBC, Reuters, Hacker News), read the top stories, and send me a short briefing of the 5 most important things with notify_user. Remember which stories you already told me about.', mode: 'schedule', interval_min: 720, browser: true, provider: 'claude' } },
  { title: 'Price watcher', desc: 'Checks a product page and tells you when the price drops.', draft: { name: 'Price watcher', role: 'Check this product page for its price: <paste the address here>. Remember the last price. If it dropped, tell me with notify_user. Check again in a few hours with set_next_run.', mode: 'schedule', interval_min: 180, browser: true, provider: 'claude' } },
  { title: 'Server check-up', desc: 'Looks at one of your computers (disk space, services) and warns you if something is off.', draft: { name: 'Server check-up', role: 'Log into my computer with run_on_computer and check disk space, memory and that the important services are running (read-only commands only). Tell me with notify_user ONLY if something looks wrong; otherwise just remember the numbers.', mode: 'schedule', interval_min: 60, browser: false, computers: ['local'], provider: 'claude' } },
  { title: 'Research assistant', desc: 'Sleeps until you message it, then researches on the web and reports back.', draft: { name: 'Research assistant', role: 'When I message you with a topic, research it on the web (several sources), then send me a clear summary with the key facts and the sources using notify_user.', mode: 'standby', browser: true, provider: 'chatgpt' } },
]

function AgentCard({ a }: { a: AgentInfo }) {
  const st = agentStatus(a)
  const setUi = useStore((s) => s.setUi)
  return (
    <div className="group rounded-2xl border border-line bg-card p-4 transition-shadow hover:shadow-md" data-agent-card={a.name}>
      <button className="no-drag flex w-full items-start gap-3 text-left" onClick={() => setUi({ agentId: a.id })} aria-label={`Open ${a.name}`}>
        <RobotMark size={34} provider={a.provider} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2"><span className="truncate text-[15px] font-semibold">{a.name}</span><AiBadge provider={a.provider} model={a.model_ref} /></span>
          <span className={cx('mt-0.5 flex items-center gap-1.5 text-[12.5px]', toneText(st.tone))}><span className={cx('h-2 w-2 shrink-0 rounded-full', dot(st.tone))} />{st.label}</span>
          <span className="mt-1 line-clamp-2 block text-[12.5px] text-muted">{a.role}</span>
        </span>
      </button>
      <div className="mt-3 flex items-center gap-2 text-[12px] text-muted">
        {a.browser && <span title="Has its own web browser" className="flex items-center gap-1"><Globe size={13} /> Browser</span>}
        {a.computers.length > 0 && <span title="Can use computers" className="flex items-center gap-1"><Laptop size={13} /> {a.computers.length}</span>}
        {a.account && <span title={`Account agent — runs on ${a.account.host_name}`} className="flex items-center gap-1"><Cloud size={13} /> {a.account.mine ? 'This computer' : a.account.host_name}{!a.account.mine && !a.account.host_online && <span className="text-warn"> (offline)</span>}</span>}
        <span className="ml-auto truncate">{nextText(a)}</span>
      </div>
      <div className="mt-3 flex items-center gap-2">
        {a.running ? <Button size="sm" variant="danger" onClick={() => agentApi.stop(a)}><Square size={13} fill="currentColor" /> Stop</Button> : <Button size="sm" onClick={() => agentApi.run(a)}><Play size={13} /> Run now</Button>}
        <span className="ml-auto flex items-center gap-2 text-[12px] text-muted">{a.enabled ? 'On' : 'Off'}<Toggle label={`${a.name} enabled`} checked={a.enabled} onChange={(v) => agentApi.setEnabled(a, v)} /></span>
      </div>
    </div>
  )
}

function Overview() {
  const agents = useAllAgents()
  const paused = useStore((s) => s.agentsPaused)
  const setUi = useStore((s) => s.setUi)
  const running = agents.filter((a) => a.running).length
  return (
    <div className="mx-auto h-full max-w-[980px] overflow-y-auto px-6 pb-10 pt-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="font-serif text-[28px] font-medium leading-tight tracking-tight">Agents</h1>
          <p className="text-[13.5px] text-muted">Always-on helpers that work in the background — each with its own web browser and, if you allow it, your computers. {running > 0 && <b className="text-accent">{running} working now.</b>}</p>
        </div>
        <Button onClick={() => setUi({ computersOpen: true })}><Server size={15} /> Computers</Button>
        {agents.length > 0 && (paused ? <Button onClick={() => client.send({ type: 'agents.pause', paused: false })}><Play size={15} /> Resume all</Button> : <Button onClick={() => client.send({ type: 'agents.pause', paused: true })}><Pause size={15} /> Pause all</Button>)}
        {running > 0 && <Button variant="danger" onClick={() => client.send({ type: 'agents.stop_all' })}><OctagonX size={15} /> Stop all</Button>}
        <Button variant="primary" onClick={() => setUi({ agentDraft: {} })}><Plus size={15} /> New agent</Button>
      </div>
      {paused && <div className="mt-4 rounded-xl bg-warn/15 px-4 py-2.5 text-[13px] text-warn">All agents are paused. Nothing runs until you press Resume all.</div>}
      {agents.length === 0 ? (
        <div className="mt-8">
          <div className="rounded-2xl border border-dashed border-line p-8 text-center">
            <Bot size={34} className="mx-auto text-muted" />
            <div className="mt-3 font-serif text-xl">No agents yet</div>
            <p className="mx-auto mt-1 max-w-[520px] text-[13.5px] text-muted">An agent is a helper with a job. It wakes up on a schedule (or when you message it), does the work in its own browser, remembers what it learned, and tells you when something matters.</p>
          </div>
          <div className="mb-2 mt-6 text-[12px] font-semibold uppercase tracking-wide text-muted">Start from an idea</div>
          <div className="grid gap-3 sm:grid-cols-2">
            {TEMPLATES.map((t) => (
              <button key={t.title} onClick={() => setUi({ agentDraft: t.draft })} className="no-drag rounded-2xl border border-line bg-card p-4 text-left transition-colors hover:bg-hover">
                <div className="text-[14.5px] font-semibold">{t.title}</div>
                <div className="mt-0.5 text-[13px] text-muted">{t.desc}</div>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="mt-6 grid gap-4 md:grid-cols-2">{agents.map((a) => <AgentCard key={a.id} a={a} />)}</div>
      )}
    </div>
  )
}

const KIND_ICON: Record<AgentLogEntry['kind'], typeof Bell> = { start: Clock, say: Bot, tool: Wrench, notify: Bell, user: MessageSquare, end: Clock, error: Bug }

function LogRow({ e }: { e: AgentLogEntry }) {
  const [open, setOpen] = useState(false)
  const Icon = KIND_ICON[e.kind] ?? Bot
  const time = new Date(e.ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const tone = e.kind === 'error' ? 'text-danger' : e.kind === 'notify' ? 'text-accent font-medium' : e.kind === 'tool' ? 'text-muted' : e.kind === 'user' ? 'font-medium' : ''
  return (
    <div className="flex gap-2.5 py-1.5 text-[13px]" data-log-kind={e.kind}>
      <span className="mt-0.5 w-10 shrink-0 text-[11px] tabular-nums text-muted">{time}</span>
      <Icon size={14} className={cx('mt-[3px] shrink-0', tone || 'text-muted')} />
      <div className="min-w-0 flex-1">
        <button className={cx('no-drag selectable text-left', tone, e.detail && 'cursor-pointer')} onClick={() => e.detail && setOpen(!open)}>{e.kind === 'user' ? `You: ${e.text}` : e.text}</button>
        {open && e.detail && <pre className="selectable mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-soft p-2 font-mono text-[11.5px] text-muted">{e.detail}</pre>}
      </div>
    </div>
  )
}

function Detail({ a }: { a: AgentInfo }) {
  const setUi = useStore((s) => s.setUi)
  const log = useStore((s) => s.agentLogs[a.id]) ?? []
  const acct = a.account
  const memory = useStore((s) => s.agentMemory[a.id]) ?? ''
  const browserReady = useStore((s) => s.browserReady)
  const computers = useStore((s) => s.computers)
  const account = useStore((s) => s.account)
  const [tab, setTab] = useState<'activity' | 'memory' | 'about'>('activity')
  const [msg, setMsg] = useState('')
  const [mem, setMem] = useState(memory)
  const end = useRef<HTMLDivElement>(null)
  const st = agentStatus(a)
  useEffect(() => { agentApi.loadLog(a) }, [a.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!acct || acct.mine) return // this computer's own agents stream their log live; another computer's is fetched through the account
    const t = setInterval(() => agentApi.loadLog(a), 8000)
    return () => clearInterval(t)
  }, [a.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setMem(memory), [memory])
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [log.length, tab])
  const send = () => {
    if (!msg.trim()) return
    agentApi.message(a, msg.trim())
    setMsg('')
  }
  return (
    <div className="mx-auto flex h-full max-w-[860px] flex-col px-6 pb-5 pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <button className="no-drag text-[13px] text-muted hover:text-ink" onClick={() => setUi({ agentId: null })}>← All agents</button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <RobotMark size={40} provider={a.provider} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2"><h1 className="truncate font-serif text-[24px] font-medium leading-tight">{a.name}</h1><AiBadge provider={a.provider} model={a.model_ref} /></div>
          <div className={cx('flex items-center gap-1.5 text-[13px]', toneText(st.tone))}><span className={cx('h-2 w-2 rounded-full', dot(st.tone))} />{st.label}<span className="text-muted">· {nextText(a) || 'off'} · last run {ago(a.last_run)}</span></div>
          {acct && <div className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-muted"><Cloud size={13} /> Account agent — runs on <b className="text-ink">{acct.mine ? 'this computer' : acct.host_name}</b>{!acct.mine && !acct.host_online && <span className="text-warn">· that computer is offline, so it can’t work or answer right now</span>}</div>}
          {acct?.warning && <div className="mt-1 rounded-lg bg-warn/10 px-2.5 py-1.5 text-[12.5px] text-warn" data-testid="agent-warning">The last change was <b>not applied</b> on {acct.mine ? 'this computer' : acct.host_name}: {acct.warning}. It keeps working as you last approved it. Open the account menu to approve that computer, or edit the agent again from a computer you approved.</div>}
        </div>
        {a.running ? <Button variant="danger" onClick={() => agentApi.stop(a)}><Square size={14} fill="currentColor" /> Stop</Button> : <Button variant="primary" onClick={() => agentApi.run(a)}><Play size={14} /> Run now</Button>}
        {!a.model_ref && <Button disabled={!a.browser || !browserReady || (!!acct && !acct.mine)} title={!a.browser ? 'This agent has no browser' : acct && !acct.mine ? `Its browser lives on ${acct.host_name} — open it there` : 'Show this agent’s own browser window (to watch it, or to sign in to a site yourself)'} onClick={() => client.send({ type: 'agents.browser', id: localCopyId(a) })}><Globe size={14} /> Open browser</Button>}
        <Button onClick={() => setUi({ agentDraft: a })}>Edit</Button>
        <IconButton label="Delete agent" onClick={() => { if (window.confirm(`Delete “${a.name}”? Its memory, history and browser (cookies, sign-ins) are erased.`)) { agentApi.remove(a); setUi({ agentId: null }) } }}><Trash2 size={16} /></IconButton>
      </div>
      <div role="tablist" className="mt-4 flex gap-1 border-b border-line">
        {(['activity', 'memory', 'about'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cx('no-drag -mb-px border-b-2 px-3 py-2 text-[13.5px] capitalize', tab === t ? 'border-accent font-medium' : 'border-transparent text-muted hover:text-ink')}>{t === 'about' ? 'Job & access' : t}</button>
        ))}
      </div>
      <div className="mt-1 min-h-0 flex-1 overflow-y-auto">
        {tab === 'activity' && (
          <div className="py-2">
            {log.length === 0 && <p className="py-6 text-center text-[13px] text-muted">Nothing yet. Press Run now, or send it a message below.</p>}
            {log.map((e, i) => <LogRow key={i} e={e} />)}
            <div ref={end} />
          </div>
        )}
        {tab === 'memory' && (
          <div className="py-3">
            <p className="mb-2 text-[12.5px] text-muted">{acct && !acct.mine ? `What this agent remembers between runs (it lives on ${acct.host_name}, so it can only be read here).` : 'What this agent remembers between runs. You can edit it.'}</p>
            <textarea aria-label="Memory" value={mem} readOnly={!!acct && !acct.mine} onChange={(e) => setMem(e.target.value)} rows={12} className="selectable w-full resize-y rounded-xl border border-line bg-card p-3 font-mono text-[12.5px] outline-none focus:border-accent" />
            <div className="mt-2 flex gap-2">{(!acct || acct.mine) && <><Button size="sm" variant="primary" disabled={mem === memory} onClick={() => client.send({ type: 'agents.memory', id: localCopyId(a), text: mem })}>Save memory</Button><Button size="sm" onClick={() => { setMem(''); client.send({ type: 'agents.memory', id: localCopyId(a), text: '' }) }}>Clear</Button></>}</div>
          </div>
        )}
        {tab === 'about' && (
          <div className="space-y-3 py-3 text-[13.5px]">
            <div><div className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-muted">Its job</div><p className="selectable whitespace-pre-wrap rounded-xl bg-card p-3">{a.role}</p></div>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="rounded-xl bg-card p-3"><div className="text-[12px] text-muted">When it runs</div>{a.mode === 'schedule' ? `Every ${a.interval_min} minutes` : a.mode === 'standby' ? 'Only when you message it' : 'Once'}</div>
              <div className="rounded-xl bg-card p-3"><div className="text-[12px] text-muted">Approvals</div>{a.autonomy === 'ask_all' ? 'Asks before every command' : 'Asks before risky actions'} <span className="text-muted">(always for risky ones)</span></div>
              <div className="rounded-xl bg-card p-3"><div className="text-[12px] text-muted">Browser</div>{a.browser ? 'Own private browser' : 'None'}</div>
              <div className="rounded-xl bg-card p-3"><div className="text-[12px] text-muted">Computers</div>{a.computers.length ? a.computers.map((id) => (id.startsWith('dev:') ? account?.devices.find((d) => d.id === id.slice(4))?.name ?? 'a linked computer' : computers.find((c) => c.id === id)?.name ?? id)).join(', ') : 'None'}</div>
            </div>
          </div>
        )}
      </div>
      <div className="mt-2 flex items-end gap-2 rounded-[18px] border border-line bg-card p-2">
        <textarea aria-label={`Message ${a.name}`} value={msg} onChange={(e) => setMsg(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} rows={1} placeholder={`Message ${a.name}…  (it reads it the next time it wakes — right away if it is idle)`} className="selectable max-h-32 min-h-[40px] flex-1 resize-none bg-transparent px-2 py-2 text-[14px] outline-none placeholder:text-muted" />
        <Button variant="primary" disabled={!msg.trim()} onClick={send}>Send</Button>
      </div>
    </div>
  )
}

export function AgentsView() {
  const agents = useAllAgents()
  const id = useStore((s) => s.ui.agentId)
  const a = agents.find((x) => x.id === id)
  return a ? <Detail key={a.id} a={a} /> : <Overview />
}
