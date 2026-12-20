import { Download, HardDrive, Plus, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { LocalModel, LocalModelEvent, LocalStats } from '../../electron/vectorTypes'
import { useStore } from '../store'
import { describeError, useVector, vector } from '../lib/vector'
import { Button, Modal } from './ui'

interface Hardware { cpu?: string; threads: number; arch: string; ram: number; free: number; usage?: number }
interface GraphicsDevice { name: string; total: number; free: number }
const sizeLabel = (bytes: number) => bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(1)} GiB` : `${(bytes / 2 ** 20).toFixed(1)} MiB`

export function LocalModels() {
  const [models, setModels] = useState<LocalModel[]>()
  const [managed, setManaged] = useState<LocalModel[]>([])
  const [hardware, setHardware] = useState<Hardware>()
  const [gpus, setGpus] = useState<GraphicsDevice[]>([])
  const [stats, setStats] = useState<{ name: string; result: LocalStats }>()
  const [progress, setProgress] = useState<LocalModelEvent>()
  const [runtime, setRuntime] = useState<'llama' | 'ollama'>('llama')
  const [config, setConfig] = useState<LocalModel>()
  const [api, setApi] = useState<{ url: string; key: string }>()
  const [name, setName] = useState('')
  const [downloadUrl, setDownloadUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const refresh = useCallback(async () => {
    try {
      const items = await vector<LocalModel[]>(runtime === 'llama' ? 'managed.list' : 'local.list')
      if (runtime === 'llama') setManaged(items)
      else setModels(items)
      setError('')
    } catch (reason) { setError(describeError(reason)) }
  }, [runtime])

  useEffect(() => {
    void refresh()
    const off = window.api?.onVectorLocal(setProgress)
    const memory = () => {
      void vector<Hardware>('local.hardware').then(setHardware).catch(() => undefined)
      void vector<GraphicsDevice[]>('managed.gpus').then(setGpus).catch(() => undefined)
    }
    memory()
    const timer = setInterval(memory, 3000)
    return () => { clearInterval(timer); off?.() }
  }, [refresh])

  async function action<T>(operation: () => Promise<T>, done?: (value: T) => void) {
    setBusy(true)
    setError('')
    setProgress(undefined)
    try {
      const result = await operation()
      done?.(result)
    }
    catch (reason) { setError(describeError(reason)) }
    finally { setBusy(false); setProgress(undefined) }
  }

  function importFile(file?: File) {
    if (busy) return
    void action(() => file ? window.api?.importVectorModel(file, runtime) as Promise<LocalModel[] | undefined> : vector<LocalModel[] | undefined>('local.import', { runtime }), (list) => {
      if (list) { if (runtime === 'llama') setManaged(list); else setModels(list) }
    })
  }

  return <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-7"
    onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
    onDrop={(e) => {
      e.preventDefault()
      if (e.dataTransfer.files.length === 1) importFile(e.dataTransfer.files[0])
      else setError('Drop a single GGUF model file.')
    }}>
    <div className="mx-auto max-w-[740px] space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="flex-1 font-serif text-[28px] font-semibold">Local Models</h1>
        <select aria-label="Inference backend" className="rounded-xl border border-line bg-card px-2 py-1.5 text-[13px]"
          value={runtime} disabled={busy} onChange={(e) => { setRuntime(e.target.value as typeof runtime); setStats(undefined) }}>
          <option value="llama">llama.cpp</option><option value="ollama">Ollama</option>
        </select>
        <Button size="sm" disabled={busy} onClick={() => void refresh()}><RefreshCw size={14} /> Refresh</Button>
        <Button size="sm" disabled={busy} onClick={() => importFile()}><Plus size={14} /> Import GGUF</Button>
        {runtime === 'ollama' && <Button size="sm" disabled={busy} onClick={() => void action(
          () => vector<LocalModel[] | undefined>('local.import-directory'), (items) => { if (items) setModels(items) },
        )}>Import folder</Button>}
      </div>
      {hardware && <section className="rounded-2xl border border-line bg-card p-4 text-[13px]">
        <h2 className="mb-1 flex items-center gap-2 font-semibold"><HardDrive size={15} /> This computer</h2>
        <div>{hardware.cpu ?? hardware.arch} · {hardware.threads} logical cores{hardware.usage !== undefined && ` · ${hardware.usage.toFixed(0)}% in use`}</div>
        <div className="text-muted">{sizeLabel(hardware.free)} free of {sizeLabel(hardware.ram)} RAM</div>
        {gpus.map((gpu) => <div key={gpu.name} className="text-muted">{gpu.name} · {sizeLabel(gpu.free)} free of {sizeLabel(gpu.total)} graphics memory</div>)}
      </section>}
      {runtime === 'llama' && <section className="rounded-2xl border border-line bg-card p-4">
        <h2 className="text-[15px] font-semibold">GGUF library</h2>
        <form className="mt-3 flex flex-wrap gap-2" onSubmit={(event) => {
          event.preventDefault()
          const url = downloadUrl.trim()
          if (url && !busy) void action(() => vector<LocalModel[]>('managed.download', url), setManaged)
        }}>
          <input required type="url" value={downloadUrl} onChange={(e) => setDownloadUrl(e.target.value)} aria-label="Hugging Face GGUF download URL"
            placeholder="Hugging Face GGUF download URL" className="selectable min-w-[220px] flex-1 rounded-xl border border-line bg-bg px-3 text-[13px]" />
          <Button size="sm" type="submit" disabled={busy || !downloadUrl.trim()}><Download size={14} /> Download</Button>
        </form>
        {error && <p role="alert" className="mt-2 text-[13px] text-danger">{error}</p>}
        {progress && <div className="mt-2 rounded-xl bg-soft p-2 text-[13px]" role="status">
          <div className="flex items-center gap-2"><span className="flex-1">{progress.status}</span>
            <Button size="sm" onClick={() => void Promise.all([vector('managed.cancel'), vector('local.cancel', progress.name)])
              .catch((reason: unknown) => setError(describeError(reason)))}>Cancel</Button>
          </div>
          {progress.total !== undefined && progress.total > 0 && <progress className="mt-2 w-full" value={progress.completed ?? 0} max={progress.total} />}
        </div>}
        {managed.length === 0 && <p className="mt-2 text-[13px] text-muted">Drop a GGUF file or select Import GGUF. The runtime downloads on the first load.</p>}
        {managed.map((model) => <article key={model.managedId} className="mt-3 border-t border-line pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-[170px] flex-1">
              <h3 className="break-all text-[14px] font-medium">{model.name}</h3>
              <p className="text-[12px] text-muted">{sizeLabel(model.bytes)} weights · {model.backend === 'vulkan' ? 'Vulkan' : model.backend === 'auto' ? 'Auto' : 'CPU'} · {model.context} context</p>
              {model.ramEstimate !== undefined && <p className="text-[12px] text-muted">Est. {sizeLabel(model.ramEstimate)} for weights and attention cache</p>}
              {model.loaded && <p className="text-[12px] text-ok">Loaded</p>}
            </div>
            <Button size="sm" disabled={busy} onClick={() => setConfig(model)}>Settings</Button>
            <Button size="sm" disabled={busy} onClick={() => void action(() => vector<LocalModel[]>('managed.load', { id: model.managedId, load: !model.loaded }), setManaged)}>
              {model.loaded ? 'Unload' : 'Load'}
            </Button>
            <Button size="sm" disabled={busy} onClick={() => void action(() => vector<LocalStats>('managed.benchmark', model.managedId), (result) => {
              setStats({ name: model.name, result }); void refresh()
            })}>Benchmark</Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void action(async () => {
              await vector('managed.choose', model.managedId)
              await useVector.getState().refresh()
              useVector.getState().newChat()
              useStore.getState().setUi({ view: 'ai-chat' })
            }, () => undefined)}>Chat</Button>
          </div>
          {stats?.name === model.name && <Stats result={stats.result} />}
        </article>)}
      </section>}
      {runtime === 'ollama' && <section className="rounded-2xl border border-line bg-card p-4">
        <h2 className="text-[15px] font-semibold">Ollama library</h2>
        <p className="mt-1 text-[13px] text-muted">Run Ollama on this computer, then download a library model or import a GGUF file. Configure an alternate loopback port in API Providers.</p>
        <form className="mt-3 flex flex-wrap gap-2" onSubmit={(event) => {
          event.preventDefault()
          const value = name.trim()
          if (!value || busy) return
          void action(() => vector('local.pull', value), () => { setName(''); void refresh() })
        }}>
          <input required value={name} onChange={(e) => setName(e.target.value)} aria-label="Ollama model name" placeholder="Model name or name:tag"
            className="selectable min-w-[170px] flex-1 rounded-xl border border-line bg-bg px-3 text-[13px]" />
          <Button variant="primary" type="submit" disabled={busy || !name.trim()}><Download size={15} /> Download</Button>
          {!models && <Button type="button" variant="ghost" onClick={() => void window.api?.openExternal('https://ollama.com/download')}>Get Ollama</Button>}
        </form>
        {error && <p role="alert" className="mt-2 text-[13px] text-danger">{error}</p>}
        {progress && <div className="mt-3 rounded-xl bg-soft p-2 text-[13px]" role="status">
          <div className="flex flex-wrap items-center gap-2"><span className="flex-1">{progress.name} · {progress.status}</span>
            <Button size="sm" onClick={() => void vector('local.cancel', progress.name).catch((reason: unknown) => setError(describeError(reason)))}>Cancel</Button>
          </div>
          {progress.total !== undefined && progress.total > 0 && <progress className="mt-2 w-full" value={progress.completed ?? 0} max={progress.total} />}
        </div>}
        {!busy && models?.length === 0 && <p className="mt-3 text-[13px] text-muted">There are no models in the local library.</p>}
        {models?.map((model) => <article key={model.name} className="mt-3 border-t border-line pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-[170px] flex-1">
              <h3 className="break-all text-[14px] font-medium">{model.name}</h3>
              <p className="text-[12px] text-muted">{sizeLabel(model.bytes)}{model.family && ` · ${model.family}`}{model.quantization && ` · ${model.quantization}`}</p>
              {model.loaded && <p className="text-[12px] text-ok">Loaded{model.vram !== undefined && ` · ${sizeLabel(model.vram)} VRAM`}{model.context && ` · ${model.context} context`}</p>}
            </div>
            <Button size="sm" disabled={busy} onClick={() => void action(() => vector<LocalModel[]>('local.load', { name: model.name, load: !model.loaded }), setModels)}>
              {model.loaded ? 'Unload' : 'Load'}
            </Button>
            <Button size="sm" disabled={busy} onClick={() => void action(() => vector<LocalStats>('local.benchmark', model.name), (result) => setStats({ name: model.name, result }))}>Benchmark</Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void action(async () => {
              await vector('local.choose', model.name)
              await useVector.getState().refresh()
              useVector.getState().newChat()
              useStore.getState().setUi({ view: 'ai-chat' })
            }, () => undefined)}>Chat</Button>
          </div>
          {stats?.name === model.name && <Stats result={stats.result} />}
        </article>)}
      </section>}
    </div>
    {config && <Modal title={config.name} onClose={() => { setConfig(undefined); setApi(undefined) }}>
      <div className="space-y-3 p-5">
        {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
        <label className="flex items-center gap-2 text-[13px]">Inference device
          <select value={config.backend} className="rounded-xl border border-line bg-card px-2 py-1" onChange={(e) => setConfig({ ...config, backend: e.target.value as LocalModel['backend'] })}>
            <option value="auto">Automatic</option><option value="cpu">CPU</option><option value="vulkan">Vulkan GPU</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-[13px]">Context tokens
          <input value={config.context ?? 2048} type="number" min={128} max={262144} className="selectable w-28 rounded-xl border border-line bg-card px-2 py-1"
            onChange={(e) => setConfig({ ...config, context: Number(e.target.value) })} />
        </label>
        {config.backend === 'vulkan' && <label className="flex items-center gap-2 text-[13px]">GPU layers
          <input type="number" min={0} max={512} placeholder="Auto" value={config.gpuLayers ?? ''} className="selectable w-24 rounded-xl border border-line bg-card px-2 py-1"
            onChange={(e) => setConfig({ ...config, gpuLayers: e.target.value === '' ? undefined : Number(e.target.value) })} />
        </label>}
        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={!!config.desktopTools} onChange={(e) => setConfig({ ...config, desktopTools: e.target.checked })} />
          Enable Windows OS Agent tools for this function-calling model
        </label>
        {api && <div className="space-y-1 break-all rounded-xl bg-soft p-2 text-[12px]">
          <div className="selectable">{api.url}</div>
          <div className="selectable">Bearer key: {api.key}</div>
          <div>Unload the model to stop its API endpoint.</div>
        </div>}
        {progress && <p role="status" className="text-[13px] text-muted">{progress.status}</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" disabled={busy} onClick={() => void action(() => vector<LocalModel[]>('managed.configure', { id: config.managedId,
            backend: config.backend, context: config.context, gpuLayers: config.gpuLayers, desktopTools: config.desktopTools }), (items) => {
              setManaged(items); void useVector.getState().refresh().catch(() => undefined); setConfig(undefined); setApi(undefined)
            })}>
            Save settings
          </Button>
          <Button disabled={busy} onClick={() => void action(() => vector<{ url: string; key: string }>('managed.endpoint', config.managedId), (endpoint) => { setApi(endpoint); void refresh() })}>
            Open API endpoint
          </Button>
          <Button variant="danger" disabled={busy} onClick={() => {
            if (!window.confirm('Remove the model from the library? The GGUF file stays on disk.')) return
            void action(() => vector<LocalModel[]>('managed.remove', config.managedId), (items) => { setManaged(items); setConfig(undefined); setApi(undefined) })
          }}>Remove</Button>
        </div>
      </div>
    </Modal>}
  </div>
}

function Stats({ result }: { result: LocalStats }) {
  return <p className="mt-2 text-[12px] text-muted">
    {result.tokensPerSecond === undefined ? 'Generation speed unavailable' : `${result.tokensPerSecond.toFixed(1)} tokens/s`}
    {result.promptTokens !== undefined && ` · ${result.promptTokens} prompt tokens`}
    {result.promptSeconds !== undefined && ` in ${result.promptSeconds.toFixed(2)} s`}
    {result.outputTokens !== undefined && ` · ${result.outputTokens} output tokens`}
  </p>
}
