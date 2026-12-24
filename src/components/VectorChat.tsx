import { AlertTriangle, ArrowUp, ExternalLink, FileText, History, LoaderCircle, Paperclip, Pencil, RefreshCw, SlidersHorizontal, Square, X } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { ChatOptions, VectorMessage } from '../../electron/vector/types'
import { attempt, call, chatModel, findModel, IMAGE_TYPES, money, optional, readFiles, sendChat, setDraft, setOptions, tokens, useDraft, useVector } from '../lib/vector'
import { useStore } from '../store'
import { CopyButton, Markdown } from './Markdown'
import { ModelPicker } from './ModelPicker'
import { Button, IconButton, Modal, VectorMark, cx, input } from './ui'

const small = 'rounded-md p-1 text-muted hover:bg-hover hover:text-ink'

const Mine = memo(function Mine({ m, busy }: { m: VectorMessage; busy: boolean }) {
  const bubbles = useStore((s) => s.settings.look.bubbles)
  return (
    <div className="group rise flex flex-col items-end">
      {m.attachments.length > 0 && <div className="mb-1 flex max-w-[82%] flex-wrap justify-end gap-1.5">{m.attachments.map((f, i) => <span key={i} className="flex max-w-[240px] items-center gap-1.5 rounded-lg border border-line bg-card px-2 py-1 text-[12px] text-muted"><FileText size={13} className="shrink-0" /><span className="truncate">{f.name}</span></span>)}</div>}
      {m.text && <div className={cx('selectable chat-text max-w-[82%] whitespace-pre-wrap break-words text-[14.5px]', bubbles ? 'rounded-2xl bg-bubble px-4 py-2.5' : 'font-medium')}>{m.text}</div>}
      <div className="mt-1 flex gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        {m.text && <CopyButton label="Copy message" text={() => m.text} className={small} />}
        <button disabled={busy} aria-label="Edit message" title="Edit and ask again" onClick={() => { setDraft({ text: m.text, files: [], editing: m.id }); document.getElementById('vector-input')?.focus() }} className={cx(small, 'disabled:opacity-40')}><Pencil size={14} /></button>
      </div>
    </div>
  )
})

const Answer = memo(function Answer({ m, onAgain, busy }: { m: VectorMessage; onAgain?: () => void; busy: boolean }) {
  const marks = useStore((s) => s.settings.look.marks)
  const profiles = useVector((s) => s.profiles)
  const writing = m.status === 'generating'
  const u = m.usage
  const note = m.status === 'failed' ? m.error || 'The answer could not be finished.'
    : m.status === 'interrupted' ? 'The app was closed before this answer was finished.'
      : m.stop === 'length' ? 'The answer reached its length limit. Raise the limit in the chat options, or ask it to continue.'
        : m.stop === 'refusal' ? 'The provider declined to answer this.' : ''
  const info = [findModel(profiles, m.model)?.model.name ?? m.model?.modelId, m.status === 'stopped' && 'stopped by you',
    u && (u.input !== undefined || u.output !== undefined) && `${tokens(u.input ?? 0)} in, ${tokens(u.output ?? 0)} out`, u?.cost ? `${u.estimated ? '≈ ' : ''}${money(u.cost)}` : '',
    u?.tokensPerSecond ? `${u.tokensPerSecond.toFixed(u.tokensPerSecond < 10 ? 1 : 0)} tokens/s` : ''].filter(Boolean).join(' · ')
  return (
    <div className="group rise flex gap-3">
      {marks && <VectorMark size={20} className="mt-[3px]" />}
      <div className="min-w-0 flex-1 text-[14.5px] leading-[1.65]">
        {m.text ? <Markdown text={m.text} streaming={writing} highlight /> : writing && <div role="status" className="flex items-center gap-2.5 text-[13px] text-muted"><LoaderCircle size={16} className="spin text-accent" /> Thinking…</div>}
        {note && <div className={cx('selectable mt-2 flex items-start gap-2 rounded-xl px-3 py-2 text-[13px] leading-normal', m.status === 'failed' ? 'bg-danger/10 text-danger' : 'bg-hover text-muted')}><AlertTriangle size={15} className="mt-0.5 shrink-0" /><span className="min-w-0 break-words">{note}</span></div>}
        {!writing && (
          <div className="mt-1 flex items-center gap-0.5 text-[11.5px] leading-normal text-muted">
            {m.text && <CopyButton label="Copy answer" text={() => m.text} className={small} />}
            {onAgain && <button disabled={busy} aria-label="Answer again" title="Answer again (with the model chosen below)" onClick={onAgain} className={cx(small, 'disabled:opacity-40')}><RefreshCw size={14} /></button>}
            <span className="ml-1 truncate" title={u?.estimated ? 'The cost is worked out from the provider’s list prices.' : undefined}>{info}</span>
          </div>
        )}
        {m.dropped ? <div className="mt-1 text-[11.5px] text-muted">The {m.dropped} oldest messages were left out so this fits what the model can read at once.</div> : null}
      </div>
    </div>
  )
})

