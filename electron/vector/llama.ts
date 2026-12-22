import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import * as net from 'node:net'
import { freemem } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { gb, type ManagedGguf } from './gguf'
import { VectorError } from './http'
import type { LocalModelEvent } from './types'

/** The official llama.cpp build this app runs, pinned by version and checksum. Vulkan covers NVIDIA, AMD and Intel cards with one download. */
const RELEASE = 'b13558'
type Backend = 'cpu' | 'vulkan'
const ASSETS = {
  win32: {
    cpu: ['win-cpu-x64.zip', '4eb43304af9c3005fdc03507f0a170a9cf8f253c9a7d23383911b67d39b576e9'],
    vulkan: ['win-vulkan-x64.zip', 'f4dd8333752e84e8a2c8a25ad7b920d19a6acdcd1fbbbe79a3452550af87fae5'],
  },
  linux: {
    cpu: ['ubuntu-x64.tar.gz', '4497ece01e2e7af8559e07cd08c2f69d897534445e01dce211b3e8ee09abff3b'],
    vulkan: ['ubuntu-vulkan-x64.tar.gz', 'd1c86860ed2cca47b2081125a67c586e7270bb2ae53b283a7ab5665de785fbca'],
  },
} as const

export interface Worker { id: string; name: string; child: ChildProcess; url: string; key: string; backend: Backend; context: number }
type Notify = (e: LocalModelEvent) => void

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))
const freePort = () => new Promise<number>((resolve, reject) => {
  const s = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)) })
})

async function findServer(root: string): Promise<string | undefined> {
  const binary = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'
  for (const e of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (e.isFile() && e.name === binary) return join(root, e.name)
    if (e.isDirectory()) { const hit = await findServer(join(root, e.name)); if (hit) return hit }
  }
  return undefined
}

/** Turns the engine's own last words into something a person can act on. */
export function explain(tail: string, model: { name: string; architecture?: string }): string {
  if (/unknown (model )?architecture|unsupported model architecture/i.test(tail)) return `“${model.name}” is a kind of model (${model.architecture ?? 'unknown'}) the built-in engine can’t run yet.`
  if (/out of (device |host )?memory|failed to allocate|unable to allocate|cannot allocate|ErrorOut|bad_alloc/i.test(tail)) return `“${model.name}” didn’t fit in memory. Use a smaller version of the model, lower its context size, or close other programs.`
  if (/tensor .*(not within|missing|out of bounds)|corrupt|invalid magic|unexpected(ly)? end/i.test(tail)) return `“${model.name}” looks damaged. Download it again.`
  if (/GLIBC|error while loading shared libraries|cannot open shared object/i.test(tail)) return 'The built-in engine can’t start on this system: a system library is missing or too old.'
  return `“${model.name}” could not be loaded. The engine stopped while starting.`
}

/** Runs one model at a time in its own process, so nothing it does can freeze or crash the app. */
export class LlamaRuntime {
  private worker?: Worker
  private starting?: { id: string; promise: Promise<Worker>; abort: AbortController }
  private uses = 0
  private idle: (() => void)[] = []

  constructor(private readonly root: string, private readonly hasGpu: () => Promise<boolean>) {}

  get active(): Worker | undefined { return this.worker }
  get loading(): string | undefined { return this.starting?.id }
  get busy(): boolean { return this.uses > 0 || !!this.starting }
  gpuReady(): Promise<boolean> { return findServer(join(this.root, `llama-${RELEASE}-vulkan`)).then(Boolean) }

  stop(force = false): void {
    if (!force && this.uses) throw new VectorError('This model is answering right now. Stop the answer first.')
    this.starting?.abort.abort()
    this.worker?.child.kill()
    this.worker = undefined
  }

  /** Loads the model if needed (waiting for another one to finish answering first) and keeps it loaded while `fn` runs. */
  async use<T>(model: ManagedGguf, signal: AbortSignal, notify: Notify, fn: (w: Worker) => Promise<T>): Promise<T> {
    while (this.worker?.id !== model.id && (this.uses > 0 || (this.starting && this.starting.id !== model.id))) {
      signal.throwIfAborted()
      if (this.starting) await this.starting.promise.catch(() => undefined)
      else await new Promise<void>((r) => { this.idle.push(r); signal.addEventListener('abort', () => r(), { once: true }) })
    }
    signal.throwIfAborted()
    const worker = await this.load(model, notify)
    this.uses++
    try { signal.throwIfAborted(); return await fn(worker) }
    finally { if (--this.uses === 0) this.idle.splice(0).forEach((r) => r()) }
  }

  async load(model: ManagedGguf, notify: Notify): Promise<Worker> {
    if (this.worker?.id === model.id) return this.worker
    if (this.starting) {
      if (this.starting.id === model.id) return this.starting.promise
      throw new VectorError('Another model is still loading.')
    }
    this.stop()
    const abort = new AbortController()
    const promise = this.startBest(model, notify, abort.signal).catch((error: unknown) => {
      throw abort.signal.aborted ? new VectorError('Loading was cancelled.') : error instanceof VectorError ? error : new VectorError(`“${model.name}” could not be loaded. Check your internet connection (the engine is downloaded once) and free disk space.`)
    })
    this.starting = { id: model.id, promise, abort }
    try { return await promise }
    finally { this.starting = undefined; notify({ name: model.name, status: '', done: true }) }
  }

