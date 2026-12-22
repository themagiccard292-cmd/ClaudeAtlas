import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { discoverModels } from './discover'
import { generate } from './generate'
import { endpoint, VectorError } from './http'
import { LocalModels } from './local'
import { listPrice } from './prices'
import { SECTIONS, VectorStore, type StoredMessage } from './store'
import { PROVIDERS, type ChatOptions, type GenerationInput, type LocalModelEvent, type ModelRef, type ProviderDraft, type ProviderProfile, type Section, type StepResult, type ToolSpec, type Turn, type VectorAttachment, type VectorChat, type VectorChatEvent, type VectorMessage, type VectorModel } from './types'

/** The operating system's own encryption (Credential Manager / keyring). Behind an interface so the engine can be tested without Electron. */
export interface Vault {
  problem(): Promise<string | undefined>
  seal(text: string): Promise<Buffer>
  open(sealed: Buffer): Promise<string>
}

const MAX_TEXT = 400_000
const IMAGE = 8 * 1024 * 1024
const PDF = 16 * 1024 * 1024
const TEXT_FILE = 1024 * 1024
const IMAGES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const PDF_KINDS = ['openai', 'anthropic', 'gemini', 'openrouter']
const MODEL_ID = /^[\w.:/@+\-~]{1,255}$/
export const LLAMA_ID = 'llama-local'

function checkFiles(value: unknown): VectorAttachment[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 10) throw new VectorError('Attach up to 10 files to one message.')
  return value.map((f: Partial<VectorAttachment>) => {
    if (typeof f?.name !== 'string' || typeof f.type !== 'string' || typeof f.data !== 'string' || !f.data) throw new VectorError('That file could not be read.')
    const name = f.name.replace(/[\x00-\x1f]/g, '').slice(0, 180) || 'file'
    const limit = IMAGES.includes(f.type) ? IMAGE : f.type === 'application/pdf' ? PDF : TEXT_FILE
    if (limit === TEXT_FILE && f.type !== 'text/plain') throw new VectorError(`“${name}” isn’t a kind of file a chat can read. Use pictures, PDFs or text files.`)
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(f.data)) throw new VectorError(`“${name}” could not be read.`)
    const bytes = Buffer.from(f.data, 'base64')
    if (bytes.length > limit) throw new VectorError(`“${name}” is too big. Pictures can be up to 8 MB, PDFs 16 MB and text files 1 MB.`)
    if (limit === TEXT_FILE && (bytes.includes(0) || bytes.toString('utf8').includes('\uFFFD'))) throw new VectorError(`“${name}” isn’t a text file.`)
    return { name, type: f.type, data: f.data }
  })
}

/** Rough size in tokens. Used to leave out the oldest messages before a request would be refused; the real count comes back from the provider. */
const roughTokens = (text: string, files: VectorAttachment[] = []) => Math.ceil(Buffer.byteLength(text) / 3.6) + 8 +
  files.reduce((n, f) => n + (f.type.startsWith('image/') ? 1600 : f.type === 'application/pdf' ? Math.ceil(f.data.length / 60) : Math.ceil(f.data.length * 0.75 / 3.6)), 0)

interface RunningChat { controller: AbortController; finish: (status: 'stopped' | 'interrupted') => void }

export class VectorWorkspace {
  private data?: VectorStore
  private closed = false
  private readonly runs = new Map<string, RunningChat>()
  private readonly sessionKeys = new Map<string, { id: string; label: string; scope: string; value: string }[]>()
  private steps = 0
  readonly local: LocalModels

  constructor(private readonly dir: string, private readonly vault: Vault, notify: (e: LocalModelEvent) => void = () => undefined) {
    this.local = new LocalModels(join(dir), () => this.store, vault, notify)
  }

  get store(): VectorStore {
    if (this.closed) throw new VectorError('The app is closing.')
    return this.data ??= new VectorStore(this.dir)
  }
  /** Something is being generated or downloaded: an update must not restart the app now. */
  get busy(): boolean { return this.runs.size > 0 || this.steps > 0 || this.local.busy }

  close(): void {
    if (this.closed) return
    for (const run of [...this.runs.values()]) run.finish('interrupted')
    this.local.close()
    this.closed = true
    this.data?.close()
  }

