import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, readFile, readdir, rm, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, isAbsolute } from 'node:path'
import { Readable } from 'node:stream'
import { autoContext, fitReport, inspectGguf, needs, type ManagedGguf } from './gguf'
import { Hardware } from './hardware'
import { num, readEvents, rec, recs, request, VectorError } from './http'
import { downloadFile, downloadStatus, listFiles, repoOf, searchHub } from './hub'
import { LlamaRuntime } from './llama'
import { LocalServer } from './server'
import type { VectorStore } from './store'
import { PROVIDERS, type HardwareInfo, type HubFile, type HubModel, type LocalModel, type LocalModelEvent, type LocalServerState, type LocalStats, type ModelRef, type VectorModel } from './types'
import type { Vault } from './workspace'

const LLAMA_ID = 'llama-local'
const OLLAMA_NAME = /^[\w.:/@+\-]{1,255}$/
/** The files Ollama needs from a Hugging Face folder. Anything else (Python code above all) is never read. */
const CONFIGS = new Set(['config.json', 'generation_config.json', 'model.safetensors.index.json', 'tokenizer.json', 'tokenizer.model', 'tokenizer_config.json', 'special_tokens_map.json', 'added_tokens.json', 'vocab.json', 'merges.txt'])
const PROMPT = 'Explain how a bicycle stays upright while it is moving, in about 150 words. ' + 'Use plain words and short sentences, and mention steering, balance and speed. '.repeat(12)

export class LocalModels {
  readonly llama: LlamaRuntime
  readonly server: LocalServer
  private readonly hw = new Hardware()
  private readonly jobs = new Map<string, AbortController>()
  private memory = { ram: 0, vram: 0 }

  constructor(private readonly dir: string, private readonly store: () => VectorStore, vault: Vault, private readonly notify: (e: LocalModelEvent) => void) {
    this.llama = new LlamaRuntime(join(dir, 'inference'), async () => {
      const gpus = await this.hw.gpus(600_000)
      return gpus.some((g) => (g.total ?? 0) >= 1.5 * 2 ** 30)
    })
    this.server = new LocalServer(this, store, vault)
  }

  get busy(): boolean { return this.llama.busy || this.jobs.size > 0 }
  close(): void { for (const j of this.jobs.values()) j.abort(); this.server.close(); this.llama.stop(true) }

  // ---------------------------------------------------------------- library
  private saved(): ManagedGguf[] { return this.store().pref<ManagedGguf[]>('managed-gguf') ?? [] }
  private write(models: ManagedGguf[]): void { this.store().setPref('managed-gguf', models) }
  private one(id: string): ManagedGguf {
    const m = this.saved().find((x) => x.id === id)
    if (!m) throw new VectorError('That model was removed.')
    return m
  }
  asModels(): VectorModel[] {
    return this.saved().map((m) => ({ id: m.id, name: m.name, images: !!m.vision, tools: m.desktopTools ?? false, context: m.context, inputPrice: 0, outputPrice: 0 }))
  }
  /** Files on disk can disappear between two looks, so every listing checks. */
  async list(): Promise<{ models: LocalModel[]; ollama: boolean; server: LocalServerState }> {
    this.memory = await this.hw.memory()
    const { active, loading } = this.llama
    const mine = await Promise.all(this.saved().map(async (m): Promise<LocalModel> => ({
      id: m.id, runtime: 'llama', name: m.name, bytes: m.bytes, format: 'GGUF', family: m.architecture, quantization: m.quantization, loaded: active?.id === m.id, loading: loading === m.id,
      runningOn: active?.id === m.id ? active.backend : undefined, context: m.context, autoContext: m.autoContext, trainedContext: m.trained, layers: m.layers, backend: m.backend, gpuLayers: m.gpuLayers,
      tools: m.desktopTools ?? false, images: !!m.vision, fit: fitReport(needs(m, m.context), this.memory), missing: !await stat(m.path).then((s) => s.isFile(), () => false), lastBenchmark: m.benchmark,
    })))
    const theirs = await this.ollamaList().catch(() => undefined)
    return { models: [...mine, ...(theirs ?? [])], ollama: !!theirs, server: this.server.state() }
  }