const SITES = [['claude', 'Claude', 'Anthropic'], ['chatgpt', 'ChatGPT', 'OpenAI']] as const

function Empty() {
  const has = useVector((s) => s.profiles.some((p) => p.models.length))
  const loaded = useVector((s) => s.loaded)
  const setUi = useStore((s) => s.setUi)
  return (
    <div className="mx-auto flex min-h-full max-w-[640px] flex-col items-center justify-center px-6 pb-16 pt-4 text-center">
      <VectorMark size={44} />
      <h1 className="mt-5 font-serif text-[34px] font-medium leading-tight tracking-tight">What’s on your mind?</h1>
      <p className="mt-2 max-w-[460px] text-[14px] leading-relaxed text-muted">Chat with any model you’ve added. Nothing here can touch your computer; for that, use OS Agent.</p>
      <div className="mt-8 grid w-full gap-3 sm:grid-cols-2">
        {SITES.map(([id, name, by]) => (
          <button key={id} onClick={() => void window.api?.openChatSite(id).catch(() => useStore.getState().toast(`${name} could not be opened. Is a browser installed?`, 'error'))} className="no-drag rounded-2xl border border-line bg-card p-4 text-left transition-colors hover:bg-hover">
            <span className="flex items-center justify-between text-[14.5px] font-semibold">{name}<ExternalLink size={14} className="text-muted" /></span>
            <span className="mt-0.5 block text-[12.5px] leading-snug text-muted">No API key. Opens {by}’s own chat in your browser, with your normal account.</span>
          </button>
        ))}
      </div>
      {loaded && !has && (
        <div className="mt-3 grid w-full gap-3 sm:grid-cols-2">
          <button onClick={() => { setUi({ view: 'api' }); useVector.setState({ dialog: { kind: 'provider' } }) }} className="no-drag rounded-2xl border border-line bg-card p-4 text-left transition-colors hover:bg-hover"><span className="block text-[14.5px] font-semibold">Use an API key</span><span className="mt-0.5 block text-[13px] text-muted">OpenAI, Claude, Gemini, Grok, OpenRouter and others. You pay the provider for what you use.</span></button>
          <button onClick={() => { setUi({ view: 'local' }); useVector.setState({ localTab: 'find' }) }} className="no-drag rounded-2xl border border-line bg-card p-4 text-left transition-colors hover:bg-hover"><span className="block text-[14.5px] font-semibold">Run a model on this computer</span><span className="mt-0.5 block text-[13px] text-muted">Free and private. The app downloads and starts everything for you.</span></button>
        </div>
      )}
    </div>
  )
}

export function VectorChatView() {
  const chat = useVector((s) => s.chat)
  const busy = useVector((s) => !!s.chat && s.running.includes(s.chat.id))
  const dialog = useVector((s) => s.dialog)
  const [over, setOver] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  useEffect(() => { stick.current = true }, [chat?.id])
  useLayoutEffect(() => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight }, [chat])
  const messages = chat?.messages ?? []
  const last = messages.length - 1
  return (
    <div className="relative flex h-full flex-col" onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }}
      onDrop={(e) => { e.preventDefault(); setOver(false); void attach(e.dataTransfer.files) }}>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto" onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }}>
        {messages.length === 0 ? <Empty /> : (
          <div className="chat-flow mx-auto max-w-(--chat-w) px-6 pb-10 pt-6" aria-live="off">
            {messages.map((m, i) => (m.role === 'user' ? <Mine key={m.id} m={m} busy={busy} /> : <Answer key={m.id} m={m} busy={busy} onAgain={i === last && messages[i - 1]?.role === 'user' ? again : undefined} />))}
          </div>
        )}
      </div>
      <Composer />
      {over && <div className="pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-bg/90 text-[15px] font-medium">Drop pictures, PDFs or text files here</div>}
      {dialog?.kind === 'options' && <OptionsDialog />}
      {dialog?.kind === 'versions' && <VersionsDialog />}
    </div>
  )
}

