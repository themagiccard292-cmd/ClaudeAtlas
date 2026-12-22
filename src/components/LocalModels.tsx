import { Bot, Copy, Cpu, Download, FileDown, FolderOpen, Gauge, LoaderCircle, MemoryStick, MessageSquare, Microchip, Play, RefreshCw, Search, Settings2, Square, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Fit, FitReport, HardwareInfo, HubFile, HubModel, LocalBackend, LocalModel, LocalServerState, LocalStats, ModelRef } from '../../electron/vector/types'
import { attempt, bytes, call, openChat, optional, refreshModels, setOptions, tokens, useVector } from '../lib/vector'
import { useStore } from '../store'
import { confirmThen } from './Confirm'
import { Badge, Button, IconButton, Modal, Segmented, Toggle, cx, input } from './ui'

const TONE: Record<Fit, 'ok' | 'accent' | 'warn' | 'danger'> = { gpu: 'ok', split: 'accent', ram: 'accent', tight: 'warn', no: 'danger' }
const FIT: Record<Fit, string> = { gpu: 'Fits your graphics card', split: 'Shares graphics card and memory', ram: 'Runs on the processor', tight: 'Tight', no: 'Too big' }
const FitBadge = ({ fit }: { fit: FitReport }) => <span title={fit.text}><Badge tone={TONE[fit.fit]}>{FIT[fit.fit]}</Badge></span>
const warn = (text: string) => useStore.getState().toast(text, 'warn')

/** Looks every two seconds, only while the page is open. */
function useHardware(): HardwareInfo | undefined {
  const hw = useVector((s) => s.hardware)
  useEffect(() => {
    let on = true
    const look = async () => {
      while (on) {
        if (!document.hidden) await call<HardwareInfo>('local.hardware').then((hardware) => { if (on) useVector.setState({ hardware }) }).catch(() => undefined)
        await new Promise((r) => setTimeout(r, 2000))
      }
    }
    void look()
    return () => { on = false }
  }, [])
  return hw
}

export function LocalModels() {
  const tab = useVector((s) => s.localTab)
  const dialog = useVector((s) => s.dialog)
  const hw = useHardware()
  const [over, setOver] = useState(false)
  useEffect(() => { void refreshModels().catch(() => undefined) }, [])
  const drop = (files: FileList) => { for (const f of files) { const path = window.api?.filePath(f); if (path) void importModel({ path }) } }
  return (
    <div className="relative h-full" onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }} onDrop={(e) => { e.preventDefault(); setOver(false); drop(e.dataTransfer.files) }}>
      <div className="h-full overflow-y-auto">
        <div className="mx-auto max-w-[980px] px-6 pb-10 pt-6">
          <h1 className="font-serif text-[28px] font-medium leading-tight tracking-tight">Local Models</h1>
          <p className="text-[13.5px] text-muted">AI that runs on this computer: free, private, and it works offline once downloaded.</p>
          <HardwareStrip hw={hw} />
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <Segmented label="Page" value={tab} onChange={(localTab) => useVector.setState({ localTab })} options={[['mine', 'My models'], ['find', 'Find models'], ['server', 'API server']]} />
            <span className="ml-auto" />
            {tab !== 'server' && <><Button onClick={() => void importModel({})}><FileDown size={15} /> Import file</Button><Button onClick={() => void importModel({ folder: true })}><FolderOpen size={15} /> Import folder</Button></>}
          </div>
          <Jobs />
          {tab === 'mine' && <Mine />}
          {tab === 'find' && <Find />}
          {tab === 'server' && <Server />}
        </div>
      </div>
      {over && <div className="pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-bg/90 text-[15px] font-medium">Drop a .gguf file or a model folder here</div>}
      {dialog?.kind === 'local' && <ModelSettings key={dialog.id} id={dialog.id} />}
    </div>
  )
}

