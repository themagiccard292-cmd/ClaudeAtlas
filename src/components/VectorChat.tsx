import { Ellipsis, FilePlus, Pencil, Plus, RotateCcw, Search, Send, Square, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { VectorAttachment, VectorChat as Chat, VectorChatSummary, VectorMessage } from '../../electron/vectorTypes'
import { describeError, modelKey, parseModel, useVector, vector } from '../lib/vector'
import { useStore } from '../store'
import { Markdown } from './Markdown'
import { Button, IconButton, Modal, VectorMark, cx } from './ui'

const field = 'selectable rounded-xl border border-line bg-card px-3 py-2 text-[13px] outline-none focus:border-accent'

export function VectorChatSidebar() {
  const active = useVector((s) => s.chat?.id)
  const listVersion = useVector((s) => s.listVersion)
  const [query, setQuery] = useState('')
  const [chats, setChats] = useState<VectorChatSummary[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    const timer = setTimeout(() => void vector<VectorChatSummary[]>('chats', query).then((list) => {
      if (current) { setChats(list); setError('') }
    }).catch((reason: unknown) => { if (current) setError(describeError(reason)) }), query ? 180 : 0)
    return () => { current = false; clearTimeout(timer) }
  }, [query, listVersion])
  return (
    <div className="flex min-h-0 flex-1 flex-col px-3">
      <button onClick={() => useVector.getState().newChat()} className="no-drag flex items-center gap-2.5 rounded-xl px-3 py-2 text-[14px] font-medium text-accent hover:bg-hover"><Plus size={17} /> New chat</button>
      <label className="mx-1 my-2 flex items-center gap-2 rounded-xl border border-line bg-card px-2.5 py-1.5 text-[13px]">
        <Search size={14} className="text-muted" />
        <input id="chat-search" className="selectable min-w-0 flex-1 bg-transparent outline-none" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search conversations" aria-label="Search conversations" />
      </label>
      <div className="px-3 py-1 text-[11.5px] font-semibold uppercase tracking-wide text-muted">{query ? 'Results' : 'Recents'}</div>
      {error && <p role="alert" className="px-3 text-[13px] text-danger">{error}</p>}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {chats.length === 0 && !error && <p className="px-3 py-1 text-[12.5px] text-muted">{query ? 'No matching conversations.' : 'Your conversations will appear here.'}</p>}
        {chats.map((chat) => (
          <button key={chat.id} aria-current={chat.id === active ? 'true' : undefined} title={chat.title}
            className={cx('block w-full truncate rounded-xl px-3 py-2 text-left text-[13.5px] hover:bg-hover', chat.id === active && 'bg-hover')}
            onClick={() => void useVector.getState().open(chat.id).catch((reason: unknown) => setError(describeError(reason)))}>
            {chat.title}
          </button>
        ))}
      </div>
    </div>
  )
}

async function readFiles(fileList: File[]): Promise<VectorAttachment[]> {
  return Promise.all(fileList.map(async (file) => {
    const image = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)
    if (file.size > (image ? 5 * 1024 * 1024 : 512 * 1024) || file.size === 0) throw new Error('Attach an image up to 5 MB or a nonempty text file up to 512 KB.')
    if (!image && !file.type.startsWith('text/') && !/\.(txt|md|csv|json|xml|ya?ml|log|py|js|ts|html|css)$/i.test(file.name)) throw new Error('Choose a text file or a supported image.')
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
      reader.onerror = () => reject(new Error('The attachment could not be read.'))
      reader.readAsDataURL(file)
    })
    return { name: file.name, type: image ? file.type : 'text/plain', data }
  }))
}