/** Ask the last question once more. The earlier answer stays under "Earlier versions". */
const again = () => { const q = useVector.getState().chat?.messages.at(-2); if (q) void sendChat({ text: q.text, replaceFrom: q.id }) }

async function attach(list: Iterable<File>) {
  const key = useVector.getState().chat?.id ?? 'new'
  const add = await readFiles(list)
  const have = useVector.getState().drafts[key]?.files ?? []
  if (have.length + add.length > 10) useStore.getState().toast('You can attach up to 10 files to one message.', 'warn')
  if (add.length) setDraft({ files: [...have, ...add].slice(0, 10) }, key)
}

function Composer() {
  const chat = useVector((s) => s.chat)
  const ref = useVector(useShallow(chatModel))
  const profiles = useVector((s) => s.profiles)
  const options = useVector((s) => s.chat ?? s.options)
  const running = useVector((s) => !!s.chat && s.running.includes(s.chat.id))
  const draft = useDraft()
  const [sending, setSending] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const hit = findModel(profiles, ref)
  useLayoutEffect(() => { const el = area.current; if (el) { el.style.height = '0px'; el.style.height = `${Math.min(el.scrollHeight, 220)}px` } }, [draft.text, chat?.id])
  useEffect(() => { area.current?.focus() }, [chat?.id])

  const send = async () => {
    if (sending || running || (!draft.text.trim() && !draft.files.length && !draft.editing)) return
    const key = chat?.id ?? 'new'
    setSending(true)
    try { if (await sendChat({ text: draft.text, files: draft.files, replaceFrom: draft.editing })) setDraft({ text: '', files: [], editing: undefined }, key) } // on failure the message stays in the box
    finally { setSending(false) }
  }
  const custom = !!options.instructions || options.temperature !== undefined || options.topP !== undefined || !!options.maxOutput || options.contextTurns < 1000
  return (
    <div className="mx-auto w-full max-w-(--chat-w) px-6 pb-5">
      <div className="rounded-[calc(22px*var(--round))] border border-line bg-card p-2.5 shadow-sm transition-shadow focus-within:shadow-md">
        {draft.editing && <div className="mb-1 flex items-center gap-2 px-3 text-[12px] text-muted"><Pencil size={12} /> Editing an earlier message. What came after it moves to “Earlier versions”.<button onClick={() => setDraft({ text: '', editing: undefined })} className="ml-auto underline underline-offset-2 hover:text-ink">Cancel</button></div>}
        {draft.files.length > 0 && (
          <div className="mb-1.5 flex flex-wrap gap-1.5 px-1.5 pt-1">
            {draft.files.map((f, i) => (
              <span key={i} className="flex max-w-[220px] items-center gap-1.5 rounded-lg border border-line bg-soft py-1 pl-1.5 pr-1 text-[12px]">
                {IMAGE_TYPES.includes(f.type) ? <img src={`data:${f.type};base64,${f.data}`} alt="" className="h-6 w-6 rounded object-cover" /> : <FileText size={14} className="text-muted" />}
                <span className="truncate">{f.name}</span>
                <button aria-label={`Remove ${f.name}`} onClick={() => setDraft({ files: draft.files.filter((_, k) => k !== i) })} className="rounded p-0.5 text-muted hover:text-ink"><X size={13} /></button>
              </span>
            ))}
          </div>
        )}
        <div className="flex items-end gap-2">
          <textarea id="vector-input" ref={area} rows={1} value={draft.text} aria-label="Message" onChange={(e) => setDraft({ text: e.target.value })} placeholder={hit ? `Message ${hit.model.name}` : 'Choose a model to start'}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } else if (e.key === 'Escape' && draft.editing) setDraft({ text: '', editing: undefined }) }}
            onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); void attach(e.clipboardData.files) } }}
            style={{ outline: 'none' }} className="selectable block max-h-[220px] min-h-[44px] min-w-0 flex-1 resize-none bg-transparent px-3 py-[10px] text-[15px] outline-none placeholder:text-muted" />
          {running && chat ? (
            <button aria-label="Stop" title="Stop" onClick={() => void attempt(call('chat.stop', chat.id))} className="no-drag flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-danger text-white hover:brightness-110"><Square size={15} fill="currentColor" /></button>
          ) : (
            <button aria-label="Send" title="Send (Enter)" disabled={sending || !hit || (!draft.text.trim() && !draft.files.length && !draft.editing)} onClick={() => void send()} className="no-drag flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg transition-opacity hover:bg-accent-hover disabled:opacity-40">{sending ? <LoaderCircle size={18} className="spin" /> : <ArrowUp size={20} />}</button>
          )}
        </div>
        <div className="mt-1.5 flex items-center gap-1.5 whitespace-nowrap px-1.5 text-[12px] text-muted">
          <input ref={picker} type="file" multiple hidden accept="image/png,image/jpeg,image/webp,image/gif,application/pdf,text/*,.md,.csv,.json,.log,.py,.js,.ts,.tsx,.html,.css,.yml,.yaml,.toml,.ini,.xml,.sql,.sh,.ps1,.c,.cpp,.h,.java,.go,.rs,.rb,.php" onChange={(e) => { const files = [...e.target.files ?? []]; e.target.value = ''; void attach(files) }} />
          <button disabled={!!draft.editing} onClick={() => picker.current?.click()} className="no-drag flex items-center gap-1.5 rounded-full px-2.5 py-1 transition-colors hover:bg-hover disabled:opacity-40"><Paperclip size={14} /> Attach</button>
          <button onClick={() => useVector.setState({ dialog: { kind: 'options' } })} className={cx('no-drag flex items-center gap-1.5 rounded-full px-2.5 py-1 transition-colors hover:bg-hover', custom && 'bg-accent/15 text-accent')}><SlidersHorizontal size={14} /> Options</button>
          <span className="ml-auto" />
          <Meter />
          <ModelPicker value={ref} onPick={(r) => r && void setOptions({ model: r })} />
        </div>
      </div>
    </div>
  )
}

