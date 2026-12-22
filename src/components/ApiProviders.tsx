import { ExternalLink, KeyRound, LoaderCircle, Pencil, Plug, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { PROVIDERS, type EditableKind, type ProviderProfile, type Section, type UsageRow, type VectorModel } from '../../electron/vector/types'
import { attempt, call, canUseTools, money, optional, perMillion, refreshProviders, tokens, useVector } from '../lib/vector'
import { useStore } from '../store'
import { confirmThen } from './Confirm'
import { ModelPicker } from './ModelPicker'
import { Badge, Button, IconButton, Modal, Toggle, cx, input } from './ui'

const say = (text: string) => useStore.getState().toast(text)
const isLocal = (p: ProviderProfile) => p.kind === 'llama' || p.kind === 'ollama'
export const kindLabel = (p: ProviderProfile) => (p.kind === 'llama' ? 'Local models' : PROVIDERS[p.kind].label)
const openAdd = () => useVector.setState({ dialog: { kind: 'provider' } })

export function ApiProviders() {
  const id = useVector((s) => s.providerId)
  const profile = useVector((s) => s.profiles.find((p) => p.id === id && p.kind !== 'llama'))
  const dialog = useVector((s) => s.dialog)
  return (
    <>
      {profile ? <Detail key={profile.id} p={profile} /> : <Overview />}
      {dialog?.kind === 'provider' && <ProviderDialog key={dialog.id ?? 'new'} id={dialog.id} />}
      {dialog?.kind === 'model' && <ModelDialog key={dialog.model?.id ?? 'new'} id={dialog.id} model={dialog.model} />}
    </>
  )
}

function Overview() {
  const profiles = useVector((s) => s.profiles).filter((p) => p.kind !== 'llama')
  const month = useVector((s) => s.month)
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[980px] px-6 pb-10 pt-6">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="font-serif text-[28px] font-medium leading-tight tracking-tight">API Providers</h1>
            <p className="text-[13.5px] text-muted">Connect AI companies and servers with your own keys. Keys are locked away by your computer’s own password store.</p>
          </div>
          {profiles.length > 0 && <Button variant="primary" onClick={openAdd}><Plus size={15} /> Add provider</Button>}
        </div>
        {profiles.length === 0 ? (
          <>
            <div className="mb-2 mt-6 text-[13px] text-muted">Choose one to start. You can add as many as you like.</div>
            <KindGrid onPick={(kind) => useVector.setState({ dialog: { kind: 'provider', id: `new:${kind}` } })} />
          </>
        ) : (
          <div className="mt-6 grid gap-4 md:grid-cols-2">
            {profiles.map((p) => {
              const spent = month.filter((r) => r.providerId === p.id)
              const cost = spent.reduce((n, r) => n + (r.cost ?? 0), 0)
              const locked = p.kind !== 'llama' && PROVIDERS[p.kind].key === 'required' && !p.keys.length
              return (
                <button key={p.id} onClick={() => useVector.setState({ providerId: p.id })} className="no-drag rounded-2xl border border-line bg-card p-4 text-left transition-shadow hover:shadow-md">
                  <span className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{p.name}</span>{locked ? <Badge tone="warn">Needs a key</Badge> : p.models.length === 0 ? <Badge tone="warn">No models yet</Badge> : <Badge>{p.models.length} model{p.models.length === 1 ? '' : 's'}</Badge>}</span>
                  <span className="mt-1 block truncate text-[12.5px] text-muted">{kindLabel(p) === p.name ? p.baseUrl : `${kindLabel(p)} · ${p.baseUrl}`}</span>
                  <span className="mt-2 block text-[12.5px] text-muted">{isLocal(p) ? 'Free' : spent.length ? `This month: about ${money(cost)}${spent.some((r) => r.unpriced) ? ' plus models without a known price' : ''}` : 'Not used this month'}</span>
                </button>
              )
            })}
          </div>
        )}
        <Defaults />
      </div>
    </div>
  )
}