  // ---------------------------------------------------------------- providers
  private llamaProfile(): ProviderProfile {
    return { id: LLAMA_ID, name: 'This computer', kind: 'llama', baseUrl: '', keys: [], models: this.local.asModels() }
  }
  private stored(id: string): ProviderProfile {
    const p = this.store.profile(id)
    if (!p) throw new VectorError('That provider was removed.')
    const extra = (this.sessionKeys.get(id) ?? []).filter((k) => k.scope === p.baseUrl)
    const keys = [...p.keys, ...extra.map(({ id: kid, label }) => ({ id: kid, label, session: true }))]
    return { ...p, keys, keyId: extra.length && !p.keys.some((k) => k.id === p.keyId) ? (extra.find((k) => k.id === p.keyId) ?? extra.at(-1)!).id : p.keyId }
  }
  profile(id: string): ProviderProfile { return id === LLAMA_ID ? this.llamaProfile() : this.stored(id) }
  profiles(): ProviderProfile[] {
    const local = this.llamaProfile()
    return [...this.store.profiles().map((p) => this.stored(p.id)), ...(local.models.length ? [local] : [])]
  }

  saveProfile(d: ProviderDraft): ProviderProfile {
    if (!Object.hasOwn(PROVIDERS, d.kind)) throw new VectorError('Choose a provider.')
    const name = String(d.name ?? '').trim().slice(0, 60) || PROVIDERS[d.kind].label
    const old = d.id ? this.stored(d.id) : undefined
    if (old && old.kind !== d.kind) throw new VectorError('A provider’s type can’t be changed. Add a new one instead.')
    const baseUrl = endpoint(d.kind, String(d.baseUrl ?? ''))
    const same = old?.baseUrl === baseUrl
    const id = old?.id ?? randomUUID()
    this.store.saveProfile({ id, name, kind: d.kind, baseUrl, models: same ? old.models : [], keyId: same ? old.keyId : undefined })
    return this.stored(id)
  }
  deleteProfile(id: string): void { this.sessionKeys.delete(id); this.store.deleteProfile(id) }

  async addKey(id: string, label: string, value: string, session = false): Promise<void> {
    const before = this.stored(id)
    const key = String(value ?? '').trim()
    if (!key || key.length > 4096 || /[^\x21-\x7e]/.test(key)) throw new VectorError('That doesn’t look like an API key. Copy the whole key, without spaces.')
    const name = String(label ?? '').trim().slice(0, 60) || `Key ${before.keys.length + 1}`
    if (session) {
      const kid = randomUUID()
      this.sessionKeys.set(id, [...(this.sessionKeys.get(id) ?? []), { id: kid, label: name, scope: before.baseUrl, value: key }])
      this.store.saveProfile({ ...before, keyId: kid })
      return
    }
    const problem = await this.vault.problem()
    if (problem) throw new VectorError(problem)
    const sealed = await this.vault.seal(key).catch(() => { throw new VectorError('Your system could not store the key safely, so it was not saved.') })
    const now = this.stored(id)
    if (now.baseUrl !== before.baseUrl) throw new VectorError('The address changed in the meantime. Enter the key again.')
    this.store.addKey(now, name, sealed)
  }
  selectKey(id: string, keyId: string): void {
    const p = this.stored(id)
    if (!p.keys.some((k) => k.id === keyId)) throw new VectorError('That key was removed.')
    this.store.saveProfile({ ...p, keyId })
  }
  deleteKey(id: string, keyId: string): void {
    this.sessionKeys.set(id, (this.sessionKeys.get(id) ?? []).filter((k) => k.id !== keyId))
    this.store.deleteKey(this.stored(id), keyId)
  }

  async credential(p: ProviderProfile): Promise<string | undefined> {
    const temp = this.sessionKeys.get(p.id)?.find((k) => k.id === p.keyId && k.scope === p.baseUrl)
    if (temp) return temp.value
    const sealed = this.store.key(p)
    if (!sealed) {
      if (p.kind !== 'llama' && PROVIDERS[p.kind].key === 'required') throw new VectorError(`Add an API key for ${p.name} first (API Providers).`)
      return undefined
    }
    return this.vault.open(sealed).catch(() => { throw new VectorError(`Your system would not unlock the saved key for ${p.name}. Unlock your keyring, or add the key again.`) })
  }

  async discover(id: string): Promise<{ profile: ProviderProfile; found: number }> {
    const before = this.stored(id)
    const found = await discoverModels(before, await this.credential(before))
    const now = this.stored(id)
    if (now.baseUrl !== before.baseUrl) throw new VectorError('The address changed in the meantime. Try again.')
    const kept = now.models.filter((m) => m.manual)
    const merged = [...found.filter((m) => !kept.some((k) => k.id === m.id)), ...kept].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    if (found.length) this.store.saveProfile({ ...now, models: merged })
    return { profile: this.stored(id), found: found.length }
  }