/** Tokens and cost of this chat, and how full the model's memory is. */
function Meter() {
  const chat = useVector((s) => s.chat)
  const window = useVector((s) => findModel(s.profiles, chatModel(s))?.model.context)
  const sum = useMemo(() => {
    const all = (chat?.messages ?? []).flatMap((m) => (m.usage ? [m.usage] : []))
    return { tokens: all.reduce((n, u) => n + (u.input ?? 0) + (u.output ?? 0), 0), cost: all.reduce((n, u) => n + (u.cost ?? 0), 0), unknown: all.some((u) => u.cost === undefined), last: all.at(-1) }
  }, [chat])
  if (!sum.tokens) return null
  const used = (sum.last?.input ?? 0) + (sum.last?.output ?? 0)
  const pct = window ? Math.min(100, Math.round((used * 100) / window)) : undefined
  return (
    <span title={`${sum.tokens.toLocaleString()} tokens used in this chat so far.${sum.cost ? ` About ${money(sum.cost)}.` : ''}${sum.unknown ? ' Some answers have no known price.' : ''}${pct === undefined ? '' : ` The latest exchange filled ${pct}% of what the model can read at once.`}`} className={cx('mr-1 truncate tabular-nums', pct !== undefined && pct >= 90 && 'text-warn')}>
      {[pct !== undefined && `Context ${pct}%`, sum.cost ? money(sum.cost) : `${tokens(sum.tokens)} tokens`].filter(Boolean).join(' · ')}
    </span>
  )
}