function KindGrid({ onPick }: { onPick: (k: EditableKind) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {(Object.keys(PROVIDERS) as EditableKind[]).map((k) => (
        <button key={k} onClick={() => onPick(k)} className="no-drag rounded-2xl border border-line bg-card px-4 py-3 text-left transition-colors hover:bg-hover"><span className="block text-[14px] font-semibold">{PROVIDERS[k].label}</span><span className="block text-[12.5px] text-muted">{PROVIDERS[k].about}</span></button>
      ))}
    </div>
  )
}

/** The model each section starts with. */
export function Defaults() {
  const defaults = useVector((s) => s.defaults)
  const any = useVector((s) => s.profiles.some((p) => p.models.length))
  if (!any) return null
  const set = (section: Section) => (ref?: { providerId: string; modelId: string }) => void attempt(call('default.set', { section, ref }).then(refreshProviders))
  const row = (section: Section, title: string, hint: string, tools: boolean, empty: string) => (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-line px-4 py-3 first:border-t-0">
      <div className="min-w-[180px] flex-1"><div className="text-[13.5px] font-medium">{title}</div><div className="text-[12.5px] text-muted">{hint}</div></div>
      <div className="w-[300px] max-w-full"><ModelPicker field value={defaults[section]} tools={tools} empty={empty} label={`Default for ${title}`} onPick={set(section)} /></div>
    </div>
  )
  return (
    <section className="mt-8">
      <h2 className="mb-2 font-serif text-[19px] font-medium">Default models</h2>
      <div className="rounded-2xl border border-line bg-card">
        {row('chat', 'AI Chat', 'New chats start with this model.', false, 'The last one I used')}
        {row('agents', 'Agents', 'Suggested when you create an agent that runs on a model from here.', true, 'None')}
        {row('desktop', 'OS Agent', 'Used when you choose “Other” instead of Claude or ChatGPT.', true, 'None')}
      </div>
    </section>
  )
}

function Usage({ title, rows }: { title: string; rows: UsageRow[] }) {
  if (!rows.length) return null
  return (
    <div className="overflow-x-auto rounded-2xl border border-line bg-card">
      <table className="w-full text-[13px]">
        <thead><tr className="text-left text-[12px] text-muted"><th className="px-4 py-2 font-medium">{title}</th><th className="px-3 py-2 text-right font-medium">Requests</th><th className="px-3 py-2 text-right font-medium">Tokens in</th><th className="px-3 py-2 text-right font-medium">Tokens out</th><th className="px-4 py-2 text-right font-medium">Cost</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.modelId} className="border-t border-line tabular-nums"><td className="max-w-[260px] truncate px-4 py-2" title={r.modelId}>{r.modelId}</td><td className="px-3 py-2 text-right">{r.requests.toLocaleString()}</td><td className="px-3 py-2 text-right">{tokens(r.input)}</td><td className="px-3 py-2 text-right">{tokens(r.output)}</td>
            <td className="px-4 py-2 text-right" title={r.unpriced ? `${r.unpriced} request${r.unpriced === 1 ? ' has' : 's have'} no known price and ${r.unpriced === 1 ? 'isn’t' : 'aren’t'} counted here` : undefined}>{r.cost === null ? 'no price' : `${money(r.cost)}${r.unpriced ? ' +' : ''}`}</td></tr>
        ))}</tbody>
      </table>
    </div>
  )
}