  private async startBest(model: ManagedGguf, notify: Notify, signal: AbortSignal): Promise<Worker> {
    if (model.backend !== 'cpu' && (model.backend === 'vulkan' || await this.hasGpu())) {
      try { return await this.start(model, 'vulkan', notify, signal) }
      catch (error) {
        if (signal.aborted || model.backend === 'vulkan') throw error
        notify({ name: model.name, status: 'The graphics card could not be used. Trying the processor instead' })
      }
    }
    return this.start(model, 'cpu', notify, signal)
  }

  private async install(backend: Backend, signal: AbortSignal, notify: Notify): Promise<string> {
    const { platform } = process
    if (process.arch !== 'x64' || (platform !== 'win32' && platform !== 'linux')) throw new VectorError('The built-in engine runs on 64-bit Intel/AMD computers with Windows or Linux. On this one, use Ollama instead.')
    const dest = join(this.root, `llama-${RELEASE}-${backend}`)
    const existing = await findServer(dest)
    if (existing) return existing
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const temp = await mkdtemp(join(this.root, 'runtime-download-'))
    try {
      const [asset, expected] = ASSETS[platform][backend]
      const file = `llama-${RELEASE}-bin-${asset}`
      const archive = join(temp, file)
      const response = await fetch(`https://github.com/ggml-org/llama.cpp/releases/download/${RELEASE}/${file}`, { signal })
      if (!response.ok || !response.body) throw new VectorError('The engine (llama.cpp) could not be downloaded from GitHub. Try again later.')
      const hash = createHash('sha256')
      const total = Number(response.headers.get('content-length')) || undefined
      let completed = 0, last = 0
      const meter = new Transform({ transform(chunk: Buffer, _e, cb) {
        hash.update(chunk)
        completed += chunk.length
        if (Date.now() - last > 200) { last = Date.now(); notify({ name: 'Engine (one-time download)', status: 'Downloading', completed, total }) }
        cb(completed > 200_000_000 ? new VectorError('The engine download was larger than expected, so it was stopped.') : null, chunk)
      } })
      await pipeline(Readable.fromWeb(response.body as never), meter, createWriteStream(archive), { signal })
      notify({ name: 'Engine (one-time download)', status: '', done: true })
      if (hash.digest('hex') !== expected) throw new VectorError('The engine download didn’t match its checksum, so it was thrown away. Try again.')
      const staged = join(temp, 'engine')
      await mkdir(staged)
      // tar opens both formats: it is part of every Linux and of Windows 10 and later
      const tar = platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
      await new Promise<void>((resolve, reject) => {
        const p = spawn(tar, ['-xf', archive, '-C', staged], { signal, stdio: 'ignore', windowsHide: true })
        p.once('error', reject)
        p.once('exit', (code) => (code === 0 ? resolve() : reject(new VectorError('The engine could not be unpacked. Check your free disk space.'))))
      })
      if (!await findServer(staged)) throw new VectorError('The engine download was incomplete. Try again.')
      await rm(dest, { recursive: true, force: true })
      await rename(staged, dest)
      return (await findServer(dest))!
    } finally { await rm(temp, { recursive: true, force: true }).catch(() => undefined) }
  }

  private async start(model: ManagedGguf, backend: Backend, notify: Notify, signal: AbortSignal): Promise<Worker> {
    const file = await stat(model.path).catch(() => undefined)
    if (!file?.isFile()) throw new VectorError(`The file of “${model.name}” was moved or deleted. Add it again.`)
    if (backend === 'cpu' && model.bytes > freemem()) throw new VectorError(`“${model.name}” needs ${gb(model.bytes)} of free memory and only ${gb(freemem())} is free. Close other programs or use a smaller version of the model.`)
    const exe = await this.install(backend, signal, notify)
    signal.throwIfAborted()
    const port = await freePort()
    const key = randomBytes(32).toString('hex')
    const keyFile = join(this.root, `worker-${randomUUID()}.key`)
    await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 })
    notify({ name: model.name, status: backend === 'cpu' ? 'Loading on the processor' : 'Loading on the graphics card' })
    const args = ['--model', model.path, '--alias', model.id, '--host', '127.0.0.1', '--port', String(port), '--api-key-file', keyFile, '--no-webui', '--jinja',
      '--ctx-size', String(model.context), '--parallel', '1', '--gpu-layers', backend === 'cpu' ? '0' : model.gpuLayers === undefined ? 'auto' : String(model.gpuLayers), ...(model.vision ? ['--mmproj', model.vision] : [])]
    const child = spawn(exe, args, { cwd: dirname(exe), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    const worker: Worker = { child, id: model.id, name: model.name, url: `http://127.0.0.1:${port}/v1`, key, backend, context: model.context }
    let tail = '', exited = false
    child.stderr?.on('data', (d: Buffer) => { tail = (tail + d.toString('utf8')).slice(-16_000) }) // must be drained, or the engine blocks once the pipe is full
    const gone = () => { exited = true; if (this.worker === worker) this.worker = undefined; void rm(keyFile, { force: true }).catch(() => undefined) }
    child.once('exit', gone)
    child.once('error', gone)
    try {
      for (const deadline = Date.now() + 600_000; !exited && Date.now() < deadline; await delay(250)) {
        signal.throwIfAborted()
        const r = await fetch(`http://127.0.0.1:${port}/health`, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]) }).catch(() => undefined)
        await r?.body?.cancel()
        if (r?.ok && !exited) { this.worker = worker; return worker }
      }
      throw new VectorError(exited ? explain(tail, model) : `“${model.name}” took more than 10 minutes to load, so it was stopped.`)
    } catch (error) { child.kill(); throw error }
  }
}