  private async add(model: ManagedGguf): Promise<string> {
    const models = this.saved()
    const old = models.find((m) => m.path === model.path)
    if (old) return old.id
    this.memory = await this.hw.memory()
    this.write([...models, { ...model, context: autoContext(model, this.memory) }])
    return model.id
  }
  /** A .gguf file, or a folder with a GGUF or a Hugging Face Safetensors model in it. */
  async import(path: string): Promise<string> {
    const info = await stat(path).catch(() => undefined)
    if (!info) throw new VectorError('That file could not be opened.')
    if (!info.isDirectory()) {
      if (/\.safetensors$/i.test(path)) return this.importFolder(dirname(path))
      if (/\.(bin|pt|pth|ckpt|pkl)$/i.test(path)) throw new VectorError('This is an older model format that can hide harmful code, so it isn’t opened. Look for a GGUF or Safetensors version of the model.')
      return this.add(await inspectGguf(path))
    }
    const gguf = (await readdir(path)).filter((f) => /\.gguf$/i.test(f) && !/^mmproj/i.test(f) && !/-0000[2-9]-of-|-000[1-9]\d-of-/.test(f))
    if (gguf.length > 1) throw new VectorError('This folder has several models. Choose one of the .gguf files in it.')
    return gguf.length ? this.add(await inspectGguf(join(path, gguf[0]))) : this.importFolder(path)
  }

  async configure(c: { id: string; name?: string; backend: string; context?: number; gpuLayers?: number; tools?: boolean }): Promise<void> {
    const m = this.one(c.id)
    if (c.backend !== 'auto' && c.backend !== 'cpu' && c.backend !== 'vulkan') throw new VectorError('Choose where to run the model.')
    if (c.context !== undefined && (!Number.isInteger(c.context) || c.context < 512 || c.context > Math.max(m.trained ?? 0, 4096))) throw new VectorError(`The context size must be between 512 and ${(m.trained ?? 4096).toLocaleString('en-US')} tokens for this model.`)
    if (c.gpuLayers !== undefined && (!Number.isInteger(c.gpuLayers) || c.gpuLayers < 0 || c.gpuLayers > 999)) throw new VectorError('Enter how many layers to put on the graphics card, from 0.')
    if (this.llama.active?.id === c.id) this.llama.stop()
    this.memory = await this.hw.memory()
    const next: ManagedGguf = { ...m, name: c.name?.trim().slice(0, 100) || m.name, backend: c.backend, gpuLayers: c.gpuLayers, desktopTools: c.tools ?? m.desktopTools, autoContext: c.context === undefined, context: c.context ?? autoContext(m, this.memory) }
    this.write(this.saved().map((x) => (x.id === c.id ? next : x)))
  }

  /** Files this app downloaded are deleted from disk; files the user keeps elsewhere are only taken off the list. */
  async remove(id: string): Promise<void> {
    const m = this.one(id)
    if (this.llama.active?.id === id) this.llama.stop()
    this.write(this.saved().filter((x) => x.id !== id))
    for (const s of ['chat', 'agents', 'desktop'] as const) if (this.store().defaultModel(s)?.modelId === id) this.store().setDefaultModel(undefined, s)
    if (!this.owns(m.path)) return
    const folder = dirname(m.path)
    const stem = basename(m.path).replace(/(-\d{5}-of-\d{5})?\.gguf$/i, '')
    for (const f of await readdir(folder).catch(() => [])) if (f.replace(/(-\d{5}-of-\d{5})?\.gguf$/i, '') === stem) await rm(join(folder, f), { force: true })
    if (!(await readdir(folder).catch(() => ['x'])).some((f) => !/^mmproj/i.test(f))) await rm(folder, { recursive: true, force: true })
  }
  owns(path: string): boolean { const r = relative(join(this.dir, 'weights'), path); return !!r && !r.startsWith('..') && !isAbsolute(r) }