function Detail({ p }: { p: ProviderProfile }) {
  const usage = useVector((s) => s.usage).filter((r) => r.providerId === p.id)
  const month = useVector((s) => s.month).filter((r) => r.providerId === p.id)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [adding, setAdding] = useState(false)
  const [q, setQ] = useState('')
  const meta = PROVIDERS[p.kind as EditableKind]
  const models = p.models.filter((m) => `${m.name} ${m.id}`.toLowerCase().includes(q.toLowerCase().trim()))
  const test = async () => {
    setBusy(true)
    setResult(null)
    try {
      const n = await call<number>('discover', p.id)
      setResult({ ok: true, text: n ? `Connected. ${n} model${n === 1 ? '' : 's'} found.` : 'Connected, but this service doesn’t list its models. Add the ones you use by hand below.' })
      await refreshProviders()
    } catch (e) { setResult({ ok: false, text: e instanceof Error ? e.message : String(e) }) } finally { setBusy(false) }
  }
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[860px] px-6 pb-10 pt-4">
        <button className="no-drag text-[13px] text-muted hover:text-ink" onClick={() => useVector.setState({ providerId: null })}>← All providers</button>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1"><h1 className="truncate font-serif text-[24px] font-medium leading-tight">{p.name}</h1><div className="selectable truncate text-[12.5px] text-muted">{kindLabel(p)} · {p.baseUrl}</div></div>
          <Button variant="primary" disabled={busy} onClick={() => void test()}>{busy ? <LoaderCircle size={15} className="spin" /> : <Plug size={15} />} Test connection</Button>
          <Button onClick={() => useVector.setState({ dialog: { kind: 'provider', id: p.id } })}><Pencil size={14} /> Edit</Button>
          <IconButton label="Remove provider" onClick={() => confirmThen({ title: `Remove ${p.name}?`, text: 'Its keys and model list are deleted from this computer. Chats stay, but need another model to continue. Agents that use it stop working until you choose another model.', action: 'Remove', run: () => void attempt(call('provider.delete', p.id).then(refreshProviders)).then(() => useVector.setState({ providerId: null })) })}><Trash2 size={16} /></IconButton>
        </div>
        {result && <div role="status" className={cx('selectable mt-3 rounded-xl px-3.5 py-2.5 text-[13px]', result.ok ? 'bg-ok/10 text-ok' : 'bg-danger/10 text-danger')}>{result.text}</div>}

        {meta.key !== 'none' && (
          <section className="mt-6">
            <div className="mb-2 flex items-center"><h2 className="flex-1 font-serif text-[19px] font-medium">Keys</h2><Button size="sm" onClick={() => setAdding(!adding)}><Plus size={14} /> Add key</Button></div>
            <div className="rounded-2xl border border-line bg-card">
              {p.keys.map((k) => (
                <div key={k.id} className="flex items-center gap-3 border-t border-line px-4 py-2.5 text-[13.5px] first:border-t-0">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3"><input type="radio" name={`key-${p.id}`} checked={p.keyId === k.id} onChange={() => void attempt(call('key.select', { id: p.id, keyId: k.id }).then(refreshProviders))} className="h-4 w-4 accent-[var(--c-accent)]" /><KeyRound size={15} className="text-muted" /><span className="truncate">{k.label}</span></label>
                  {p.keyId === k.id && <Badge tone="accent">In use</Badge>}{k.session && <Badge>Until you close the app</Badge>}
                  <IconButton label={`Delete ${k.label}`} onClick={() => confirmThen({ title: `Delete “${k.label}”?`, text: 'The key is erased from this computer. It keeps working elsewhere until you revoke it on the provider’s website.', action: 'Delete', run: () => void attempt(call('key.delete', { id: p.id, keyId: k.id }).then(refreshProviders)) })}><Trash2 size={15} /></IconButton>
                </div>
              ))}
              {!p.keys.length && !adding && <p className="px-4 py-3 text-[13px] text-muted">{meta.key === 'required' ? 'No key yet. This provider needs one.' : 'No key. Add one if the server asks for it.'}</p>}
              {adding && <div className={cx('p-4', p.keys.length > 0 && 'border-t border-line')}><KeyForm p={p} onDone={() => { setAdding(false); void test() }} /></div>}
            </div>
          </section>
        )}

        <section className="mt-6">
          <div className="mb-2 flex flex-wrap items-center gap-2"><h2 className="flex-1 font-serif text-[19px] font-medium">Models</h2>
            {p.models.length > 8 && <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search models" className="selectable h-8 w-[180px] rounded-xl border border-line bg-card px-3 text-[13px] outline-none focus:border-accent" />}
            <Button size="sm" disabled={busy} onClick={() => void test()}><RefreshCw size={13} className={busy ? 'spin' : ''} /> Find models</Button><Button size="sm" onClick={() => useVector.setState({ dialog: { kind: 'model', id: p.id } })}><Plus size={14} /> Add by hand</Button></div>
          <div className="max-h-[460px] overflow-y-auto rounded-2xl border border-line bg-card">
            {models.map((m) => (
              <div key={m.id} className="group flex items-center gap-3 border-t border-line px-4 py-2 first:border-t-0">
                <div className="min-w-0 flex-1"><div className="truncate text-[13.5px] font-medium">{m.name}</div><div className="selectable truncate text-[12px] text-muted">{[m.name !== m.id && m.id, m.context && `${tokens(m.context)} context`, isLocal(p) ? 'free' : m.inputPrice !== undefined && m.outputPrice !== undefined && `${perMillion(m.inputPrice)} in, ${perMillion(m.outputPrice)} out per million tokens`].filter(Boolean).join(' · ')}</div></div>
                {m.images && <Badge>Sees pictures</Badge>}{canUseTools(m) && <Badge>Uses tools</Badge>}
                <span className="flex opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                  <IconButton label={`Edit ${m.name}`} onClick={() => useVector.setState({ dialog: { kind: 'model', id: p.id, model: m } })}><Pencil size={14} /></IconButton>
                  <IconButton label={`Remove ${m.name} from the list`} onClick={() => void attempt(call('model.delete', { id: p.id, modelId: m.id }).then(refreshProviders))}><Trash2 size={14} /></IconButton>
                </span>
              </div>
            ))}
            {!models.length && <p className="px-4 py-3 text-[13px] text-muted">{p.models.length ? 'No model matches that.' : 'No models yet. Press “Find models” to get the list from the provider, or add one by hand.'}</p>}
          </div>
        </section>

        {usage.length > 0 && (
          <section className="mt-6 space-y-3">
            <h2 className="font-serif text-[19px] font-medium">Usage</h2>
            <Usage title="This month" rows={month} />
            <Usage title="All time" rows={usage} />
            {!isLocal(p) && <p className="text-[12.5px] text-muted">What this app used, as counted by the provider. Costs are estimates from list prices unless the provider reports them; the provider’s own bill is what counts.</p>}
          </section>
        )}
      </div>
    </div>
  )
}