function Transcript({ messages, busy, onRevise }: { messages: VectorMessage[]; busy?: boolean; onRevise?: (message: VectorMessage, edit: boolean) => void }) {
  return messages.map((message) => (
    <article key={message.id} className="min-w-0 rounded-xl border border-line bg-card p-4">
      <div className="mb-2 flex items-center gap-2 text-[12px] font-semibold text-muted">
        <span className="flex-1">{message.role === 'user' ? 'You' : message.model?.modelId ?? 'Assistant'}</span>
        {message.role === 'user' && onRevise && (
          <>
            <IconButton label="Edit message" disabled={busy} onClick={() => onRevise(message, true)}><Pencil size={14} /></IconButton>
            <IconButton label="Regenerate response" disabled={busy} onClick={() => onRevise(message, false)}><RotateCcw size={14} /></IconButton>
          </>
        )}
      </div>
      {message.attachments.length > 0 && <p className="mb-2 break-all text-[12px] text-muted">{message.attachments.map((item) => item.name).join(', ')}</p>}
      {message.text ? <Markdown text={message.text} streaming={message.status === 'generating'} /> : message.status === 'generating' && <p className="text-sm text-muted">Waiting for the model…</p>}
      {message.error && <p role="alert" className="mt-2 text-[13px] text-danger">{message.error}</p>}
      {(message.status === 'stopped' || message.status === 'interrupted') && <p className="mt-2 text-[12px] text-muted">{message.status === 'stopped' ? 'Stopped' : 'Interrupted'}</p>}
      {message.usage && (message.usage.input !== undefined || message.usage.output !== undefined || message.usage.cost !== undefined) && (
        <p className="mt-2 text-[12px] text-muted">
          {message.usage.input !== undefined && `${message.usage.input} input tokens · `}
          {message.usage.output !== undefined && `${message.usage.output} output tokens`}
          {message.usage.cost !== undefined && ` · ${message.usage.estimated ? 'Est. ' : ''}$${message.usage.cost.toFixed(6)}`}
          {message.usage.tokensPerSecond !== undefined && ` · ${message.usage.tokensPerSecond.toFixed(1)} tokens/s`}
          {message.usage.promptSeconds !== undefined && ` · ${message.usage.promptSeconds.toFixed(2)} s prompt`}
        </p>
      )}
    </article>
  ))
}