  saveModel(id: string, m: VectorModel): void {
    const modelId = String(m?.id ?? '').trim()
    if (!MODEL_ID.test(modelId)) throw new VectorError('Enter the model’s ID exactly as the provider writes it.')
    if (m.context !== undefined && (!Number.isInteger(m.context) || m.context < 512 || m.context > 20_000_000)) throw new VectorError('The context size should be a number of tokens, from 512.')
    for (const price of [m.inputPrice, m.outputPrice]) if (price !== undefined && (!Number.isFinite(price) || price < 0 || price > 1)) throw new VectorError('Enter prices in US dollars per million tokens.')
    const p = this.stored(id)
    const known = p.kind === 'llama' ? undefined : listPrice(p.kind, modelId)
    const next: VectorModel = { id: modelId, name: String(m.name ?? '').trim().slice(0, 128) || modelId, images: m.images === true, tools: m.tools === true, context: m.context, maxOutput: m.maxOutput,
      inputPrice: m.inputPrice ?? known?.input, outputPrice: m.outputPrice ?? known?.output, manual: true }
    this.store.saveProfile({ ...p, models: [...p.models.filter((x) => x.id !== modelId), next].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })) })
  }
  deleteModel(id: string, modelId: string): void {
    const p = this.stored(id)
    this.store.saveProfile({ ...p, models: p.models.filter((m) => m.id !== modelId) })
    for (const s of SECTIONS) { const d = this.store.defaultModel(s); if (d?.providerId === id && d.modelId === modelId) this.store.setDefaultModel(undefined, s) }
  }

  defaults(): Partial<Record<Section, ModelRef>> {
    const out: Partial<Record<Section, ModelRef>> = {}
    for (const s of SECTIONS) { const d = this.store.defaultModel(s); if (d && this.find(d)) out[s] = d }
    return out
  }
  setDefault(section: Section, ref?: ModelRef): void {
    if (!SECTIONS.includes(section)) throw new VectorError('Unknown section.')
    if (ref) {
      const { model } = this.resolve(ref)
      if (section !== 'chat' && !usesTools(model)) throw new VectorError(`${model.name} can’t use tools, so it can’t run ${section === 'agents' ? 'agents' : 'the OS Agent'}. If that’s wrong, switch on “Can use tools” for it under API Providers.`)
    }
    this.store.setDefaultModel(ref && { providerId: ref.providerId, modelId: ref.modelId }, section)
  }

  private find(ref: ModelRef): { profile: ProviderProfile; model: VectorModel } | undefined {
    if (ref.providerId !== LLAMA_ID && !this.store.profile(ref.providerId)) return undefined
    const profile = this.profile(ref.providerId)
    const model = profile.models.find((m) => m.id === ref.modelId)
    return model && { profile, model }
  }
  resolve(ref: ModelRef): { profile: ProviderProfile; model: VectorModel } {
    const hit = ref && typeof ref === 'object' ? this.find(ref) : undefined
    if (!hit) throw new VectorError('That model isn’t available any more. Choose another one.')
    return hit
  }
  /** For Agents and OS Agent. An account agent may have been made on another computer, where the same provider has another id
   *  (and a model file another one): use this computer's own copy of that model when there is exactly one. */
  private resolveWork(ref: ModelRef & { name?: string }): { profile: ProviderProfile; model: VectorModel } {
    const hit = ref && typeof ref === 'object' ? this.find(ref) : undefined
    if (hit) return hit
    const same = this.profiles().flatMap((profile) => profile.models
      .filter((m) => usesTools(m) && (ref?.providerId === LLAMA_ID ? profile.kind === 'llama' && !!ref.name && m.name === ref.name : profile.kind !== 'llama' && m.id === ref?.modelId))
      .map((model) => ({ profile, model })))
    if (same.length === 1) return same[0]
    const name = String(ref?.name || ref?.modelId || 'its model').slice(0, 120)
    throw new VectorError(same.length ? `“${name}” is in more than one place on this computer. Open the agent here and choose which one to use.`
      : `“${name}” isn’t on this computer, or “Can use tools” is off for it. Add it under ${ref?.providerId === LLAMA_ID ? 'Local Models' : 'API Providers'} on the computer that runs this, or choose another model.`)
  }

  /** Runs `fn` against the right server: a cloud provider with its key, or the local engine (started when needed). */
  private async infer<T>(profile: ProviderProfile, model: VectorModel, signal: AbortSignal, fn: (at: ProviderProfile, m: VectorModel, key?: string) => Promise<T>): Promise<T> {
    if (profile.kind === 'llama') return this.local.use(model.id, signal, (w) => fn({ ...profile, baseUrl: w.url }, model, w.key))
    const key = await this.credential(profile)
    signal.throwIfAborted()
    return fn(profile, model, key)
  }

  // ---------------------------------------------------------------- one step for the Python tool loop (Agents, OS Agent)
  async step(input: { ref: ModelRef & { name?: string }; instructions: string; tools: ToolSpec[]; turns: Turn[]; maxOutput?: number }, signal: AbortSignal, onDelta?: (t: string) => void): Promise<StepResult & { context?: number; model: string }> {
    const { profile, model } = this.resolveWork(input.ref)
    if (!usesTools(model) && input.tools?.length) throw new VectorError(`${model.name} can’t use tools. Choose a model that can.`)
    const turns = model.images ? input.turns : input.turns.map((t) => (t.role === 'tool' && t.image ? { ...t, image: undefined, text: `${t.text}\n(A picture was returned, but this model can’t see pictures.)` } : t))
    this.steps++
    try {
      const r = await this.infer(profile, model, signal, (at, m, key) => generate(at, m, key, turns, { instructions: input.instructions, tools: input.tools, maxOutput: input.maxOutput, signal, onDelta }))
      this.store.addUsage(profile, model.id, r.usage, isFree(profile))
      return { ...r, context: model.context, model: model.name }
    } catch (error) {
      if (error instanceof VectorError) throw error
      throw new VectorError(signal.aborted ? 'Stopped.' : 'The model’s answer was interrupted. Check the connection and try again.')
    } finally { this.steps-- }
  }
  describe(ref: ModelRef & { name?: string }): { name: string; provider: string; images: boolean; tools: boolean; context?: number; local: boolean } {
    const { profile, model } = this.resolveWork(ref)
    return { name: model.name, provider: profile.name, images: model.images, tools: usesTools(model), context: model.context, local: isFree(profile) }
  }

  // ---------------------------------------------------------------- chats
  renameChat(id: string, title: string): void {
    const info = this.store.chatInfo(id)
    const t = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
    if (info && t) this.store.saveChat({ ...info, title: t })
  }
  saveOptions(id: string, o: ChatOptions & { model?: ModelRef }): void {
    const info = this.store.chatInfo(id)
    if (info) this.store.saveChat({ ...info, ...checkOptions(o), model: o.model ?? info.model })
  }

  start(input: GenerationInput, notify: (e: VectorChatEvent) => void): VectorChat | undefined {
    const { profile, model } = this.resolve(input.model)
    const opts = checkOptions(input)
    const text = String(input.text ?? '').trim()
    if (text.length > MAX_TEXT) throw new VectorError('That message is too long. Attach the text as a file instead.')
    const id = input.chatId ?? randomUUID()
    if (this.runs.has(id)) throw new VectorError('Wait for the answer to finish, or press Stop first.')
    const old = this.store.chatInfo(id)
    if (input.chatId && !old) throw new VectorError('That chat was deleted.')
    const previous = this.store.messages(id)
    const at = input.replaceFrom ? previous.findIndex((m) => m.id === input.replaceFrom && m.role === 'user') : previous.length
    if (at < 0) throw new VectorError('That message is gone.')
    const attachments = input.replaceFrom ? previous[at].attachments : checkFiles(input.attachments)
    if (!text && !attachments.length) throw new VectorError('Write a message or attach a file.')
    const message: StoredMessage = { id: randomUUID(), role: 'user', text, attachments, status: 'complete' }

    // Everything said so far, minus answers that never arrived; newest first until the model (or the user's own limit) is full.
    const history = previous.slice(0, at).filter((m) => m.role === 'user' || m.text)
    const room = model.context ? model.context - Math.min(opts.maxOutput ?? 4096, Math.floor(model.context / 3)) - roughTokens(opts.instructions) : Infinity
    let used = roughTokens(text, attachments)
    let bytes = attachments.reduce((n, f) => n + f.data.length, 0)
    if (used > room) throw new VectorError(`This message is too long for ${model.name}, which can read about ${model.context?.toLocaleString('en-US')} tokens at once.`)
    const included: StoredMessage[] = []
    for (const m of history.slice(opts.contextTurns > 1 ? -2 * (opts.contextTurns - 1) : history.length).reverse()) {
      used += roughTokens(m.text, m.attachments)
      bytes += m.attachments.reduce((n, f) => n + f.data.length, 0)
      if (used > room || bytes > 28 * 1024 * 1024) break
      included.unshift(m)
    }
    while (included.length && included[0].role !== 'user') included.shift()
    const all = [...included, message]
    if (!model.images && all.some((m) => m.attachments.some((f) => f.type.startsWith('image/')))) throw new VectorError(`${model.name} can’t see pictures. Choose a model that can, or start a new chat without the picture.`)
    if (!PDF_KINDS.includes(profile.kind) && all.some((m) => m.attachments.some((f) => f.type === 'application/pdf'))) throw new VectorError(`${profile.name} can’t read PDFs. Use OpenAI, Claude, Gemini or OpenRouter for this chat, or attach the text instead.`)

    const answer: StoredMessage = { id: randomUUID(), role: 'assistant', text: '', attachments: [], status: 'generating', model: input.model, dropped: history.length - included.length || undefined }
    this.store.transaction(() => {
      this.store.saveChat({ id, updated: Date.now(), title: old?.title ?? (text.replace(/\s+/g, ' ').slice(0, 64) || attachments[0].name), ...opts, model: input.model })
      if (input.replaceFrom) this.store.branch(id, at, previous)
      this.store.saveMessage(id, at, message)
      this.store.saveMessage(id, at + 1, answer)
    })
    const controller = new AbortController()
    const { signal } = controller
    const end = (status: VectorMessage['status']) => {
      if (answer.status !== 'generating') return
      answer.status = status
      this.runs.delete(id)
      try { if (this.store.chatInfo(id)) this.store.saveMessage(id, at + 1, answer) }
      finally { notify({ chatId: id, messageId: answer.id, finished: true }) }
    }
    this.runs.set(id, { controller, finish: (status) => { controller.abort(); end(status) } })
    let saved = Date.now()
    const turns: Turn[] = all.map((m) => (m.role === 'user' ? { role: 'user', text: m.text, attachments: m.attachments } : { role: 'assistant', text: m.text }))
    void this.infer(profile, model, signal, (where, m, key) => generate(where, m, key, turns, { ...opts, signal, onDelta: (delta) => {
      if (answer.status !== 'generating') return
      answer.text += delta
      if (Date.now() - saved > 1500) { this.store.saveMessage(id, at + 1, answer); saved = Date.now() }
      notify({ chatId: id, messageId: answer.id, delta })
    } })).then((r) => {
      this.store.addUsage(profile, model.id, r.usage, isFree(profile))
      answer.usage = r.usage
      answer.stop = r.stop
      if (answer.text || r.stop === 'refusal') return end('complete')
      answer.error = r.stop === 'length' ? 'The model used up its whole answer limit on thinking. Raise the answer limit in the chat options and try again.' : 'The model finished without writing anything. Try again, or choose another model.'
      end('failed')
    }).catch((error: unknown) => {
      if (answer.status !== 'generating') return
      answer.error = error instanceof VectorError ? error.message : 'The connection was lost before the answer was finished.'
      end('failed')
    }).catch(() => undefined) // the app is closing: the message is marked as interrupted at the next start
    return this.store.chat(id)
  }
  stop(id: string): void { this.runs.get(id)?.finish('stopped') }
  running(): string[] { return [...this.runs.keys()] }
}

export const usesTools = (m: VectorModel): boolean => m.tools ?? m.desktopTools ?? false
const isFree = (p: ProviderProfile): boolean => p.kind === 'llama' || p.kind === 'ollama'

function checkOptions(o: ChatOptions): ChatOptions {
  const instructions = String(o.instructions ?? '').trim()
  if (instructions.length > 40_000) throw new VectorError('The instructions are too long (up to 40,000 characters).')
  const range = (v: number | undefined, lo: number, hi: number, what: string) => {
    if (v === undefined || v === null) return undefined
    if (!Number.isFinite(v) || v < lo || v > hi) throw new VectorError(`${what} must be between ${lo} and ${hi.toLocaleString('en-US')}.`)
    return v
  }
  return { instructions, contextTurns: Math.round(range(o.contextTurns, 1, 1000, 'Messages to remember') ?? 1000), temperature: range(o.temperature, 0, 2, 'Creativity'),
    topP: range(o.topP, 0.01, 1, 'Top-p'), maxOutput: o.maxOutput ? Math.round(range(o.maxOutput, 16, 200_000, 'The answer limit') ?? 0) : undefined }
}