function KeyFields({ kind, v, set }: { kind: EditableKind; v: KeyDraft; set: (p: Partial<KeyDraft>) => void }) {
  const meta = PROVIDERS[kind]
  return (
    <div className="space-y-3">
      <label className="block text-[13px] font-medium">API key{meta.key === 'optional' && <span className="font-normal text-muted"> (if the server needs one)</span>}
        <input type="password" autoComplete="off" spellCheck={false} value={v.value} onChange={(e) => set({ value: e.target.value })} placeholder="Paste the key here" className={input} />
      </label>
      {meta.keysAt && <button type="button" onClick={() => void attempt(call('provider.keys-page', kind))} className="no-drag flex items-center gap-1.5 text-[12.5px] text-accent underline underline-offset-2">Get a key from {meta.label} <ExternalLink size={12} /></button>}
      <div className="flex items-center justify-between gap-3 text-[13px]"><span>Remember this key<span className="block text-[12px] text-muted">{v.session ? 'It’s forgotten when you close the app.' : 'Locked with your computer’s own password store.'}</span></span><Toggle label="Remember this key" checked={!v.session} onChange={(on) => set({ session: !on })} /></div>
    </div>
  )
}
interface KeyDraft { value: string; label: string; session: boolean }
const NO_KEY: KeyDraft = { value: '', label: '', session: false }

function KeyForm({ p, onDone }: { p: ProviderProfile; onDone: () => void }) {
  const [v, setV] = useState(NO_KEY)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    const ok = await attempt(call('key.add', { id: p.id, ...v }).then(refreshProviders).then(() => true))
    setBusy(false)
    if (ok) onDone()
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save() }} className="space-y-3">
      <KeyFields kind={p.kind as EditableKind} v={v} set={(x) => setV({ ...v, ...x })} />
      <label className="block text-[13px] font-medium">Name <span className="font-normal text-muted">(so you can tell your keys apart)</span><input value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} placeholder={`Key ${p.keys.length + 1}`} className={input} /></label>
      <div className="flex justify-end"><Button type="submit" variant="primary" disabled={busy || !v.value.trim()}>Save key</Button></div>
    </form>
  )
}

