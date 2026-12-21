import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, readFile, readdir, stat } from 'node:fs/promises'
import { arch, cpus, freemem, totalmem } from 'node:os'
import { basename, extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { BrowserWindow, dialog, ipcMain, safeStorage, type IpcMainInvokeEvent } from 'electron'
import { discoverModels, endpoint, generate, providerRequest, readEvents, VectorError, type PromptMessage } from './vectorProviders'
import { VectorStore } from './vectorStore'
import { inspectGguf, LlamaRuntime, type ManagedGguf } from './llamaRuntime'
import { downloadModel, modelSource } from './modelDownload'
import { desktopStep } from './desktopModel'
import {
  PROVIDER_OPTIONS, type GenerationInput, type LocalModel, type LocalModelEvent, type LocalStats,
  type ModelRef, type ProviderDraft, type ProviderProfile, type VectorAttachment,
  type VectorChatEvent, type VectorMessage, type VectorModel,
} from './vectorTypes'

const maxText = 120_000
const maxImage = 5 * 1024 * 1024
const maxFile = 512 * 1024
const imageTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const modelId = /^[\w.:/@+\-]{1,255}$/
const providerNeedsKey = (profile: ProviderProfile) => profile.kind !== 'compatible' && profile.kind !== 'ollama'
const llamaProviderId = 'llama-local'
const modelConfigFiles = new Set(['config.json', 'generation_config.json', 'model.safetensors.index.json', 'tokenizer.json',
  'tokenizer.model', 'tokenizer_config.json', 'special_tokens_map.json', 'added_tokens.json', 'vocab.json', 'merges.txt'])

function files(value: VectorAttachment[]): VectorAttachment[] {
  if (!Array.isArray(value) || value.length > 3) throw new VectorError('Attach up to three files per message.')
  return value.map((file) => {
    const { name, type, data } = file
    if (typeof name !== 'string' || !name.trim() || typeof data !== 'string' || typeof type !== 'string') throw new VectorError('Invalid attachment.')
    const image = imageTypes.includes(type)
    const limit = image ? maxImage : maxFile
    if (!image && type !== 'text/plain') throw new VectorError('Attach a text file or a PNG, JPEG, WebP, or GIF image.')
    if (data.length > Math.ceil(limit / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new VectorError('The attachment is too large or invalid.')
    const decoded = Buffer.from(data, 'base64')
    if (decoded.length > limit || (!image && (decoded.includes(0) || decoded.toString('utf8').includes('\uFFFD')))) {
      throw new VectorError('Images can be up to 5 MB. Text files must be UTF-8 and up to 512 KB.')
    }
    return { name: name.replace(/[\x00-\x1f]/g, '').slice(0, 180), type, data }
  })
}

async function vaultReady(): Promise<void> {
  if (!await safeStorage.isAsyncEncryptionAvailable() ||
      (process.platform === 'linux' && !['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(safeStorage.getSelectedStorageBackend()))) {
    throw new VectorError('Secure credential storage is unavailable. Unlock or configure your system keyring and try again.')
  }
}

interface RunningChat {
  controller: AbortController
  finish: (status: 'stopped' | 'interrupted') => void
}

type LocalTag = { name: string; size?: number; size_vram?: number; context_length?: number; details?: { format?: string; family?: string; quantization_level?: string } }

export class VectorWorkspace {
  private data?: VectorStore
  private readonly runs = new Map<string, RunningChat>()
  private readonly pulls = new Map<string, AbortController>()
  private closed = false
  private readonly llama: LlamaRuntime
  private agentsRunning = 0
  private desktopPending = 0
  private cpuSample?: { idle: number; total: number }

  constructor(private dir: string) { this.llama = new LlamaRuntime(join(dir, 'inference')) }

  get store(): VectorStore {
    if (this.closed) throw new VectorError('The workspace is closing.')
    return this.data ??= new VectorStore(this.dir)
  }

  get busy(): boolean { return this.runs.size > 0 || this.pulls.size > 0 || this.llama.busy || this.agentsRunning > 0 || this.desktopPending > 0 }

  close(): void {
    for (const run of this.runs.values()) run.finish('interrupted')
    for (const pull of this.pulls.values()) pull.abort()
    this.llama.stop(true)
    this.closed = true
    this.data?.close()
  }

  profile(id: string): ProviderProfile {
    if (id === llamaProviderId) return this.llamaProfile()
    const profile = this.store.profile(id)
    if (!profile) throw new VectorError('This provider no longer exists.')
    return profile
  }

  profiles(): ProviderProfile[] {
    const managed = this.llamaProfile()
    return [...this.store.profiles(), ...(managed.models.length ? [managed] : [])]
  }

  private llamaProfile(): ProviderProfile {
    return { id: llamaProviderId, name: 'llama.cpp', kind: 'llama', baseUrl: '',
      models: this.store.managedModels().map((m) => ({ id: m.id, name: m.name, images: false, context: m.context, desktopTools: m.desktopTools })), keys: [] }
  }

  saveProfile(input: ProviderDraft): ProviderProfile[] {
    if (!Object.hasOwn(PROVIDER_OPTIONS, input.kind)) throw new VectorError('Select a supported provider.')
    const name = input.name.trim().slice(0, 100)
    if (!name) throw new VectorError('Enter a provider name.')
    const old = input.id ? this.profile(input.id) : undefined
    if (old && old.kind !== input.kind) throw new VectorError('Create a new provider to use a different protocol.')
    const baseUrl = endpoint(input.kind, input.baseUrl)
    const sameEndpoint = old?.baseUrl === baseUrl
    this.store.saveProfile({ id: old?.id ?? randomUUID(), name, kind: input.kind, baseUrl,
      models: sameEndpoint ? old.models : [], keyId: sameEndpoint ? old.keyId : undefined })
    return this.profiles()
  }

  async addKey(id: string, label: string, value: string): Promise<ProviderProfile[]> {
    const original = this.profile(id)
    if (!original.baseUrl.startsWith('https:')) throw new VectorError('An API key requires HTTPS.')
    const key = value.trim()
    if (!key || key.length > 4096 || /[^\x21-\x7e]/.test(key)) throw new VectorError('Enter a valid API key.')
    await vaultReady()
    const sealed = await safeStorage.encryptStringAsync(key).catch(() => { throw new VectorError('The operating system could not save this API key.') })
    const profile = this.profile(id)
    if (profile.baseUrl !== original.baseUrl) throw new VectorError('The provider endpoint changed. Enter the key again.')
    this.store.addKey(profile, label.trim().slice(0, 70) || 'API key', sealed)
    return this.profiles()
  }

  async credential(profile: ProviderProfile): Promise<string | undefined> {
    const key = this.store.key(profile)
    if (!key) {
      if (providerNeedsKey(profile)) throw new VectorError('Add or select an API key for this provider.')
      return undefined
    }
    await vaultReady()
    const value = await safeStorage.decryptStringAsync(key).catch(() => { throw new VectorError('Unlock the system keyring or replace this API key.') })
    if (!value.result) throw new VectorError('Unlock the system keyring or replace this API key.')
    return value.result
  }

  async discover(id: string): Promise<ProviderProfile[]> {
    const profile = this.profile(id)
    const models = await discoverModels(profile, await this.credential(profile))
    const current = this.profile(id)
    if (current.baseUrl !== profile.baseUrl) throw new VectorError('The endpoint changed during discovery. Try again.')
    const merged = new Map(current.models.map((model) => [model.id, model]))
    for (const model of models) {
      const old = merged.get(model.id)
      merged.set(model.id, old ? { ...model, ...old, inputPrice: model.inputPrice ?? old.inputPrice,
        outputPrice: model.outputPrice ?? old.outputPrice } : model)
    }
    this.store.saveProfile({ ...current, models: [...merged.values()] })
    return this.profiles()
  }

  saveModel(id: string, model: VectorModel): ProviderProfile[] {
    if (!modelId.test(model.id)) throw new VectorError('Use a valid model ID.')
    if (model.context !== undefined && (!Number.isInteger(model.context) || model.context < 128 || model.context > 10_000_000)) {
      throw new VectorError('Enter a context size from 128 to 10,000,000 tokens.')
    }
    const profile = this.profile(id)
    const old = profile.models.find((item) => item.id === model.id)
    const record = { id: model.id, name: model.name.trim().slice(0, 128) || model.id, context: model.context,
      images: model.images === true, desktopTools: model.desktopTools === true, inputPrice: old?.inputPrice, outputPrice: old?.outputPrice }
    this.store.saveProfile({ ...profile, models: [...profile.models.filter((item) => item.id !== model.id), record] })
    return this.profiles()
  }

  resolve(ref: ModelRef): { profile: ProviderProfile; model: VectorModel } {
    const profile = this.profile(ref.providerId)
    const model = profile.models.find((item) => item.id === ref.modelId)
    if (!model) throw new VectorError('The model is unavailable. Select another model.')
    return { profile, model }
  }

  private inference<T>(profile: ProviderProfile, model: VectorModel, signal: AbortSignal, fn: (where: ProviderProfile, key?: string) => Promise<T>): Promise<T> {
    if (profile.kind === 'llama') {
      return this.llama.use(this.managed(model.id), () => undefined, (worker) => {
        signal.throwIfAborted()
        return fn({ ...profile, baseUrl: worker.url }, worker.key)
      })
    }
    return this.credential(profile).then((key) => {
      signal.throwIfAborted()
      return fn(profile, key)
    })
  }

  async desktopResponse(input: Record<string, unknown>, abort: AbortSignal) {
    if (!input.ref || typeof input.ref !== 'object') throw new VectorError('Select a model for OS Agent.')
    const { profile, model } = this.resolve(input.ref as ModelRef)
    if (!model.desktopTools) throw new VectorError('Enable OS Agent tools for this model before using it.')
    this.desktopPending++
    try {
      const signal = AbortSignal.any([abort, AbortSignal.timeout(120_000)])
      const request = model.images ? input : { ...input,
        messages: Array.isArray(input.messages) ? input.messages.map(({ image: _, ...item }) => item) : [] }
      return await this.inference(profile, model, signal, (where, key) => desktopStep(where, model, key, request, signal))
    } catch (error) {
      throw error instanceof VectorError ? error : new VectorError('The desktop model request failed or was stopped.')
    } finally {
      this.desktopPending--
    }
  }

  async agentResponse(input: Record<string, unknown>, abort: AbortSignal): Promise<{ text: string }> {
    if (typeof input.prompt !== 'string' || input.prompt.length > maxText || !input.ref || typeof input.ref !== 'object') {
      throw new VectorError('The agent did not supply a valid prompt and model.')
    }
    this.agentsRunning++
    try {
      const { profile, model } = this.resolve(input.ref as ModelRef)
      let text = ''
      const signal = AbortSignal.any([abort, AbortSignal.timeout(5 * 60_000)])
      const prompt = input.prompt
      await this.inference(profile, model, signal, (where, key) => generate(where, model, key, [{ role: 'user', text: prompt, attachments: [] }],
        'Answer the task using the provided context.', signal,
        (delta) => {
          if (text.length + delta.length > maxText) throw new VectorError('The agent exceeded the response size limit.')
          text += delta
        }))
      return { text }
    } catch (error) {
      throw error instanceof VectorError ? error : new VectorError('The agent generation failed or was stopped.')
    } finally {
      this.agentsRunning--
    }
  }

  start(input: GenerationInput, notify: (event: VectorChatEvent) => void) {
    const { model, profile } = this.resolve(input.model)
    const text = input.text.trim()
    const instructions = input.instructions.trim()
    if (text.length > maxText || instructions.length > 12_000) throw new VectorError('Shorten the message or instructions.')
    const contextTurns = input.contextTurns
    if (!Number.isInteger(contextTurns) || contextTurns < 1 || contextTurns > 50) throw new VectorError('Include 1 to 50 recent turns.')
    const { temperature, maxOutput } = input
    if ((temperature !== undefined && (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)) ||
        (maxOutput !== undefined && (!Number.isInteger(maxOutput) || maxOutput < 1 || maxOutput > 32768))) {
      throw new VectorError('Use a temperature from 0 to 2 and an output limit from 1 to 32768.')
    }
    const id = input.chatId ?? randomUUID()
    if (this.runs.has(id)) throw new VectorError('Stop the current response before starting another one.')
    if (this.runs.size >= 4) throw new VectorError('Wait for one of the active chats to finish.')
    const old = this.store.chatInfo(id)
    if (input.chatId && !old) throw new VectorError('This conversation is no longer available.')
    const previous = this.store.messages(id)
    const position = input.replaceFrom ? previous.findIndex((m) => m.id === input.replaceFrom && m.role === 'user') : previous.length
    if (position < 0) throw new VectorError('The message to revise is no longer available.')
    const attachments = input.replaceFrom ? previous[position].attachments : files(input.attachments)
    if (!text && !attachments.length) throw new VectorError('Enter a message or attach a file.')
    const message = { id: randomUUID(), role: 'user' as const, text, attachments, status: 'complete' as const }
    const history = previous.slice(0, position).filter((item) => item.role === 'user' || (item.status === 'complete' && item.text))
    const included = contextTurns > 1 ? history.slice(-2 * (contextTurns - 1)) : []
    const prompt: PromptMessage[] = [...included, message]
    const payloadBytes = (entry: PromptMessage) => Buffer.byteLength(entry.text) +
      entry.attachments.reduce((total, attachment) => total + attachment.data.length, 0)
    let requestSize = prompt.reduce((total, entry) => total + payloadBytes(entry), Buffer.byteLength(instructions))
    while (requestSize > 24 * 1024 * 1024 && prompt.length > 1) {
      requestSize -= payloadBytes(prompt.shift()!)
    }
    while (prompt.length > 1 && prompt[0].role !== 'user') prompt.shift()
    if (!model.images && prompt.some((item) => item.attachments.some((file) => file.type.startsWith('image/')))) {
      throw new VectorError('This model is not configured for images. Select an image-capable model or reduce the included turns.')
    }
    const info = { id, updated: Date.now(), title: old?.title ?? (text.replace(/\s+/g, ' ').slice(0, 64) || attachments[0].name),
      instructions, contextTurns, temperature, maxOutput, model: input.model }
    const answer: VectorMessage & { attachments: VectorAttachment[] } = {
      id: randomUUID(), role: 'assistant', text: '', attachments: [], status: 'generating', model: input.model,
    }
    this.store.transaction(() => {
      this.store.saveChat(info)
      if (input.replaceFrom) this.store.branch(id, position, previous)
      this.store.saveMessage(id, position, message)
      this.store.saveMessage(id, position + 1, answer)
    })
    const controller = new AbortController()
    const complete = (status: VectorMessage['status']) => {
      if (answer.status !== 'generating') return
      answer.status = status
      this.runs.delete(id)
      try { this.store.saveMessage(id, position + 1, answer) }
      finally { notify({ chatId: id, messageId: answer.id, finished: true }) }
    }
    this.runs.set(id, { controller, finish: (status) => { controller.abort(); complete(status) } })
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5 * 60_000)])
    let lastCheckpoint = Date.now()
    void this.inference(profile, model, signal, (where, key) => generate(where, model, key, prompt, instructions, signal, (delta) => {
      if (answer.status !== 'generating') return
      if (answer.text.length + delta.length > maxText * 4) throw new VectorError('The response exceeded the workspace size limit.')
      answer.text += delta
      if (Date.now() - lastCheckpoint > 1000) {
        this.store.saveMessage(id, position + 1, answer)
        lastCheckpoint = Date.now()
      }
      notify({ chatId: id, messageId: answer.id, delta })
    }, { temperature, maxOutput })).then((usage) => { answer.usage = usage; complete('complete') }).catch((error: unknown) => {
      if (answer.status !== 'generating') return
      answer.error = error instanceof VectorError ? error.message : signal.aborted ? 'Generation timed out.' : 'Generation failed. Check the provider connection.'
      complete('failed')
    }).catch(() => undefined)
    return this.store.chat(id)
  }

  stop(id: string): void { this.runs.get(id)?.finish('stopped') }

  private localUrl(): string {
    const profile = this.store.profiles().find((item) => item.kind === 'ollama')
    return profile?.baseUrl ?? PROVIDER_OPTIONS.ollama.baseUrl
  }

  private managed(id: string): ManagedGguf {
    const model = this.store.managedModels().find((item) => item.id === id)
    if (!model) throw new VectorError('The imported GGUF model is unavailable.')
    return model
  }

  managedList(): LocalModel[] {
    return this.store.managedModels().map((model) => ({ name: model.name, bytes: model.bytes, format: 'GGUF', family: model.architecture,
      context: model.context, loaded: this.llama.active === model.id, managedId: model.id, backend: model.backend, gpuLayers: model.gpuLayers, desktopTools: model.desktopTools,
      ramEstimate: model.kvBytesPerToken !== undefined ? model.bytes + model.context * model.kvBytesPerToken : undefined }))
  }

  cancelManaged(): void { this.llama.cancel() }
  gpuInfo() { return this.llama.gpus() }

  hardware() {
    const cores = cpus()
    const current = cores.reduce((sample, core) => ({
      idle: sample.idle + core.times.idle,
      total: sample.total + Object.values(core.times).reduce((total, ms) => total + ms, 0),
    }), { idle: 0, total: 0 })
    const previous = this.cpuSample
    this.cpuSample = current
    const duration = current.total - (previous?.total ?? current.total)
    const usage = previous && duration > 0 ? Math.max(0, Math.min(100, 100 * (1 - (current.idle - previous.idle) / duration))) : undefined
    return { cpu: cores[0]?.model, threads: cores.length, arch: arch(), ram: totalmem(), free: freemem(), usage }
  }

  async managedImport(filename: string): Promise<LocalModel[]> {
    const model = await inspectGguf(filename)
    const current = this.store.managedModels()
    if (current.some((item) => item.path === model.path)) throw new VectorError('This model file is already in the library.')
    this.store.saveManagedModels([...current, model])
    return this.managedList()
  }

  async managedDownload(url: string, notify: (value: LocalModelEvent) => void): Promise<LocalModel[]> {
    const { name } = modelSource(url)
    if (this.pulls.has(name)) throw new VectorError('This file is already downloading.')
    const controller = new AbortController()
    this.pulls.set(name, controller)
    try {
      const model = await downloadModel(url, join(this.dir, 'weights'), controller.signal, notify)
      const current = this.store.managedModels()
      if (!current.some((item) => item.path === model.path)) this.store.saveManagedModels([...current, model])
    } catch (error) {
      if (!controller.signal.aborted) throw error instanceof VectorError ? error : new VectorError('The model could not be downloaded. Check the URL and try again.')
    } finally { this.pulls.delete(name) }
    return this.managedList()
  }

  managedConfigure({ id, backend, context, gpuLayers, desktopTools }: { id: string; backend: string; context: number; gpuLayers?: number; desktopTools?: boolean }): LocalModel[] {
    const model = this.managed(id)
    if (backend !== 'cpu' && backend !== 'vulkan' && backend !== 'auto') throw new VectorError('Select a supported inference backend.')
    if (!Number.isInteger(context) || context < 128 || context > 262144 ||
        (gpuLayers !== undefined && (!Number.isInteger(gpuLayers) || gpuLayers < 0 || gpuLayers > 512))) throw new VectorError('Enter a valid context window and GPU layer count.')
    if (this.llama.active === id) this.llama.stop()
    this.store.saveManagedModels(this.store.managedModels().map((item) => item.id === id ?
      { ...model, backend, context, gpuLayers, desktopTools: desktopTools ?? item.desktopTools } : item))
    return this.managedList()
  }

  managedRemove(id: string): LocalModel[] {
    if (this.llama.active === id) this.llama.stop()
    this.store.saveManagedModels(this.store.managedModels().filter((item) => item.id !== id))
    for (const section of ['chat', 'agents', 'desktop'] as const) {
      if (this.store.defaultModel(section)?.modelId === id) this.store.setDefaultModel(undefined, section)
    }
    return this.managedList()
  }

  async managedLoad(id: string, load: boolean, notify: (value: LocalModelEvent) => void): Promise<LocalModel[]> {
    if (load) await this.llama.load(this.managed(id), notify)
    else if (this.llama.active === id) this.llama.stop()
    return this.managedList()
  }

  managedEndpoint(id: string, notify: (value: LocalModelEvent) => void) {
    return this.llama.load(this.managed(id), notify).then(({ url, key }) => ({ url, key }))
  }

  async managedBenchmark(id: string, notify: (value: LocalModelEvent) => void): Promise<LocalStats> {
    return this.llama.use(this.managed(id), notify, async (worker) => {
      const response = await providerRequest(worker.url + '/chat/completions', {
        method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${worker.key}` },
        body: JSON.stringify({ model: id, messages: [{ role: 'user', content: 'List ten ways to organize a small bookshelf.' }],
          max_tokens: 96, seed: 42, temperature: 0 }), signal: AbortSignal.timeout(180_000),
      })
      const result = await response.json() as { timings?: { prompt_n?: number; predicted_n?: number; prompt_ms?: number; predicted_ms?: number; predicted_per_second?: number } }
      const timing = result.timings
      return { promptTokens: timing?.prompt_n, outputTokens: timing?.predicted_n,
        promptSeconds: timing?.prompt_ms !== undefined ? timing.prompt_ms / 1000 : undefined,
        generationSeconds: timing?.predicted_ms !== undefined ? timing.predicted_ms / 1000 : undefined,
        tokensPerSecond: timing?.predicted_per_second }
    })
  }

  private localRequest(path: string, body?: object, signal = AbortSignal.timeout(30_000)) {
    return providerRequest(this.localUrl() + path, {
      method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined, signal,
    })
  }

  async localList(): Promise<LocalModel[]> {
    const [tags, ps] = await Promise.all([this.localRequest('/api/tags'), this.localRequest('/api/ps')])
    const [library, loaded] = await Promise.all([tags.json(), ps.json()]) as [{ models?: LocalTag[] }, { models?: LocalTag[] }]
    const running = new Map((loaded.models ?? []).map((item) => [item.name, item]))
    return (library.models ?? []).map((item) => ({
      name: item.name, bytes: item.size ?? 0, family: item.details?.family, format: item.details?.format,
      quantization: item.details?.quantization_level, loaded: running.has(item.name),
      vram: running.get(item.name)?.size_vram, context: running.get(item.name)?.context_length,
    }))
  }

  async pull(name: string, notify: (event: LocalModelEvent) => void): Promise<void> {
    if (!modelId.test(name) || this.pulls.has(name)) throw new VectorError('Enter an Ollama model name that is not already downloading.')
    const controller = new AbortController()
    this.pulls.set(name, controller)
    try {
      let complete = false
      const response = await this.localRequest('/api/pull', { model: name, stream: true }, controller.signal)
      for await (const msg of readEvents(response, true)) {
        if (msg.error) throw new VectorError('Ollama could not download this model. Check the model name and available disk space.')
        const status = String(msg.status ?? 'Downloading').slice(0, 120)
        complete ||= status === 'success'
        notify({ name, status, completed: typeof msg.completed === 'number' ? msg.completed : undefined,
          total: typeof msg.total === 'number' ? msg.total : undefined })
      }
      if (!complete) throw new VectorError('The model download did not complete.')
    } catch (error) {
      if (!controller.signal.aborted) throw error
    } finally {
      this.pulls.delete(name)
    }
  }

  cancelPull(name: string): void { this.pulls.get(name)?.abort() }

  async importGguf(path: string, notify: (event: LocalModelEvent) => void): Promise<LocalModel[]> {
    const filename = basename(path)
    if (extname(filename).toLowerCase() !== '.gguf') throw new VectorError('Select a GGUF model file.')
    if (/-\d{5}-of-\d{5}\.gguf$/i.test(filename)) throw new VectorError('This import requires a single-file GGUF. A split model needs every shard.')
    const name = `vector-${filename.slice(0, -5).toLowerCase().replace(/[^a-z0-9._-]/g, '-').slice(0, 75)}`
    if (this.pulls.has(name)) throw new VectorError('This model is already being imported.')
    if ((await this.localList()).some((item) => item.name === `${name}:latest` || item.name === name)) {
      throw new VectorError('A local model with this import name already exists.')
    }
    const file = await open(path, 'r')
    const controller = new AbortController()
    this.pulls.set(name, controller)
    const signal = controller.signal
    try {
      const stat = await file.stat()
      const head = await file.read(Buffer.alloc(8), 0, 8, 0)
      if (!stat.isFile() || head.bytesRead !== 8 || head.buffer.toString('ascii', 0, 4) !== 'GGUF' ||
          ![2, 3].includes(head.buffer.readUInt32LE(4))) throw new VectorError('The selected file is not a compatible GGUF model.')
      return await this.createOllamaModel(name, [{ path, file: filename, size: stat.size }], signal, notify)
    } finally {
      this.pulls.delete(name)
      await file.close()
    }
  }

  async importModelDirectory(path: string, notify: (value: LocalModelEvent) => void): Promise<LocalModel[]> {
    const entries = await readdir(path, { withFileTypes: true })
    const configs = entries.filter((item) => item.isFile() && modelConfigFiles.has(item.name))
    const weights = entries.filter((item) => item.isFile() && /^[A-Za-z0-9_.-]+\.safetensors$/.test(item.name))
    if (!configs.some((item) => item.name === 'config.json') || !weights.length ||
        !configs.some((item) => ['tokenizer.json', 'tokenizer.model', 'vocab.json'].includes(item.name))) {
      throw new VectorError('Choose a complete Safetensors folder with model configuration and tokenizer files.')
    }
    const manifest = await stat(join(path, 'config.json'))
    if (manifest.size > 1024 * 1024) throw new VectorError('The model configuration is too large.')
    const config = JSON.parse(await readFile(join(path, 'config.json'), 'utf8')) as { model_type?: string; auto_map?: unknown }
    if (config.auto_map || !['llama', 'mistral', 'gemma', 'gemma2', 'phi3'].includes(config.model_type ?? '')) {
      throw new VectorError('This architecture is not supported by the built-in Safetensors import. Use a compatible GGUF file.')
    }
    const name = `vector-${basename(path).toLowerCase().replace(/[^a-z0-9._-]/g, '-').slice(0, 75)}`
    if (this.pulls.has(name) || (await this.localList()).some((item) => item.name === `${name}:latest` || item.name === name)) {
      throw new VectorError('This local model name is already in use.')
    }
    const controller = new AbortController()
    this.pulls.set(name, controller)
    try {
      const available = []
      for (const item of [...configs, ...weights]) {
        const filePath = join(path, item.name)
        const size = (await stat(filePath)).size
        if (item.name.endsWith('.safetensors')) {
          const handle = await open(filePath, 'r')
          try {
            const { buffer, bytesRead } = await handle.read(Buffer.alloc(9), 0, 9, 0)
            const length = Number(buffer.readBigUInt64LE(0))
            if (bytesRead !== 9 || buffer[8] !== 123 || length > Math.min(size - 8, 100_000_000)) {
              throw new VectorError('A Safetensors weight file has an invalid header.')
            }
          } finally { await handle.close() }
        }
        available.push({ path: filePath, file: item.name, size })
      }
      return await this.createOllamaModel(name, available, controller.signal, notify)
    } finally { this.pulls.delete(name) }
  }

  private async createOllamaModel(name: string, inputs: Array<{ path: string; file: string; size: number }>, signal: AbortSignal, notify: (event: LocalModelEvent) => void) {
    const entries: Record<string, string> = {}
    for (const file of inputs) {
      const hash = createHash('sha256')
      let completed = 0
      let last = 0
      for await (const chunk of createReadStream(file.path, { signal })) {
        hash.update(chunk)
        completed += chunk.length
        if (Date.now() - last > 150) {
          notify({ name, status: `Checking ${file.file}`, completed, total: file.size })
          last = Date.now()
        }
      }
      const digest = `sha256:${hash.digest('hex')}`
      notify({ name, status: `Importing ${file.file}` })
      const url = `${this.localUrl()}/api/blobs/${digest}`
      const response = await fetch(url, { method: 'HEAD', redirect: 'error', signal })
      if (response.status === 404) {
        const upload = await providerRequest(url, {
          method: 'POST', headers: { 'content-length': String(file.size), 'content-type': 'application/octet-stream' },
          body: Readable.toWeb(createReadStream(file.path, { signal })) as ReadableStream<Uint8Array>, signal, duplex: 'half',
        } as RequestInit)
        await upload.body?.cancel()
      } else if (!response.ok) throw new VectorError('Ollama could not check the model file.')
      entries[file.file] = digest
    }
    const response = await this.localRequest('/api/create', { model: name, files: entries, stream: true }, signal)
    let complete = false
    for await (const message of readEvents(response, true)) {
      if (message.error) throw new VectorError('Ollama could not import these weights. Check the architecture and backend version.')
      const status = String(message.status ?? 'Importing model').slice(0, 120)
      complete ||= status === 'success'
      notify({ name, status })
    }
    if (!complete) throw new VectorError('The import did not complete.')
    return this.localList()
  }

  async localChoose(name: string): Promise<ModelRef> {
    if (!modelId.test(name)) throw new VectorError('Enter a valid model name.')
    const response = await this.localRequest('/api/show', { model: name })
    const detail = await response.json() as { capabilities?: string[]; model_info?: Record<string, unknown> }
    if (detail.capabilities && !detail.capabilities.includes('completion')) throw new VectorError('This model does not support text generation.')
    const model = { id: name, name, images: detail.capabilities?.includes('vision') ?? false }
    let profile = this.store.profiles().find((item) => item.kind === 'ollama')
    if (!profile) {
      this.saveProfile({ name: 'Ollama', kind: 'ollama', baseUrl: this.localUrl() })
      profile = this.store.profiles().find((item) => item.kind === 'ollama')
    }
    if (!profile) throw new VectorError('The Ollama provider could not be created.')
    if (!profile.models.some((item) => item.id === name)) this.saveModel(profile.id, model)
    const ref = { providerId: profile.id, modelId: name }
    this.store.setDefaultModel(ref)
    return ref
  }

  async localLoad(name: string, load: boolean): Promise<LocalModel[]> {
    if (!modelId.test(name)) throw new VectorError('Enter a valid model name.')
    const result = await this.localRequest('/api/generate', { model: name, stream: false, keep_alive: load ? -1 : 0 }, AbortSignal.timeout(180_000))
    await result.body?.cancel()
    return this.localList()
  }

  async localBenchmark(name: string): Promise<LocalStats> {
    if (!modelId.test(name)) throw new VectorError('Enter a valid model name.')
    const response = await this.localRequest('/api/generate', { model: name, stream: false,
      prompt: 'List ten practical ways to organize a small bookshelf. Use one sentence per item.',
      options: { num_predict: 96, temperature: 0, seed: 42 } }, AbortSignal.timeout(180_000))
    const result = await response.json() as { prompt_eval_count?: number; eval_count?: number; prompt_eval_duration?: number; eval_duration?: number }
    const generationSeconds = result.eval_duration === undefined ? undefined : result.eval_duration / 1e9
    return { promptTokens: result.prompt_eval_count, outputTokens: result.eval_count,
      promptSeconds: result.prompt_eval_duration === undefined ? undefined : result.prompt_eval_duration / 1e9,
      generationSeconds, tokensPerSecond: generationSeconds && result.eval_count !== undefined ? result.eval_count / generationSeconds : undefined }
  }
}

export function registerVector(workspace: VectorWorkspace, isMain: (event: IpcMainInvokeEvent) => boolean): void {
  // This channel is only used from the app's main frame. Key bytes never appear in results or events.
  ipcMain.handle('vector:request', async (event, op: string, arg: any) => {
    if (!isMain(event)) throw new VectorError('The workspace is available from the main application window.')
    try {
      const localNotice = (value: LocalModelEvent) => {
        if (!event.sender.isDestroyed()) event.sender.send('vector:local', value)
      }
      switch (op) {
        case 'profiles': return workspace.profiles()
        case 'profile.save': return workspace.saveProfile(arg)
        case 'profile.delete': workspace.store.deleteProfile(arg); return workspace.profiles()
        case 'model.save': return workspace.saveModel(arg.id, arg.model)
        case 'model.default':
          if (arg) workspace.resolve(arg)
          workspace.store.setDefaultModel(arg)
          return workspace.store.defaultModel()
        case 'key.add': return await workspace.addKey(arg.id, arg.label, arg.value)
        case 'key.select': {
          const profile = workspace.profile(arg.id)
          if (!profile.keys.some((key) => key.id === arg.keyId)) throw new VectorError('The key is no longer available for this endpoint.')
          workspace.store.saveProfile({ ...profile, keyId: arg.keyId })
          return workspace.profiles()
        }
        case 'key.delete': workspace.store.deleteKey(workspace.profile(arg.id), arg.keyId); return workspace.profiles()
        case 'discover': return await workspace.discover(arg)
        case 'test': {
          const profile = workspace.profile(arg)
          const models = await discoverModels(profile, await workspace.credential(profile))
          return models.length
        }
        case 'chats': return workspace.store.chatList(typeof arg === 'string' ? arg : '')
        case 'chat': return workspace.store.chat(arg)
        case 'chat.default': return workspace.store.defaultModel()
        case 'agents.default': return workspace.store.defaultModel('agents')
        case 'agents.default.save':
          if (arg) workspace.resolve(arg)
          workspace.store.setDefaultModel(arg, 'agents')
          return workspace.store.defaultModel('agents')
        case 'desktop.default': return workspace.store.defaultModel('desktop')
        case 'desktop.default.save':
          if (arg && !workspace.resolve(arg).model.desktopTools) throw new VectorError('Enable OS Agent tools for this model first.')
          workspace.store.setDefaultModel(arg, 'desktop')
          return workspace.store.defaultModel('desktop')
        case 'chat.start': return workspace.start(arg, (value) => {
          if (!event.sender.isDestroyed()) event.sender.send('vector:chat', value)
        })
        case 'chat.stop': workspace.stop(arg); return workspace.store.chat(arg)
        case 'chat.delete': workspace.stop(arg); workspace.store.deleteChat(arg); return
        case 'local.list': return await workspace.localList()
        case 'local.pull': return await workspace.pull(arg, (value) => {
          if (!event.sender.isDestroyed()) event.sender.send('vector:local', value)
        })
        case 'local.cancel': workspace.cancelPull(arg); return
        case 'managed.cancel': workspace.cancelManaged(); return
        case 'managed.list': return workspace.managedList()
        case 'managed.download': return await workspace.managedDownload(arg, localNotice)
        case 'managed.configure': return workspace.managedConfigure(arg)
        case 'managed.remove': return workspace.managedRemove(arg)
        case 'managed.load': return await workspace.managedLoad(arg.id, arg.load, localNotice)
        case 'managed.benchmark': return await workspace.managedBenchmark(arg, localNotice)
        case 'managed.endpoint': return await workspace.managedEndpoint(arg, localNotice)
        case 'managed.gpus': return await workspace.gpuInfo()
        case 'managed.choose': {
          const ref = { providerId: llamaProviderId, modelId: String(arg) }
          workspace.resolve(ref)
          workspace.store.setDefaultModel(ref)
          return ref
        }
        case 'local.import': {
          const importModel = (path: string) => arg?.runtime === 'ollama' ? workspace.importGguf(path, localNotice) : workspace.managedImport(path)
          if (typeof arg?.path === 'string' && arg.path) return await importModel(arg.path)
          const owner = BrowserWindow.fromWebContents(event.sender)
          if (!owner) return undefined
          const result = await dialog.showOpenDialog(owner, { properties: ['openFile'], filters: [{ name: 'GGUF model', extensions: ['gguf'] }] })
          return result.canceled ? undefined : await importModel(result.filePaths[0])
        }
        case 'local.import-directory': {
          const owner = BrowserWindow.fromWebContents(event.sender)
          if (!owner) return undefined
          const result = await dialog.showOpenDialog(owner, { properties: ['openDirectory'], title: 'Import a Safetensors model directory' })
          return result.canceled ? undefined : await workspace.importModelDirectory(result.filePaths[0], localNotice)
        }
        case 'local.choose': return await workspace.localChoose(arg)
        case 'local.load': return await workspace.localLoad(arg.name, arg.load)
        case 'local.benchmark': return await workspace.localBenchmark(arg)
        case 'local.hardware': return workspace.hardware()
        default: throw new VectorError('Unknown workspace operation.')
      }
    } catch (error) {
      throw new Error(error instanceof VectorError ? error.message : 'The workspace could not complete the operation.')
    }
  })
}