  use<T>(id: string, signal: AbortSignal, fn: (w: { url: string; key: string }) => Promise<T>): Promise<T> { return this.llama.use(this.one(id), signal, this.notify, fn) }

  async load(runtime: string, id: string, on: boolean): Promise<void> {
    if (runtime === 'ollama') {
      await (await this.ollama('/api/generate', { model: check(id), stream: false, keep_alive: on ? -1 : 0 }, AbortSignal.timeout(600_000))).body?.cancel()
    } else if (on) await this.llama.load(this.one(id), this.notify)
    else if (this.llama.active?.id === id || this.llama.loading === id) this.llama.stop()
  }

  /** Runs a fixed task for real and reports what the engine itself measured. */
  async benchmark(runtime: string, id: string): Promise<LocalStats> {
    let s: LocalStats
    if (runtime === 'ollama') {
      const r = rec(await (await this.ollama('/api/generate', { model: check(id), stream: false, prompt: PROMPT, options: { num_predict: 200, temperature: 0, seed: 42 } }, AbortSignal.timeout(600_000))).json())
      const secs = (v: unknown) => { const n = num(v); return n === undefined ? undefined : n / 1e9 }
      s = { promptTokens: num(r.prompt_eval_count), outputTokens: num(r.eval_count), promptSeconds: secs(r.prompt_eval_duration), generationSeconds: secs(r.eval_duration) }
      s.tokensPerSecond = s.generationSeconds && s.outputTokens ? s.outputTokens / s.generationSeconds : undefined
    } else {
      s = await this.use(id, AbortSignal.timeout(600_000), async (w) => {
        const r = rec(await (await request(`${w.url}/chat/completions`, { method: 'POST', key: w.key, who: 'The model', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${w.key}` },
          body: JSON.stringify({ model: id, messages: [{ role: 'user', content: PROMPT }], max_tokens: 200, seed: 42, temperature: 0, cache_prompt: false, ignore_eos: true }), signal: AbortSignal.timeout(600_000) })).json())
        const t = rec(r.timings)
        return { promptTokens: num(t.prompt_n), outputTokens: num(t.predicted_n), promptSeconds: num(t.prompt_ms) === undefined ? undefined : Number(t.prompt_ms) / 1000, generationSeconds: num(t.predicted_ms) === undefined ? undefined : Number(t.predicted_ms) / 1000, tokensPerSecond: num(t.predicted_per_second) }
      })
    }
    s.at = Date.now()
    if (runtime === 'ollama') this.store().setPref('ollama-benchmarks', { ...this.store().pref<Record<string, LocalStats>>('ollama-benchmarks'), [id]: s })
    else this.write(this.saved().map((m) => (m.id === id ? { ...m, benchmark: s } : m)))
    return s
  }

  async hardware(): Promise<HardwareInfo> { return this.hw.info(await this.llama.gpuReady()) }

  /** What to put in a chat, agent or default to use this model. Ollama models are added to the Ollama provider when needed. */
  async ref(runtime: string, id: string): Promise<ModelRef> {
    if (runtime !== 'ollama') return { providerId: LLAMA_ID, modelId: this.one(id).id }
    const show = rec(await (await this.ollama('/api/show', { model: check(id) })).json())
    const can = Array.isArray(show.capabilities) ? show.capabilities : ['completion']
    if (!can.includes('completion')) throw new VectorError('This model can’t chat (it is made for something else, such as search).')
    const store = this.store()
    let p = store.profiles().find((x) => x.kind === 'ollama')
    if (!p) { p = { id: randomUUID(), name: PROVIDERS.ollama.label, kind: 'ollama', baseUrl: PROVIDERS.ollama.baseUrl, models: [], keys: [] }; store.saveProfile(p) }
    if (!p.models.some((m) => m.id === id)) {
      const info = rec(show.model_info)
      const trained = num(info[`${String(info['general.architecture'])}.context_length`])
      store.saveProfile({ ...p, models: [...p.models, { id, name: id, images: can.includes('vision'), tools: can.includes('tools'), context: trained ? Math.min(trained, 8192) : undefined }] })
    }
    return { providerId: p.id, modelId: id }
  }

  // ---------------------------------------------------------------- downloads
  private async job<T>(name: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    if (this.jobs.has(name)) throw new VectorError('That is already in progress.')
    const c = new AbortController()
    this.jobs.set(name, c)
    try { return await fn(c.signal) }
    catch (error) {
      if (c.signal.aborted) return undefined
      throw error instanceof VectorError ? error : new VectorError('The connection was lost. Try again: a download continues where it left off.')
    } finally { this.jobs.delete(name); this.notify({ name, status: '', done: true }) }
  }
  cancel(name: string): void { this.jobs.get(name)?.abort() }

  search(q: string): Promise<HubModel[]> { return searchHub(q) }
  async files(q: string): Promise<HubFile[]> {
    const repo = repoOf(q)
    if (!repo) throw new VectorError('Paste a link to a model page on Hugging Face, or search for a name.')
    return listFiles(repo, await this.hw.memory())
  }
  async download(repo: string, name: string): Promise<string | undefined> {
    return this.job(basename(name), async (signal) => {
      const f = (await listFiles(repo, await this.hw.memory())).find((x) => x.name === name) // sizes and checksums come from the source, not from the window
      if (!f) throw new VectorError('That file is no longer on Hugging Face.')
      const folder = join(this.dir, 'weights', createHash('sha256').update(`${repo}/${dirname(name)}`).digest('hex').slice(0, 24))
      let before = 0, first = ''
      for (const part of f.files) {
        const path = await downloadFile(repo, part, folder, signal, downloadStatus(basename(name), f.bytes, this.notify, before))
        first ||= path
        before += part.size
      }
      return this.add(await inspectGguf(first))
    })
  }

  // ---------------------------------------------------------------- Ollama
  private ollama(path: string, body?: object, signal = AbortSignal.timeout(8000)): Promise<Response> {
    const url = this.store().profiles().find((p) => p.kind === 'ollama')?.baseUrl ?? PROVIDERS.ollama.baseUrl
    return request(url + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), signal, who: 'Ollama', retry: false })
  }
  ollamaUrl(): string { return this.store().profiles().find((p) => p.kind === 'ollama')?.baseUrl ?? PROVIDERS.ollama.baseUrl }
  async ollamaList(): Promise<LocalModel[]> {
    const signal = AbortSignal.timeout(2500)
    const [tags, ps] = await Promise.all([this.ollama('/api/tags', undefined, signal).then((r) => r.json()), this.ollama('/api/ps', undefined, signal).then((r) => r.json())])
    const running = new Map(recs(rec(ps).models).map((m) => [String(m.name), m]))
    const marks = this.store().pref<Record<string, LocalStats>>('ollama-benchmarks') ?? {}
    return recs(rec(tags).models).map((m) => {
      const name = String(m.name), d = rec(m.details), on = running.get(name), bytes = num(m.size) ?? 0
      const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
      return { id: name, runtime: 'ollama', name, bytes, family: text(d.family), format: text(d.format)?.toUpperCase(), quantization: text(d.quantization_level), loaded: !!on, vram: num(on?.size_vram), context: num(on?.context_length), fit: fitReport(bytes * 1.12 + 0.6 * 2 ** 30, this.memory), lastBenchmark: marks[name] }
    })
  }
  async pull(name: string): Promise<void> {
    const id = check(name.trim())
    await this.job(id, async (signal) => { await this.progress(id, await this.ollama('/api/pull', { model: id, stream: true }, signal)) })
  }
  async ollamaRemove(name: string): Promise<void> {
    const url = this.ollamaUrl()
    await request(`${url}/api/delete`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: check(name) }), signal: AbortSignal.timeout(20_000), who: 'Ollama', retry: false })
    const p = this.store().profiles().find((x) => x.kind === 'ollama')
    if (p) this.store().saveProfile({ ...p, models: p.models.filter((m) => m.id !== name) })
  }
  private async progress(name: string, r: Response): Promise<void> {
    let ok = false
    for await (const m of readEvents(r, true)) {
      if (m.error) throw new VectorError(`Ollama stopped: ${String(m.error).slice(0, 200)}`)
      ok ||= m.status === 'success'
      this.notify({ name, status: /^pulling [a-f0-9]{8,}/.test(String(m.status)) ? 'Downloading' : String(m.status ?? 'Working').slice(0, 80), completed: num(m.completed), total: num(m.total) })
    }
    if (!ok) throw new VectorError('Ollama stopped before it was finished. Try again.')
  }

  /** A Hugging Face folder with Safetensors weights. Ollama converts it; only the weights and the listed text files are handed over. */
  private async importFolder(path: string): Promise<string> {
    const entries = (await readdir(path, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name)
    const weights = entries.filter((f) => /^[\w.-]+\.safetensors$/.test(f))
    const configs = entries.filter((f) => CONFIGS.has(f))
    if (!weights.length || !configs.includes('config.json')) throw new VectorError('No model was found in this folder. It should contain a .gguf file, or .safetensors files together with config.json.')
    if (!configs.some((f) => ['tokenizer.json', 'tokenizer.model', 'vocab.json'].includes(f))) throw new VectorError('The tokenizer files are missing from this folder. Download the complete model.')
    if ((await stat(join(path, 'config.json'))).size > 2 ** 20) throw new VectorError('The model’s config.json isn’t valid.')
    const config = rec(await readFile(join(path, 'config.json'), 'utf8').then(JSON.parse).catch(() => { throw new VectorError('The model’s config.json isn’t valid.') }))
    if (config.auto_map) throw new VectorError('This model only works by running program code that came with it. For your safety this app never does that. Look for a GGUF version.')
    for (const f of weights) {
      const h = await open(join(path, f), 'r')
      try {
        const { buffer, bytesRead } = await h.read(Buffer.alloc(9), 0, 9, 0)
        if (bytesRead < 9 || buffer[8] !== 0x7b || Number(buffer.readBigUInt64LE(0)) > Math.min((await h.stat()).size - 8, 100_000_000)) throw new VectorError(`“${f}” is damaged or incomplete.`)
      } finally { await h.close() }
    }
    const have = await this.ollamaList().catch(() => { throw new VectorError('Safetensors models are converted by Ollama, which isn’t running. Install and start it from ollama.com, or use a GGUF version of the model, which needs nothing extra.') })
    const name = basename(path).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 75) || 'model'
    if (have.some((m) => m.name === name || m.name === `${name}:latest`)) throw new VectorError(`Ollama already has a model called “${name}”.`)
    await this.job(name, async (signal) => {
      const files: Record<string, string> = {}
      for (const f of [...configs, ...weights]) {
        const at = join(path, f), size = (await stat(at)).size
        const hash = createHash('sha256')
        let completed = 0, last = 0
        for await (const chunk of createReadStream(at, { signal, highWaterMark: 4 * 2 ** 20 })) {
          hash.update(chunk as Buffer)
          completed += (chunk as Buffer).length
          if (Date.now() - last > 200) { last = Date.now(); this.notify({ name, status: `Reading ${f}`, completed, total: size }) }
        }
        const digest = `sha256:${hash.digest('hex')}`
        const url = `${this.ollamaUrl()}/api/blobs/${digest}`
        const head = await fetch(url, { method: 'HEAD', redirect: 'error', signal })
        if (head.status === 404) {
          this.notify({ name, status: `Copying ${f} to Ollama` })
          const up = await request(url, { method: 'POST', headers: { 'Content-Length': String(size), 'Content-Type': 'application/octet-stream' }, body: Readable.toWeb(createReadStream(at, { signal })) as never, signal, duplex: 'half', who: 'Ollama', retry: false } as RequestInit)
          await up.body?.cancel()
        }
        files[f] = digest
      }
      await this.progress(name, await this.ollama('/api/create', { model: name, files, stream: true }, signal))
    })
    return `${name}:latest`
  }
}

const check = (name: string): string => { if (!OLLAMA_NAME.test(name)) throw new VectorError('That isn’t a valid Ollama model name (for example llama3.2 or qwen3:8b).'); return name }
