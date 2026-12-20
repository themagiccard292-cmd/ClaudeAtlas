import { KeyRound, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { PROVIDER_OPTIONS, type ProviderDraft, type ProviderProfile, type VectorModel } from '../../electron/vectorTypes'
import { describeError, modelKey, useVector, vector } from '../lib/vector'
import { Button, IconButton, Modal, Toggle, cx } from './ui'

const input = 'selectable mt-1 w-full rounded-xl border border-line bg-card px-3 py-2 text-[13px] outline-none focus:border-accent'
const initial: ProviderDraft = { name: '', kind: 'openai', baseUrl: PROVIDER_OPTIONS.openai.baseUrl }

export function ApiProviders() {
  const allProfiles = useVector((s) => s.profiles)
  const profiles = allProfiles.filter((item) => item.kind !== 'llama')
  const defaultModel = useVector((s) => s.defaultModel)
  const agentDefault = useVector((s) => s.agentDefault)
  const desktopDefault = useVector((s) => s.desktopDefault)
  const [selected, select] = useState('')
  const [draft, setDraft] = useState<ProviderDraft>()
  const [model, setModel] = useState<VectorModel>()
  const [keyOpen, setKeyOpen] = useState(false)
  const [keyLabel, setKeyLabel] = useState('')
  const [keyValue, setKeyValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const profile = profiles.find((item) => item.id === selected) ?? profiles[0]

  useEffect(() => { void useVector.getState().refresh().catch((reason: unknown) => setError(describeError(reason))) }, [])

  async function update(op: string, args: unknown, after?: (list: ProviderProfile[]) => void) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await vector<ProviderProfile[]>(op, args)
      useVector.getState().setProfiles(result)
      after?.(result)
    } catch (reason) { setError(describeError(reason)) }
    finally { setBusy(false) }
  }

  async function test() {
    if (!profile) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const count = await vector<number>('test', profile.id)
      setNotice(`Connection succeeded. ${count} models reported.`)
    } catch (reason) { setError(describeError(reason)) }
    finally { setBusy(false) }
  }

  function save(event: FormEvent) {
    event.preventDefault()
    if (!draft) return
    void update('profile.save', draft, (list) => { select(draft.id ?? list.at(-1)?.id ?? ''); setDraft(undefined) })
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-7">
      <div className="mx-auto max-w-[740px] space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h1 className="font-serif text-[28px] font-semibold">API Providers</h1>
          <Button variant="primary" onClick={() => setDraft(initial)}><Plus size={16} /> Add provider</Button>
        </div>
        {error && <p role="alert" className="rounded-xl bg-danger/10 p-2 text-[13px] text-danger">{error}</p>}
        {notice && <p role="status" className="rounded-xl bg-ok/10 p-2 text-[13px] text-ok">{notice}</p>}
        {profiles.length > 0 && (
          <div className="flex flex-wrap gap-2" aria-label="Providers">
            {profiles.map((item) => (
              <Button key={item.id} variant={item.id === profile?.id ? 'primary' : 'secondary'}
                aria-pressed={item.id === profile?.id} onClick={() => { select(item.id); setError(''); setNotice('') }}>
                {item.name}
              </Button>
            ))}
          </div>
        )}
        {!profile && <p className="text-sm text-muted">Add a provider to discover models or register a model ID.</p>}
        {profile && <>
          <section className="rounded-2xl border border-line bg-card p-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1">
                <h2 className="font-serif text-[21px] font-semibold">{profile.name}</h2>
                <div className="selectable break-all text-[12px] text-muted">{profile.baseUrl}</div>
              </div>
              <Button size="sm" disabled={busy} onClick={() => void test()}>Test connection</Button>
              <Button size="sm" onClick={() => { if (profile.kind !== 'llama') setDraft({ ...profile, kind: profile.kind }) }}>Edit</Button>
              <IconButton label="Delete provider" disabled={busy} onClick={() => {
                if (window.confirm(`Delete ${profile.name} and its saved API keys?`)) void update('profile.delete', profile.id,
                  () => { select(''); void useVector.getState().refresh().catch(() => undefined) })
              }}><Trash2 size={16} /></IconButton>
            </div>
          </section>
          {profile.kind !== 'ollama' && profile.baseUrl.startsWith('https:') && (
            <section className="rounded-2xl border border-line bg-card p-4">
              <div className="flex items-center gap-2">
                <h2 className="flex-1 text-[15px] font-semibold">API keys</h2>
                <Button size="sm" onClick={() => { setKeyOpen(true); setKeyLabel(''); setKeyValue(''); setError('') }}><KeyRound size={14} /> Add key</Button>
              </div>
              {profile.keys.length ? profile.keys.map((key) => (
                <div key={key.id} className="mt-2 flex items-center gap-2 rounded-xl bg-soft px-3 py-1.5 text-[13px]">
                  <span className="flex-1 break-all">{key.label}</span>
                  {key.id === profile.keyId ? <span className="text-[12px] text-muted">Active</span> :
                    <Button size="sm" disabled={busy} onClick={() => void update('key.select', { id: profile.id, keyId: key.id })}>Use key</Button>}
                  <IconButton label={`Remove key ${key.label}`} disabled={busy} onClick={() => {
                    if (window.confirm(`Remove the saved key “${key.label}”?`)) void update('key.delete', { id: profile.id, keyId: key.id })
                  }}><Trash2 size={14} /></IconButton>
                </div>
              )) : <p className="mt-2 text-[13px] text-muted">No keys saved for this endpoint.</p>}
            </section>
          )}
          <section className="rounded-2xl border border-line bg-card p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="flex-1 text-[15px] font-semibold">Models</h2>
              <Button size="sm" disabled={busy} onClick={() => void update('discover', profile.id, (list) => {
                setNotice(`${list.find((item) => item.id === profile.id)?.models.length ?? 0} models available.`)
              })}><RefreshCw size={14} /> Discover</Button>
              <Button size="sm" onClick={() => setModel({ id: '', name: '', images: false })}>Add model</Button>
            </div>
            <div className="mt-2 max-h-[440px] overflow-y-auto">
              {profile.models.map((item) => {
                const ref = { providerId: profile.id, modelId: item.id }
                const active = defaultModel && modelKey(defaultModel) === modelKey(ref)
                const agentActive = agentDefault && modelKey(agentDefault) === modelKey(ref)
                const desktopActive = desktopDefault && modelKey(desktopDefault) === modelKey(ref)
                return <div className="flex flex-wrap items-center gap-2 border-t border-line py-2" key={item.id}>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium" title={item.id}>{item.name}</div>
                    <div className="truncate text-[12px] text-muted">{item.id}{item.images ? ' · Image input' : ''}</div>
                  </div>
                  <Button size="sm" onClick={() => setModel(item)}>Edit</Button>
                  <Button size="sm" disabled={!!active || busy} onClick={() => void vector<typeof ref>('model.default', ref)
                    .then((next) => useVector.setState({ defaultModel: next })).catch((reason: unknown) => setError(describeError(reason)))}>
                    {active ? 'Chat default' : 'Default for chat'}
                  </Button>
                  <Button size="sm" disabled={!!agentActive || busy} onClick={() => void vector<typeof ref>('agents.default.save', ref)
                    .then((next) => useVector.setState({ agentDefault: next })).catch((reason: unknown) => setError(describeError(reason)))}>
                    {agentActive ? 'Agent default' : 'Default for agents'}
                  </Button>
                  {item.desktopTools && <Button size="sm" disabled={!!desktopActive || busy} onClick={() => void vector<typeof ref>('desktop.default.save', ref)
                    .then((next) => useVector.setState({ desktopDefault: next })).catch((reason: unknown) => setError(describeError(reason)))}>
                    {desktopActive ? 'OS Agent default' : 'Default for OS Agent'}
                  </Button>}
                </div>
              })}
              {!profile.models.length && <p className="text-[13px] text-muted">Discover available models or enter a model ID.</p>}
            </div>
          </section>
        </>}
      </div>
      {draft && <Modal title={draft.id ? 'Edit provider' : 'Add provider'} onClose={() => setDraft(undefined)}>
        <form className="space-y-3 p-5" onSubmit={save}>
          {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
          <label className="block text-[13px]">Provider
            <select value={draft.kind} disabled={!!draft.id} className={input} onChange={(e) => {
              const kind = e.target.value as ProviderDraft['kind']
              setDraft({ ...draft, kind, name: PROVIDER_OPTIONS[kind].label, baseUrl: PROVIDER_OPTIONS[kind].baseUrl })
            }}>{Object.entries(PROVIDER_OPTIONS).map(([id, info]) => <option key={id} value={id}>{info.label}</option>)}</select>
          </label>
          <label className="block text-[13px]">Display name
            <input required className={input} value={draft.name} maxLength={100} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder={PROVIDER_OPTIONS[draft.kind].label} />
          </label>
          <label className="block text-[13px]">API base URL
            <input required className={input} readOnly={draft.kind !== 'compatible' && draft.kind !== 'ollama'} type="url" value={draft.baseUrl} onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })} />
          </label>
          <Button variant="primary" type="submit" disabled={busy}>Save provider</Button>
        </form>
      </Modal>}
      {keyOpen && profile && <Modal title="Add API key" onClose={() => { setKeyOpen(false); setKeyValue('') }}>
        <form className="space-y-3 p-5" onSubmit={(e) => {
          e.preventDefault()
          const value = keyValue
          setKeyValue('')
          void update('key.add', { id: profile.id, label: keyLabel, value }, () => setKeyOpen(false))
        }}>
          {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
          <label className="block text-[13px]">Label<input className={input} value={keyLabel} onChange={(e) => setKeyLabel(e.target.value)} /></label>
          <label className="block text-[13px]">API key
            <input required className={input} type="password" autoComplete="off" value={keyValue} onChange={(e) => setKeyValue(e.target.value)} />
          </label>
          <div className="text-[12px] text-muted">The key is saved using your system credential storage.</div>
          <Button variant="primary" type="submit" disabled={busy || !keyValue.trim()}>Save key</Button>
        </form>
      </Modal>}
      {model && profile && <Modal title="Model settings" onClose={() => setModel(undefined)}>
        <form className="space-y-3 p-5" onSubmit={(e) => { e.preventDefault(); void update('model.save', { id: profile.id, model }, () => setModel(undefined)) }}>
          {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
          <label className="block text-[13px]">Model ID
            <input required className={input} value={model.id} onChange={(e) => setModel({ ...model, id: e.target.value })} />
          </label>
          <label className="block text-[13px]">Display name
            <input className={input} value={model.name} onChange={(e) => setModel({ ...model, name: e.target.value })} />
          </label>
          <label className="block text-[13px]">Context window in tokens
            <input type="number" min={128} max={10000000} className={input} value={model.context ?? ''} onChange={(e) => setModel({ ...model, context: e.target.value ? Number(e.target.value) : undefined })} />
          </label>
          <div className={cx('flex items-center gap-2 text-[13px]')}>Accepts images <Toggle label="Accepts images" checked={model.images} onChange={(images) => setModel({ ...model, images })} /></div>
          <div className="flex items-center gap-2 text-[13px]">Enable OS Agent tools
            <Toggle label="Enable OS Agent tools" checked={!!model.desktopTools} onChange={(desktopTools) => setModel({ ...model, desktopTools })} />
          </div>
          {model.desktopTools && <p className="text-[12px] text-muted">Enable for models that support native function calls. The selected provider receives task context and window observations. Desktop input asks for your approval.</p>}
          <Button variant="primary" type="submit" disabled={busy}>Save model</Button>
        </form>
      </Modal>}
    </div>
  )
}