export function VectorChatView() {
  const chat = useVector((s) => s.chat)
  const defaultModel = useVector((s) => s.defaultModel)
  const profiles = useVector((s) => s.profiles)
  const setUi = useStore((s) => s.setUi)
  const [choice, setChoice] = useState('')
  const [draft, setDraft] = useState('')
  const [instructions, setInstructions] = useState('')
  const [contextTurns, setContextTurns] = useState(12)
  const [temperature, setTemperature] = useState<number>()
  const [maxOutput, setMaxOutput] = useState<number>()
  const [attachments, setAttachments] = useState<VectorAttachment[]>([])
  const [edit, setEdit] = useState<VectorMessage>()
  const [options, setOptions] = useState(false)
  const [revisions, setRevisions] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const model = parseModel(choice)
  const available = profiles.flatMap((profile) => profile.models.map((item) => ({ ...item, provider: profile.name,
    key: modelKey({ providerId: profile.id, modelId: item.id }) })))
  const selected = available.find((item) => item.key === choice)
  const busy = sending || chat?.messages.some((message) => message.status === 'generating')
  const messageCount = chat?.messages.length ?? 0

  useEffect(() => { void useVector.getState().refresh().catch((reason: unknown) => setError(describeError(reason))) }, [])
  useEffect(() => {
    const initial = chat?.model ?? defaultModel
    setChoice(initial ? modelKey(initial) : '')
    setInstructions(chat?.instructions ?? '')
    setContextTurns(chat?.contextTurns ?? 12)
    setTemperature(chat?.temperature)
    setMaxOutput(chat?.maxOutput)
    setEdit(undefined)
    setDraft('')
    setAttachments([])
  }, [chat?.id, defaultModel?.providerId, defaultModel?.modelId])
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [messageCount])

  async function submit(text: string, replaceFrom?: string) {
    if (!model || !selected || busy || (!text.trim() && !attachments.length && !replaceFrom)) return
    const selection = useVector.getState().selection
    setSending(true)
    setError('')
    try {
      const next = await vector<Chat>('chat.start', { chatId: chat?.id, model, instructions, contextTurns, temperature, maxOutput, text, replaceFrom, attachments })
      useVector.getState().accept(next, selection)
      // A very short local response may finish before the invoke reply reaches the renderer.
      void vector<Chat | undefined>('chat', next.id).then((latest) => {
        if (latest && useVector.getState().chat?.id === latest.id &&
          !latest.messages.some((message) => message.status === 'generating')) useVector.getState().accept(latest, selection)
      }).catch(() => undefined)
      setDraft('')
      setEdit(undefined)
      setAttachments([])
    } catch (reason) { setError(describeError(reason)) }
    finally { setSending(false) }
  }

  function onSubmit(event: FormEvent) { event.preventDefault(); void submit(draft, edit?.id) }
  function revise(message: VectorMessage, editing: boolean) {
    if (editing) { setEdit(message); setDraft(message.text); setAttachments([]) }
    else void submit(message.text, message.id)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {chat && (
        <div className="mx-auto flex w-full max-w-[850px] items-center gap-2 px-6">
          <span className="flex-1 truncate text-sm font-medium">{chat.title}</span>
          <IconButton label="Conversation options" onClick={() => setOptions(true)}><Ellipsis size={18} /></IconButton>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {chat?.messages.length ? (
          <div className="chat-flow mx-auto max-w-[850px] px-6 pb-4 pt-3">
            <Transcript messages={chat.messages} busy={busy} onRevise={revise} />
            <div ref={end} />
          </div>
        ) : (
          <div className="flex h-full min-h-[180px] flex-col items-center justify-center px-6 text-center">
            <VectorMark size={46} />
            <h1 className="mt-5 font-serif text-[34px] font-medium">New conversation</h1>
            {available.length ? <p className="text-[14px] text-muted">Choose a model to get started.</p> :
              <Button className="mt-3" onClick={() => setUi({ view: 'providers' })}>Set up a provider</Button>}
          </div>
        )}
      </div>
      <form onSubmit={onSubmit} className="mx-auto mb-5 w-[calc(100%-32px)] max-w-[750px] shrink-0 rounded-[18px] border border-line bg-card p-3 shadow-sm">
        {error && <p className="mb-2 px-1 text-[13px] text-danger" role="alert">{error}</p>}
        {edit && <div className="flex items-center gap-2 px-1 text-[12px] text-muted">Editing message <IconButton label="Cancel edit" onClick={() => { setEdit(undefined); setDraft('') }} type="button"><X size={13} /></IconButton></div>}
        {attachments.length > 0 && <div className="flex flex-wrap gap-1">{attachments.map((file, index) =>
          <Button type="button" size="sm" key={index} onClick={() => setAttachments((items) => items.filter((_, i) => i !== index))} aria-label={`Remove ${file.name}`}>{file.name}<X size={12} /></Button>)}</div>}
        <div className="flex items-start gap-2">
          <textarea className="selectable min-h-[42px] flex-1 resize-y rounded-xl bg-card px-2 py-2 outline-none" rows={2}
            placeholder="Message DZA Vector" aria-label="Message DZA Vector" value={draft} maxLength={120000}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(draft, edit?.id) } }} />
          {busy && chat ? <IconButton label="Stop generation" type="button" onClick={() => {
            const selection = useVector.getState().selection
            void vector<Chat>('chat.stop', chat.id).then((next) => useVector.getState().accept(next, selection))
              .catch((reason: unknown) => setError(describeError(reason)))
          }}><Square size={17} /></IconButton> :
            <Button variant="primary" type="submit" aria-label="Send message" disabled={busy || !selected || (!draft.trim() && !attachments.length && !edit)}><Send size={17} /></Button>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select value={choice} className={field + ' max-w-[min(330px,100%)]'} aria-label="Model" onChange={(e) => setChoice(e.target.value)}>
            <option value="">Select a model</option>
            {available.map((item) => <option key={item.key} value={item.key}>{item.provider} · {item.name}</option>)}
          </select>
          <input type="file" hidden ref={fileInput} multiple onChange={(event) => {
            const list = [...(event.target.files ?? [])]
            event.target.value = ''
            if (list.length + attachments.length > 3) return setError('Attach up to three files per message.')
            void readFiles(list).then((items) => {
              if (!selected?.images && items.some((item) => item.type.startsWith('image/'))) throw new Error('Select an image-capable model to attach images.')
              setAttachments((old) => [...old, ...items].slice(0, 3))
              setError('')
            }).catch((reason: unknown) => setError(describeError(reason)))
          }} />
          <IconButton type="button" label="Attach files" disabled={!selected || !!edit || busy} onClick={() => fileInput.current?.click()}><FilePlus size={17} /></IconButton>
          <Button type="button" variant="ghost" size="sm" onClick={() => setOptions(true)}>Context</Button>
          {selected?.context !== undefined && <span className="text-[12px] text-muted">{selected.context.toLocaleString()} token window</span>}
        </div>
      </form>
      {options && (
        <Modal title="Conversation context" onClose={() => setOptions(false)}>
          <div className="space-y-3 p-5">
            <label className="block text-[13px]">System instructions
              <textarea aria-label="System instructions" maxLength={12000} rows={4} className={field + ' mt-1 block w-full'}
                value={instructions} onChange={(e) => setInstructions(e.target.value)} />
            </label>
            <label className="flex items-center gap-2 text-[13px]">Recent turns to include
              <input type="number" min={1} max={50} className={field + ' w-20'} value={contextTurns} onChange={(e) => setContextTurns(Number(e.target.value))} />
            </label>
            <label className="flex items-center gap-2 text-[13px]">Temperature
              <input type="number" min={0} max={2} step={0.1} className={field + ' w-28'} placeholder="Default"
                value={temperature ?? ''} onChange={(e) => setTemperature(e.target.value === '' ? undefined : Number(e.target.value))} />
            </label>
            <label className="flex items-center gap-2 text-[13px]">Maximum output tokens
              <input type="number" min={1} max={32768} className={field + ' w-28'} placeholder="Default"
                value={maxOutput ?? ''} onChange={(e) => setMaxOutput(e.target.value === '' ? undefined : Number(e.target.value))} />
            </label>
            {chat && <div className="flex flex-wrap gap-2">
              {chat.revisions.length > 0 && <Button onClick={() => { setOptions(false); setRevisions(true) }}>Revision history</Button>}
              <Button variant="danger" disabled={busy} onClick={() => {
                if (!window.confirm('Delete this conversation and its revisions?')) return
                void vector('chat.delete', chat.id).then(() => {
                  useVector.setState((s) => ({ chat: undefined, listVersion: s.listVersion + 1, selection: s.selection + 1 }))
                  setOptions(false)
                }).catch((reason: unknown) => setError(describeError(reason)))
              }}><Trash2 size={14} /> Delete conversation</Button>
            </div>}
            <Button variant="primary" onClick={() => setOptions(false)}>Done</Button>
          </div>
        </Modal>
      )}
      {revisions && chat && <Modal title="Revision history" onClose={() => setRevisions(false)}>
        <div className="max-h-[65vh] space-y-4 overflow-y-auto p-5">
          {chat.revisions.map((revision, index) => <details key={index}><summary>{new Date(revision.savedAt).toLocaleString()}</summary>
            <div className="chat-flow mt-2"><Transcript messages={revision.messages} /></div></details>)}
        </div>
      </Modal>}
    </div>
  )
}