export async function importModel(arg: { path?: string; folder?: boolean }) {
  const id = await attempt(call<string | undefined>('local.import', arg))
  await refreshModels().catch(() => undefined)
  if (!id) return
  useVector.setState({ localTab: 'mine' })
  useStore.getState().toast('The model is ready to use.')
}

function HardwareStrip({ hw }: { hw?: HardwareInfo }) {
  const box = (icon: React.ReactNode, title: string, value: string, pct?: number, detail?: string) => (
    <div className="min-w-0 rounded-2xl border border-line bg-card px-4 py-3" key={title + detail}>
      <div className="flex items-center gap-1.5 text-[12px] text-muted">{icon}{title}<span className="ml-auto tabular-nums">{pct === undefined ? '' : `${Math.round(pct)}%`}</span></div>
      <div className="mt-0.5 truncate text-[13.5px] font-medium" title={value}>{value}</div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-hover">{pct !== undefined && <div className={cx('h-full rounded-full transition-all duration-500', pct >= 92 ? 'bg-warn' : 'bg-accent')} style={{ width: `${Math.min(100, pct)}%` }} />}</div>
      <div className="mt-1.5 truncate text-[12px] text-muted">{detail}</div>
    </div>
  )
  if (!hw) return <div className="mt-5 flex items-center gap-2 text-[13px] text-muted"><LoaderCircle size={15} className="spin" /> Looking at your computer…</div>
  return (
    <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {box(<Cpu size={13} />, 'Processor', hw.cpu, hw.cpuUsage, `${hw.threads} threads`)}
      {box(<MemoryStick size={13} />, 'Memory', `${bytes(hw.free)} free of ${bytes(hw.ram)}`, (1 - hw.free / hw.ram) * 100, 'Models on the processor live here')}
      {hw.gpus.map((g, i) => box(<Microchip size={13} />, hw.gpus.length > 1 ? `Graphics card ${i + 1}` : 'Graphics card', g.name, g.usage, [g.total !== undefined && (g.used !== undefined ? `${bytes(g.used)} of ${bytes(g.total)} memory used` : `${bytes(g.total)} memory`), g.temperature !== undefined && `${Math.round(g.temperature)} °C`].filter(Boolean).join(' · ') || 'It doesn’t report how busy it is'))}
      {hw.gpus.length === 0 && box(<Microchip size={13} />, 'Graphics card', 'None found', undefined, 'Models run on the processor instead')}
    </div>
  )
}