function OptionsDialog() {
  const start = useVector.getState().chat ?? useVector.getState().options
  const kind = useVector((s) => findModel(s.profiles, chatModel(s))?.profile.kind)
  const isNew = !useVector.getState().chat
  const text = (n?: number) => (n === undefined ? '' : String(n))
  const [f, setF] = useState({ instructions: start.instructions, turns: start.contextTurns >= 1000 ? '' : String(start.contextTurns), temperature: text(start.temperature), topP: text(start.topP), maxOutput: text(start.maxOutput) })
  const close = () => useVector.setState({ dialog: null })
  const save = async () => {
    const o: ChatOptions = { instructions: f.instructions.trim(), contextTurns: optional(f.turns) ?? 1000, temperature: optional(f.temperature), topP: optional(f.topP), maxOutput: optional(f.maxOutput) }
    const bad = [o.contextTurns, o.temperature, o.topP, o.maxOutput].some((n) => n !== undefined && !Number.isFinite(n))
    if (bad) return useStore.getState().toast('Use numbers only.', 'warn')
    await setOptions(o)
    close()
  }
  const field = (key: 'turns' | 'temperature' | 'topP' | 'maxOutput', title: string, hint: string, placeholder: string) => (
    <label className="block text-[13px] font-medium">{title}<input inputMode="decimal" value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} placeholder={placeholder} className={input} /><span className="mt-1 block text-[12px] font-normal text-muted">{hint}</span></label>
  )
  return (
    <Modal title="Chat options" onClose={close} width="max-w-[580px]">
      <div className="space-y-4 overflow-y-auto p-5">
        <label className="block text-[13px] font-medium">Instructions for the model
          <textarea autoFocus rows={5} value={f.instructions} onChange={(e) => setF({ ...f, instructions: e.target.value })} placeholder="e.g. You are a patient maths tutor. Explain one step at a time." className="selectable mt-1 w-full resize-y rounded-xl border border-line bg-card px-3 py-2 text-[14px] font-normal outline-none focus:border-accent" />
          <span className="mt-1 block text-[12px] font-normal text-muted">It follows these in every answer of {isNew ? 'your next new chat' : 'this chat'}.</span>
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          {field('turns', 'Messages to remember', 'How many of your messages, with their answers, are sent each time. Fewer costs less.', 'As many as fit')}
          {field('maxOutput', 'Longest answer', 'In tokens. A token is about three quarters of a word.', 'Model’s own limit')}
          {kind !== 'anthropic' && field('temperature', 'Creativity', '0 is predictable, 1 is lively, 2 is wild. Some models only accept their own setting.', 'Model’s own setting')}
          {kind !== 'anthropic' && field('topP', 'Top-p', 'From 0.01 to 1. Limits how unusual word choices get.', 'Model’s own setting')}
        </div>
        {kind === 'anthropic' && <p className="text-[12.5px] text-muted">Claude models decide creativity themselves, so there is nothing to set for that here.</p>}
      </div>
      <div className="flex justify-end gap-2 border-t border-line px-5 py-3"><Button onClick={close}>Cancel</Button><Button variant="primary" onClick={() => void save()}>Save</Button></div>
    </Modal>
  )
}

function VersionsDialog() {
  const revisions = useVector((s) => s.chat?.revisions) ?? []
  const [at, setAt] = useState(0)
  const list = [...revisions].reverse()
  const close = () => useVector.setState({ dialog: null })
  return (
    <Modal title="Earlier versions" onClose={close} width="max-w-[760px]">
      <div className="flex min-h-0 flex-1">
        <div className="w-[190px] shrink-0 space-y-0.5 overflow-y-auto border-r border-line p-2">
          {list.map((r, i) => <button key={r.savedAt} onClick={() => setAt(i)} aria-pressed={i === at} className={cx('w-full rounded-xl px-3 py-2 text-left text-[13px] hover:bg-hover', i === at && 'bg-hover font-medium')}>{new Date(r.savedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</button>)}
        </div>
        <div className="min-w-0 flex-1 space-y-4 overflow-y-auto p-5">
          {list[at]?.messages.map((m) => <div key={m.id}><div className="mb-0.5 text-[11.5px] font-medium text-muted">{m.role === 'user' ? 'You' : m.model?.modelId ?? 'Answer'}</div>{m.role === 'user' ? <div className="selectable whitespace-pre-wrap text-[14px]">{m.text}</div> : <Markdown text={m.text || '(no answer)'} highlight />}</div>)}
        </div>
      </div>
    </Modal>
  )
}

/** Buttons in the window's header while a chat is open. */
export function ChatHeaderButtons() {
  const versions = useVector((s) => s.chat?.revisions.length ?? 0)
  return versions > 0 ? <IconButton label="Earlier versions" onClick={() => useVector.setState({ dialog: { kind: 'versions' } })}><History size={18} /></IconButton> : null
}
export function chatMarkdown(): { title: string; text: string } | undefined {
  const { chat, profiles } = useVector.getState()
  if (!chat) return undefined
  const lines = [`# ${chat.title}`, '', ...(chat.instructions ? [`_Instructions: ${chat.instructions}_`, ''] : [])]
  for (const m of chat.messages) {
    lines.push(`**${m.role === 'user' ? 'You' : findModel(profiles, m.model)?.model.name ?? m.model?.modelId ?? 'Answer'}:**`, '')
    if (m.attachments.length) lines.push(`_Attached: ${m.attachments.map((f) => f.name).join(', ')}_`, '')
    lines.push(m.text, '')
  }
  return { title: chat.title, text: lines.join('\n') }
}