/** Add: choose a company, paste a key, done. The connection is tried before the dialog closes. */
function ProviderDialog({ id }: { id?: string }) {
  const old = useVector.getState().profiles.find((p) => p.id === id)
  const [kind, setKind] = useState<EditableKind | null>((old?.kind as EditableKind) ?? (id?.startsWith('new:') ? id.slice(4) as EditableKind : null))
  const [name, setName] = useState(old?.name ?? '')
  const [url, setUrl] = useState(old?.baseUrl ?? '')
  const [key, setKey] = useState(NO_KEY)
  const [saved, setSaved] = useState<{ id: string; keyId?: string } | null>(old ? { id: old.id } : null) // kept between tries, so a wrong key never leaves a second provider behind
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle')
  const [error, setError] = useState('')
  const [advanced, setAdvanced] = useState(!!old)
  const close = () => useVector.setState({ dialog: null })
  const meta = kind && PROVIDERS[kind]
  const needsUrl = kind === 'compatible' || kind === 'ollama'
  const finish = (pid: string) => { close(); useVector.setState({ providerId: pid }) }
  const save = async () => {
    if (!kind || !meta) return
    setState('busy')
    setError('')
    let reached = false
    try {
      const p = await call<ProviderProfile>('provider.save', { id: saved?.id, name, kind, baseUrl: url.trim() || meta.baseUrl })
      let keyId = saved?.keyId
      setSaved({ id: p.id, keyId })
      if (!old && key.value.trim()) {
        if (keyId) await call('key.delete', { id: p.id, keyId }) // the one that didn't work a moment ago
        await call('key.add', { id: p.id, ...key })
        await refreshProviders()
        keyId = useVector.getState().profiles.find((x) => x.id === p.id)?.keyId
        setSaved({ id: p.id, keyId })
      }
      reached = true
      const n = !old || url.trim() !== old.baseUrl ? await call<number>('discover', p.id) : undefined
      await refreshProviders()
      if (n !== undefined) say(n ? `${p.name} is connected. ${n} ${n === 1 ? 'model' : 'models'} found.` : `${p.name} answered, but doesn’t list its models. Add the ones you use by hand.`)
      finish(p.id)
    } catch (e) {
      void refreshProviders().catch(() => undefined)
      setError(e instanceof Error ? e.message : String(e))
      setState(reached ? 'failed' : 'idle')
    }
  }
  if (!kind || !meta) return <Modal title="Add a provider" onClose={close} width="max-w-[620px]"><div className="overflow-y-auto p-5"><KindGrid onPick={(k) => { setKind(k); setUrl(PROVIDERS[k].baseUrl) }} /></div></Modal>
  return (
    <Modal title={old ? `Edit ${old.name}` : `Add ${meta.label}`} onClose={close} width="max-w-[520px]">
      <form onSubmit={(e) => { e.preventDefault(); void save() }}>
        <div className="space-y-4 p-5">
          {needsUrl && <Address url={url} setUrl={setUrl} kind={kind} />}
          {!old && meta.key !== 'none' && <KeyFields kind={kind} v={key} set={(x) => setKey({ ...key, ...x })} />}
          {advanced ? (
            <>
              <label className="block text-[13px] font-medium">Name<input value={name} onChange={(e) => setName(e.target.value)} placeholder={meta.label} className={input} /></label>
              {!needsUrl && <Address url={url} setUrl={setUrl} kind={kind} />}
              {old && url.trim() !== old.baseUrl && old.keys.length > 0 && <p className="text-[12.5px] text-warn">Keys belong to one address, so a key is never sent somewhere else. After changing the address you’ll need to add the key again.</p>}
            </>
          ) : <button type="button" onClick={() => setAdvanced(true)} className="no-drag text-[12.5px] text-muted underline underline-offset-2 hover:text-ink">Change name{needsUrl ? '' : ' or address'}</button>}
          {error && <div role="alert" className="selectable rounded-xl bg-danger/10 px-3.5 py-2.5 text-[13px] text-danger">{error}</div>}
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
          {state === 'failed' && saved ? <Button type="button" onClick={() => finish(saved.id)}>Keep it anyway</Button> : <Button type="button" onClick={close}>Cancel</Button>}
          <Button type="submit" variant="primary" disabled={state === 'busy' || (kind === 'compatible' && !url.trim()) || (!old && meta.key === 'required' && !key.value.trim())}>{state === 'busy' && <LoaderCircle size={15} className="spin" />}{state === 'failed' ? 'Try again' : old ? 'Save' : 'Connect'}</Button>
        </div>
      </form>
    </Modal>
  )
}
function Address({ url, setUrl, kind }: { url: string; setUrl: (v: string) => void; kind: EditableKind }) {
  return <label className="block text-[13px] font-medium">Address<input value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} placeholder={PROVIDERS[kind].baseUrl || 'https://example.com/v1'} className={cx(input, 'font-mono text-[13px]')} />{kind === 'compatible' && <span className="mt-1 block text-[12px] font-normal text-muted">The base URL from the service’s instructions. It usually ends in /v1. Servers on your own computer or network can use http.</span>}</label>
}