function Jobs() {
  const jobs = Object.values(useVector((s) => s.jobs))
  if (!jobs.length) return null
  return (
    <div className="mt-4 space-y-2">
      {jobs.map((j) => {
        const pct = j.total ? Math.min(100, ((j.completed ?? 0) / j.total) * 100) : undefined
        return (
          <div key={j.name} role="status" className="rounded-2xl border border-line bg-card px-4 py-3 text-[13px]">
            <div className="flex items-center gap-2"><LoaderCircle size={14} className="spin shrink-0 text-accent" /><span className="min-w-0 truncate font-medium">{j.name}</span><span className="truncate text-muted">{j.status}</span>
              <span className="ml-auto shrink-0 tabular-nums text-muted">{j.total ? `${bytes(j.completed ?? 0)} of ${bytes(j.total)}` : ''}</span><Button size="sm" onClick={() => void attempt(call('local.cancel', j.name))}>Cancel</Button></div>
            {pct !== undefined && <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-hover"><div className="h-full rounded-full bg-accent transition-all" style={{ width: `${pct}%` }} /></div>}
          </div>
        )
      })}
    </div>
  )
}

const refOf = (m: LocalModel) => attempt(call<ModelRef>('local.ref', { runtime: m.runtime, id: m.id }))
async function chatWith(m: LocalModel) {
  const ref = await refOf(m)
  if (!ref) return
  await refreshModels()
  await openChat(null)
  await setOptions({ model: ref })
  useStore.getState().setUi({ view: 'chat' })
}

function Mine() {
  const models = useVector((s) => s.local)
  const ollama = useVector((s) => s.ollama)
  if (!models.length) return (
    <div className="mt-6 rounded-2xl border border-dashed border-line p-8 text-center">
      <Download size={30} className="mx-auto text-muted" />
      <div className="mt-3 font-serif text-xl">No models yet</div>
      <p className="mx-auto mt-1 max-w-[520px] text-[13.5px] text-muted">Find one that suits your computer, or drop a .gguf file you already have anywhere on this page. The app sets up everything else.</p>
      <Button variant="primary" className="mt-4" onClick={() => useVector.setState({ localTab: 'find' })}><Search size={15} /> Find a model</Button>
    </div>
  )
  return <div className="mt-5 space-y-3">{models.map((m) => <Row key={m.runtime + m.id} m={m} />)}{!ollama && <p className="text-[12.5px] text-muted">If you use Ollama, start it and its models show up here too.</p>}</div>
}

const speed = (s: LocalStats) => [s.tokensPerSecond !== undefined && `writes ${s.tokensPerSecond.toFixed(1)} tokens per second`, s.promptSeconds && s.promptTokens ? `reads ${Math.round(s.promptTokens / s.promptSeconds)} tokens per second` : ''].filter(Boolean).join(', ')

function advice(m: LocalModel): string | undefined {
  if (m.fit?.fit === 'no') return m.fit.text
  if (m.context !== undefined && m.trainedContext && m.autoContext === false && m.context > 32_768 && m.fit?.fit !== 'gpu') return 'A smaller context size in its settings would free memory and make it faster.'
  if (m.lastBenchmark?.tokensPerSecond !== undefined && m.lastBenchmark.tokensPerSecond < 5) return 'This is slow on your computer. A smaller model, or a smaller version of this one, will feel much better.'
  return undefined
}

function Row({ m }: { m: LocalModel }) {
  const [busy, setBusy] = useState<'' | 'load' | 'bench'>('')
  const act = async (kind: 'load' | 'bench', work: Promise<unknown>) => { setBusy(kind); await attempt(work); await refreshModels().catch(() => undefined); setBusy('') }
  const loading = busy === 'load' || m.loading
  const tip = advice(m)
  return (
    <div className="rounded-2xl border border-line bg-card p-4" data-local-model={m.id}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2"><span className="truncate text-[15px] font-semibold">{m.name}</span>
            {m.missing ? <Badge tone="danger">File not found</Badge> : loading ? <Badge tone="warn">Loading…</Badge> : m.loaded ? <Badge tone="ok">{m.runningOn === 'vulkan' ? 'Loaded on the graphics card' : m.runningOn === 'cpu' ? 'Loaded on the processor' : 'Loaded'}</Badge> : m.fit && <FitBadge fit={m.fit} />}
            {m.runtime === 'ollama' && <Badge>Ollama</Badge>}{m.images && <Badge>Sees pictures</Badge>}{m.tools && <Badge>Uses tools</Badge>}</div>
          <div className="mt-0.5 text-[12.5px] text-muted">{[bytes(m.bytes), m.family, m.quantization, m.format, m.context && `${tokens(m.context)} context`, m.loaded && m.vram ? `${bytes(m.vram)} on the graphics card` : ''].filter(Boolean).join(' · ')}</div>
        </div>
        <Button size="sm" disabled={!!busy || m.missing} onClick={() => void chatWith(m)}><MessageSquare size={13} /> Chat</Button>
        <Button size="sm" disabled={!!busy || m.missing} title={m.tools || m.runtime === 'ollama' ? 'Create an agent that runs on this model' : 'Switch on “Can use tools” in its settings first'} onClick={() => void assign(m)}><Bot size={13} /> New agent</Button>
        {m.loaded || loading ? <Button size="sm" onClick={() => void act('load', call('local.load', { runtime: m.runtime, id: m.id, on: false }))}><Square size={12} fill="currentColor" /> {loading ? 'Cancel' : 'Unload'}</Button>
          : <Button size="sm" disabled={!!busy || m.missing} onClick={() => void act('load', call('local.load', { runtime: m.runtime, id: m.id, on: true }))}><Play size={13} /> Load</Button>}
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-1 text-[12.5px] text-muted">
        <span className="min-w-0 flex-1">{busy === 'bench' ? 'Measuring: the model is writing a real answer…' : m.lastBenchmark ? `Measured here: ${speed(m.lastBenchmark) || 'no speed reported'}${m.lastBenchmark.at ? `, ${new Date(m.lastBenchmark.at).toLocaleDateString()}` : ''}.` : 'Speed not measured yet.'}</span>
        <IconButton label="Measure its speed" disabled={!!busy || m.missing} onClick={() => void act('bench', call('local.benchmark', { runtime: m.runtime, id: m.id }))}>{busy === 'bench' ? <LoaderCircle size={15} className="spin" /> : <Gauge size={16} />}</IconButton>
        {m.runtime === 'llama' && <IconButton label="Settings" onClick={() => useVector.setState({ dialog: { kind: 'local', id: m.id } })}><Settings2 size={16} /></IconButton>}
        <IconButton label="Remove" onClick={() => confirmThen({ title: `Remove ${m.name}?`, text: m.runtime === 'ollama' ? 'Ollama deletes the model from this computer.' : 'If this app downloaded it, the file is deleted and its space is freed. A file you imported stays where it is.', action: 'Remove', run: () => void act('load', call('local.remove', { runtime: m.runtime, id: m.id })) })}><Trash2 size={16} /></IconButton>
      </div>
      {tip && <p className="mt-1.5 text-[12.5px] text-warn">{tip}</p>}
    </div>
  )
}

async function assign(m: LocalModel) {
  if (m.runtime === 'llama' && !m.tools) return warn('Agents need a model that can use tools. If this one can, switch that on in its settings (the gear).')
  const ref = await refOf(m)
  if (!ref) return
  await refreshModels()
  useStore.getState().setUi({ view: 'agents', agentId: null, agentDraft: { provider: 'other', model_ref: { ...ref, name: m.name } } })
}

function ModelSettings({ id }: { id: string }) {
  const m = useVector((s) => s.local.find((x) => x.id === id && x.runtime === 'llama'))
  const gpu = useVector((s) => s.hardware?.gpuReady)
  const [f, setF] = useState(() => ({ name: m?.name ?? '', backend: m?.backend ?? 'auto' as LocalBackend, context: m?.autoContext === false && m.context ? String(m.context) : '', layers: m?.gpuLayers === undefined ? '' : String(m.gpuLayers), tools: !!m?.tools }))
  const close = () => useVector.setState({ dialog: null })
  if (!m) return null
  const save = async () => {
    const [context, gpuLayers] = [optional(f.context), optional(f.layers)]
    if (Number.isNaN(context) || Number.isNaN(gpuLayers)) return warn('Use numbers only.')
    if (await attempt(call('local.configure', { id, name: f.name, backend: f.backend, context, gpuLayers, tools: f.tools }).then(refreshModels).then(() => true))) close()
  }
  return (
    <Modal title={`${m.name}: settings`} onClose={close} width="max-w-[540px]">
      <form onSubmit={(e) => { e.preventDefault(); void save() }}>
        <div className="space-y-4 p-5">
          <label className="block text-[13px] font-medium">Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={input} /></label>
          <div><div className="mb-1 text-[13px] font-medium">Runs on</div><Segmented<LocalBackend> label="Runs on" value={f.backend} onChange={(backend) => setF({ ...f, backend })} options={[['auto', 'Best for me'], ['vulkan', 'Graphics card'], ['cpu', 'Processor']]} />
            {f.backend === 'vulkan' && gpu === false && <p className="mt-1 text-[12px] text-warn">No graphics card that can run models was found on this computer.</p>}</div>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-[13px] font-medium">Context size (tokens)<input inputMode="numeric" value={f.context} onChange={(e) => setF({ ...f, context: e.target.value })} placeholder={`Automatic (${(m.autoContext ? m.context : undefined)?.toLocaleString() ?? 'fits your memory'})`} className={input} /><span className="mt-1 block text-[12px] font-normal text-muted">How much it can read at once{m.trainedContext ? `, up to ${m.trainedContext.toLocaleString()}` : ''}. More needs more memory.</span></label>
            {f.backend !== 'cpu' && <label className="block text-[13px] font-medium">Layers on the graphics card<input inputMode="numeric" value={f.layers} onChange={(e) => setF({ ...f, layers: e.target.value })} placeholder="Automatic" className={input} /><span className="mt-1 block text-[12px] font-normal text-muted">{m.layers ? `This model has ${m.layers}. ` : ''}Leave empty to use as many as fit.</span></label>}
          </div>
          <div className="flex items-center justify-between gap-3 text-[13px]"><span>Can use tools<span className="block text-[12px] text-muted">Needed for Agents and OS Agent. Small models often make mistakes with tools.</span></span><Toggle label="Can use tools" checked={f.tools} onChange={(tools) => setF({ ...f, tools })} /></div>
          <p className="text-[12.5px] text-muted">Creativity and answer length are set per chat, under Options.{m.loaded && ' Saving unloads the model; it starts again when you next use it.'}</p>
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3"><Button type="button" onClick={close}>Cancel</Button><Button type="submit" variant="primary">Save</Button></div>
      </form>
    </Modal>
  )
}

const IDEAS = ['Qwen3 GGUF', 'Llama 3.2 instruct GGUF', 'Gemma 3 it GGUF', 'gpt-oss GGUF']

function Find() {
  const [q, setQ] = useState('')
  const [list, setList] = useState<HubModel[] | null>(null)
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({})
  const [open, setOpen] = useState<string | null>(null)
  const turn = useRef(0)
  const ollama = useVector((s) => s.ollama)
  const [pull, setPull] = useState('')
  const search = useCallback(async (text: string) => {
    const mine = ++turn.current
    if (!text.trim()) return
    setState({ busy: true })
    setOpen(null)
    try {
      const link = /^(https?:\/\/)?(www\.)?(huggingface\.co|hf\.co)\//i.test(text.trim())
      if (link) { const files = await call<HubFile[]>('local.files', text); if (mine === turn.current) { setList([{ repo: files[0].repo, downloads: 0, likes: 0, gated: false }]); setOpen(files[0].repo) } }
      else { const found = await call<HubModel[]>('local.search', text); if (mine === turn.current) setList(found) }
      if (mine === turn.current) setState({})
    } catch (e) { if (mine === turn.current) setState({ error: e instanceof Error ? e.message : String(e) }) }
  }, [])
  return (
    <div className="mt-5">
      <form onSubmit={(e) => { e.preventDefault(); void search(q) }} className="flex gap-2">
        <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-card px-3 focus-within:border-accent"><Search size={15} className="text-muted" /><input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search Hugging Face, or paste a link to a model" aria-label="Search models" style={{ outline: 'none' }} className="selectable min-w-0 flex-1 bg-transparent text-[14px] placeholder:text-muted" /></label>
        <Button type="submit" variant="primary" className="h-10" disabled={!q.trim() || state.busy}>{state.busy ? <LoaderCircle size={15} className="spin" /> : null} Search</Button>
      </form>
      {!list && !state.busy && <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-muted">Try {IDEAS.map((t) => <button key={t} onClick={() => { setQ(t); void search(t) }} className="no-drag rounded-full border border-line bg-card px-3 py-1 text-ink hover:bg-hover">{t.replace(/ (it|instruct)? ?GGUF$/, '')}</button>)}</div>}
      {state.error && <div role="alert" className="selectable mt-4 rounded-xl bg-danger/10 px-3.5 py-2.5 text-[13px] text-danger">{state.error}</div>}
      {list && !state.error && (
        <div className="mt-4 space-y-2">
          {list.length === 0 && <p className="text-[13.5px] text-muted">Nothing found. Try a shorter name.</p>}
          {list.map((m) => (
            <div key={m.repo} className="rounded-2xl border border-line bg-card">
              <button aria-expanded={open === m.repo} onClick={() => setOpen(open === m.repo ? null : m.repo)} className="no-drag flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left hover:bg-hover/60"><span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-semibold">{m.repo.split('/')[1]}</span><span className="block truncate text-[12.5px] text-muted">by {m.repo.split('/')[0]}{m.downloads ? ` · ${tokens(m.downloads)} downloads last month` : ''}{m.updated ? ` · updated ${new Date(m.updated).toLocaleDateString()}` : ''}</span></span>{m.gated && <Badge tone="warn">Needs a Hugging Face account</Badge>}<span className="shrink-0 text-[12.5px] text-muted">{open === m.repo ? 'Hide' : 'Show versions'}</span></button>
              {open === m.repo && <Versions repo={m.repo} />}
            </div>
          ))}
        </div>
      )}
      <p className="mt-4 text-[12.5px] text-muted">Models are made by their own publishers, each with its own licence on Hugging Face. Downloads are checked, and files that contain program code are never run.</p>
      {ollama && (
        <form onSubmit={(e) => { e.preventDefault(); if (pull.trim()) void attempt(call('local.pull', pull)).then(() => setPull('')) }} className="mt-6 rounded-2xl border border-line bg-card p-4">
          <div className="text-[14px] font-semibold">Get a model with Ollama</div>
          <div className="mt-2 flex gap-2"><input value={pull} onChange={(e) => setPull(e.target.value)} placeholder="Name from ollama.com, e.g. llama3.2" aria-label="Ollama model name" className={cx(input, 'mt-0')} /><Button type="submit" className="h-10" disabled={!pull.trim()}><Download size={15} /> Download</Button></div>
        </form>
      )}
    </div>
  )
}

function Versions({ repo }: { repo: string }) {
  const [files, setFiles] = useState<HubFile[] | null>(null)
  const [error, setError] = useState('')
  const [all, setAll] = useState(false)
  const jobs = useVector((s) => s.jobs)
  const [busy, setBusy] = useState('')
  useEffect(() => { let on = true; call<HubFile[]>('local.files', repo).then((f) => on && setFiles(f), (e: Error) => on && setError(e.message)); return () => { on = false } }, [repo])
  if (error) return <p className="selectable px-4 pb-4 text-[13px] text-danger">{error}</p>
  if (!files) return <p className="flex items-center gap-2 px-4 pb-4 text-[13px] text-muted"><LoaderCircle size={14} className="spin" /> Checking which versions fit your computer…</p>
  const best = files.find((f) => f.recommended)
  const shown = all || !best ? files : [best]
  const get = async (f: HubFile) => {
    setBusy(f.name)
    const id = await attempt(call<string | undefined>('local.download', { repo, name: f.name }))
    setBusy('')
    await refreshModels().catch(() => undefined)
    if (id) { useStore.getState().toast('Downloaded and ready to use.'); useVector.setState({ localTab: 'mine' }) }
  }
  return (
    <div className="border-t border-line px-4 py-2">
      {!best && <p className="py-1.5 text-[13px] text-warn">No version of this model fits your computer’s memory well.</p>}
      {shown.map((f) => {
        const downloading = busy === f.name || Object.hasOwn(jobs, f.name.split('/').at(-1) ?? '')
        return (
          <div key={f.name} className="flex flex-wrap items-center gap-2 py-1.5 text-[13px]">
            <span className="min-w-0 flex-1 truncate" title={f.name}>{f.quantization ?? f.name.replace(/\.gguf$/i, '')} <span className="text-muted">· {bytes(f.bytes)}</span></span>
            {f.recommended && <Badge tone="accent">Best for this computer</Badge>}<FitBadge fit={f.fit} />
            <Button size="sm" variant={f.recommended ? 'primary' : 'secondary'} disabled={downloading} onClick={() => (f.fit.fit === 'no' ? confirmThen({ title: 'Download it anyway?', text: f.fit.text, action: 'Download', run: () => void get(f) }) : void get(f))}><Download size={13} /> {downloading ? 'Downloading…' : 'Download'}</Button>
          </div>
        )
      })}
      {best && files.length > 1 && <button onClick={() => setAll(!all)} className="no-drag py-1.5 text-[12.5px] text-muted underline underline-offset-2 hover:text-ink">{all ? 'Show only the best one' : `Show all ${files.length} versions`}</button>}
    </div>
  )
}

function Server() {
  const s = useVector((v) => v.server)
  const models = useVector((v) => v.local).filter((m) => m.runtime === 'llama')
  const [port, setPort] = useState('')
  const [busy, setBusy] = useState(false)
  const [show, setShow] = useState(false)
  if (!s) return null
  const set = async (arg: { on: boolean; port?: number; newKey?: boolean }) => {
    setBusy(true)
    const next = await attempt(call<LocalServerState>('local.server', arg))
    if (next) useVector.setState({ server: next })
    setBusy(false)
  }
  const copy = (text: string, what: string) => void navigator.clipboard.writeText(text).then(() => useStore.getState().toast(`${what} copied.`))
  const line = (title: string, value: string, shown: string, name = title) => (
    <div className="flex items-center gap-2 text-[13px]"><span className="w-20 shrink-0 text-muted">{title}</span><code className="selectable min-w-0 flex-1 truncate rounded-lg bg-soft px-2.5 py-1.5 font-mono text-[12.5px]">{shown}</code><IconButton label={`Copy ${title.toLowerCase()}`} onClick={() => copy(value, name)}><Copy size={15} /></IconButton></div>
  )
  return (
    <div className="mt-5 rounded-2xl border border-line bg-card p-5">
      <div className="flex items-center gap-3"><div className="min-w-0 flex-1"><div className="text-[15px] font-semibold">Let other programs use your local models</div><p className="text-[13px] text-muted">For editors and tools that accept an “OpenAI-compatible” address. Only programs on this computer can connect, and they need the key.</p></div>{busy && <LoaderCircle size={16} className="spin text-muted" />}<Toggle label="API server" checked={s.running} disabled={busy} onChange={(on) => void set({ on, port: s.port })} /></div>
      {s.error && <p role="alert" className="mt-3 text-[13px] text-danger">{s.error}</p>}
      {s.running && (
        <div className="mt-4 space-y-2">
          {line('Address', s.url, s.url)}
          {line('Key', s.key, show ? s.key : '•'.repeat(24))}
          <div className="flex gap-3 pl-[88px] text-[12.5px] text-muted"><button onClick={() => setShow(!show)} className="no-drag underline underline-offset-2 hover:text-ink">{show ? 'Hide key' : 'Show key'}</button><button onClick={() => void set({ on: true, port: s.port, newKey: true })} className="no-drag flex items-center gap-1 underline underline-offset-2 hover:text-ink"><RefreshCw size={11} /> Make a new key</button></div>
          {models.length > 0 ? models.map((m, i) => <div key={m.id}>{line(i ? '' : 'Models', m.id, `${m.name}: ${m.id}`, 'Model ID')}</div>) : <p className="text-[12.5px] text-muted">Add a model under “My models” first. The address answers, but has no models to offer yet.</p>}
        </div>
      )}
      <form onSubmit={(e) => { e.preventDefault(); const n = Number(port); if (Number.isInteger(n) && n) void set({ on: s.running, port: n }).then(() => setPort('')); else warn('Enter a port number.') }} className="mt-4 flex items-center gap-2 border-t border-line pt-4 text-[13px]"><label htmlFor="port" className="text-muted">Port</label><input id="port" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} placeholder={String(s.port)} className={cx(input, '!mt-0 !h-8 !w-24')} /><Button size="sm" type="submit" disabled={!port.trim() || busy}>Change</Button></form>
    </div>
  )
}