function ModelDialog({ id, model }: { id: string; model?: VectorModel }) {
  const provider = useVector((s) => s.profiles.find((p) => p.id === id))
  const per = (n?: number) => (n === undefined ? '' : String(Number((n * 1e6).toPrecision(6))))
  const [f, setF] = useState({ id: model?.id ?? '', name: model?.name ?? '', context: String(model?.context ?? ''), max: String(model?.maxOutput ?? ''), input: per(model?.inputPrice), output: per(model?.outputPrice), images: model?.images ?? false, tools: model ? canUseTools(model) : true })
  const close = () => useVector.setState({ dialog: null })
  const save = async () => {
    const [context, maxOutput, i, o] = [optional(f.context), optional(f.max), optional(f.input), optional(f.output)]
    if ([context, maxOutput, i, o].some((n) => n !== undefined && !Number.isFinite(n))) return useStore.getState().toast('Use numbers only.', 'warn')
    const body = { id: f.id, name: f.name, images: f.images, tools: f.tools, context, maxOutput, inputPrice: i === undefined ? undefined : i / 1e6, outputPrice: o === undefined ? undefined : o / 1e6 }
    if (await attempt(call('model.save', { id, model: body }).then(refreshProviders).then(() => true))) close()
  }
  const text = (k: 'id' | 'name' | 'context' | 'max' | 'input' | 'output', title: string, placeholder: string, disabled = false) => <label className="block text-[13px] font-medium">{title}<input value={f[k]} disabled={disabled} spellCheck={false} onChange={(e) => setF({ ...f, [k]: e.target.value })} placeholder={placeholder} className={cx(input, disabled && 'opacity-60')} /></label>
  return (
    <Modal title={model ? `Edit ${model.name}` : 'Add a model'} onClose={close} width="max-w-[520px]">
      <form onSubmit={(e) => { e.preventDefault(); void save() }}>
        <div className="space-y-4 p-5">
          {text('id', 'Model ID', `Exactly as ${provider?.name ?? 'the provider'} writes it`, !!model)}
          {text('name', 'Name', 'Optional')}
          <div className="grid gap-4 sm:grid-cols-2">{text('context', 'Context size (tokens)', 'Optional')}{text('max', 'Longest answer (tokens)', 'Optional')}{text('input', 'Price in ($ per million tokens)', 'Optional')}{text('output', 'Price out ($ per million tokens)', 'Optional')}</div>
          <div className="flex items-center justify-between text-[13px]"><span>Can see pictures</span><Toggle label="Can see pictures" checked={f.images} onChange={(images) => setF({ ...f, images })} /></div>
          <div className="flex items-center justify-between text-[13px]"><span>Can use tools<span className="block text-[12px] text-muted">Agents and OS Agent only work with models that can.</span></span><Toggle label="Can use tools" checked={f.tools} onChange={(tools) => setF({ ...f, tools })} /></div>
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3"><Button type="button" onClick={close}>Cancel</Button><Button type="submit" variant="primary" disabled={!f.id.trim()}>Save</Button></div>
      </form>
    </Modal>
  )
}
