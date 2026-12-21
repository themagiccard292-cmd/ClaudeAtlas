import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { freemem } from 'node:os'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import extract from 'extract-zip'
import { getFreePort } from './backend'
import { VectorError } from './vectorProviders'
import type { LocalModelEvent } from './vectorTypes'

const release = 'b13558'
type Backend = 'cpu' | 'vulkan'
const exec = promisify(execFile)
const runtimeAssets = {
  win32: {
    cpu: ['win-cpu-x64.zip', '4eb43304af9c3005fdc03507f0a170a9cf8f253c9a7d23383911b67d39b576e9'],
    vulkan: ['win-vulkan-x64.zip', 'f4dd8333752e84e8a2c8a25ad7b920d19a6acdcd1fbbbe79a3452550af87fae5'],
  },
  linux: {
    cpu: ['ubuntu-x64.tar.gz', '4497ece01e2e7af8559e07cd08c2f69d897534445e01dce211b3e8ee09abff3b'],
    vulkan: ['ubuntu-vulkan-x64.tar.gz', 'd1c86860ed2cca47b2081125a67c586e7270bb2ae53b283a7ab5665de785fbca'],
  },
} as const

export interface ManagedGguf {
  id: string
  name: string
  path: string
  bytes: number
  context: number
  backend: Backend | 'auto'
  gpuLayers?: number
  kvBytesPerToken?: number
  architecture?: string
  desktopTools?: boolean
}

interface Worker {
  id: string
  child: ChildProcess
  url: string
  key: string
  keyPath: string
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function ggufMetadata(buffer: Buffer): Record<string, number | string> {
  const values: Record<string, number | string> = {}
  let at = 16
  const u32 = () => { const value = buffer.readUInt32LE(at); at += 4; return value }
  const u64 = () => { const value = Number(buffer.readBigUInt64LE(at)); at += 8; return value }
  const string = (keep = true) => {
    const length = u64()
    if (length > buffer.length - at) throw new RangeError('Metadata extends beyond the inspection read.')
    const value = keep ? buffer.toString('utf8', at, at + length) : ''
    at += length
    return value
  }
  const sizes = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8]
  try {
    const count = Math.min(u64(), 16384)
    for (let index = 0; index < count; index++) {
      const key = string()
      const type = u32()
      const wanted = key === 'general.architecture' ||
        /\.(context_length|block_count|embedding_length|attention\.(head_count|head_count_kv|key_length|value_length))$/.test(key)
      if (type === 8) {
        const value = string(wanted)
        if (wanted) values[key] = value
      } else if (type === 9) {
        const element = u32()
        const length = u64()
        if (element === 8 && length <= 2_000_000) {
          for (let i = 0; i < length; i++) string(false)
        } else if (sizes[element]) {
          at += sizes[element] * length
        } else break
      } else if (sizes[type]) {
        if (type === 4 && wanted) { values[key] = u32(); continue }
        at += sizes[type]
      } else break
      if (at >= buffer.length) break
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
  }
  return values
}

async function hasGpu(): Promise<boolean> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name'], { timeout: 5000, windowsHide: true })
      return /NVIDIA|AMD Radeon/i.test(stdout)
    }
    if (process.platform === 'linux') {
      const cards = (await readdir('/sys/class/drm')).filter((name) => /^card\d+$/.test(name))
      const vendors = await Promise.all(cards.map((name) => readFile(join('/sys/class/drm', name, 'device/vendor'), 'utf8').catch(() => '')))
      return vendors.some((vendor) => ['0x1002', '0x10de'].includes(vendor.trim()))
    }
  } catch { /* CPU remains available when the graphics inventory cannot be read. */ }
  return false
}

function runTool(exe: string, args: string[], opts: { cwd?: string; signal?: AbortSignal } = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(exe, args, { ...opts, stdio: 'ignore', windowsHide: true })
    proc.once('error', reject)
    proc.once('exit', (code) => code === 0 ? resolve() : reject(new VectorError('The inference runtime could not be prepared.')))
  })
}

export async function inspectGguf(path: string): Promise<ManagedGguf> {
  if (extname(path).toLowerCase() !== '.gguf') throw new VectorError('Select a GGUF model file.')
  if (/-\d{5}-of-\d{5}\.gguf$/i.test(path)) throw new VectorError('Choose a complete single-file GGUF model.')
  const file = await open(path, 'r')
  try {
    const data = await file.stat()
    const header = await file.read(Buffer.alloc(8), 0, 8, 0)
    if (!data.isFile() || header.bytesRead !== 8 || header.buffer.toString('ascii', 0, 4) !== 'GGUF' ||
      ![2, 3].includes(header.buffer.readUInt32LE(4))) throw new VectorError('The file is not a supported GGUF model.')
    const { buffer, bytesRead } = await file.read(Buffer.alloc(Math.min(data.size, 4 * 1024 * 1024)), 0, Math.min(data.size, 4 * 1024 * 1024), 0)
    const metadata = ggufMetadata(buffer.subarray(0, bytesRead))
    const architecture = String(metadata['general.architecture'] ?? '')
    const info = (key: string) => Number(metadata[architecture + '.' + key])
    const trained = info('context_length')
    const context = Number.isFinite(trained) && trained >= 128 ? Math.min(2048, trained) : 2048
    const dim = info('embedding_length') / info('attention.head_count')
    const layers = info('block_count')
    const kvHeads = info('attention.head_count_kv') || info('attention.head_count')
    const kvBytes = 2 * layers * kvHeads * ((info('attention.key_length') || dim) + (info('attention.value_length') || dim))
    return { id: randomUUID(), name: basename(path, extname(path)), path, bytes: data.size, context, backend: 'auto',
      architecture: architecture || undefined, kvBytesPerToken: Number.isFinite(kvBytes) && kvBytes > 0 ? kvBytes : undefined }
  } finally { await file.close() }
}

async function executableIn(root: string): Promise<string | undefined> {
  const candidates = await readdir(root, { withFileTypes: true }).catch(() => [])
  const binary = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'
  for (const entry of candidates) {
    const path = join(root, entry.name)
    if (entry.isFile() && entry.name === binary) return path
    if (entry.isDirectory()) {
      const found = await executableIn(path)
      if (found) return found
    }
  }
  return undefined
}

export class LlamaRuntime {
  private worker?: Worker
  private starting?: { id: string; promise: Promise<Worker> }
  private job?: AbortController
  private uses = 0
  private gpuProbe?: { at: number; result: Array<{ name: string; total: number; free: number }> }

  constructor(private root: string) {}

  get active(): string | undefined { return this.worker?.id }
  get busy(): boolean { return this.uses > 0 || !!this.job }

  cancel(): void { this.job?.abort() }

  async gpus() {
    if (this.gpuProbe && Date.now() - this.gpuProbe.at < 8000) return this.gpuProbe.result
    const exe = await executableIn(join(this.root, `llama-${release}-vulkan`))
    if (!exe) return []
    try {
      const { stdout, stderr } = await exec(exe, ['--list-devices'], { cwd: dirname(exe), windowsHide: true, timeout: 5000 })
      const result = [...(stdout + '\n' + stderr).matchAll(/^\s*Vulkan\d+: (.+) \((\d+) MiB, (\d+) MiB free\)$/gm)]
        .map((entry) => ({ name: entry[1], total: Number(entry[2]) * 2 ** 20, free: Number(entry[3]) * 2 ** 20 }))
      this.gpuProbe = { at: Date.now(), result }
      return result
    } catch { return [] }
  }

  stop(force = false): void {
    if (!force && this.uses) throw new VectorError('Stop the active model request before unloading.')
    this.job?.abort()
    this.worker?.child.kill()
    this.worker = undefined
  }

  async use<T>(model: ManagedGguf, notify: (e: LocalModelEvent) => void, fn: (worker: Worker) => Promise<T>): Promise<T> {
    const worker = await this.load(model, notify)
    this.uses++
    try { return await fn(worker) }
    finally { this.uses-- }
  }

  async load(model: ManagedGguf, notify: (e: LocalModelEvent) => void): Promise<Worker> {
    if (this.worker?.id === model.id) return this.worker
    if (this.starting) {
      if (this.starting.id === model.id) return this.starting.promise
      throw new VectorError('Wait for the other model to finish loading.')
    }
    this.stop()
    const controller = new AbortController()
    this.job = controller
    const promise = this.startAuto(model, notify, controller.signal)
    this.starting = { id: model.id, promise }
    try { return await promise }
    finally { this.starting = undefined; this.job = undefined }
  }

  private async startAuto(model: ManagedGguf, notify: (e: LocalModelEvent) => void, signal: AbortSignal): Promise<Worker> {
    if (model.backend !== 'auto') return this.start({ ...model, backend: model.backend }, notify, signal)
    if (model.bytes >= 150 * 2 ** 20 && await hasGpu()) {
      try { return await this.start({ ...model, backend: 'vulkan' }, notify, signal) }
      catch (error) {
        if (signal.aborted) throw error
        notify({ name: model.name, status: 'Vulkan unavailable. Loading on CPU.' })
      }
    }
    return this.start({ ...model, backend: 'cpu' }, notify, signal)
  }

  private async install(backend: Backend, signal: AbortSignal, notify: (e: LocalModelEvent) => void): Promise<string> {
    const platform = process.platform
    if (process.arch !== 'x64' || (platform !== 'win32' && platform !== 'linux')) {
      throw new VectorError('The managed runtime is available for Windows and Linux x64.')
    }
    const dest = join(this.root, `llama-${release}-${backend}`)
    const existing = await executableIn(dest)
    if (existing) return existing
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const temp = await mkdtemp(join(this.root, 'runtime-download-'))
    try {
      const [asset, expected] = runtimeAssets[platform][backend]
      const name = `llama-${release}-bin-${asset}`
      const archive = join(temp, name)
      const response = await fetch(`https://github.com/ggml-org/llama.cpp/releases/download/${release}/${name}`, { signal })
      if (!response.ok || !response.body) throw new VectorError('The official llama.cpp runtime could not be downloaded.')
      const hash = createHash('sha256')
      const total = Number(response.headers.get('content-length') ?? 0)
      let completed = 0
      let last = 0
      const count = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          hash.update(chunk)
          completed += chunk.length
          if (Date.now() - last > 150) {
            notify({ name: 'llama.cpp', status: 'Downloading runtime', completed, total })
            last = Date.now()
          }
          callback(completed > 80_000_000 ? new VectorError('The runtime download exceeded its size limit.') : null, chunk)
        },
      })
      await pipeline(Readable.fromWeb(response.body), count, createWriteStream(archive), { signal })
      if (hash.digest('hex') !== expected) throw new VectorError('The llama.cpp download failed integrity verification.')
      const staged = join(temp, 'engine')
      await mkdir(staged)
      if (asset.endsWith('.zip')) await extract(archive, { dir: staged })
      else await runTool('tar', ['-xzf', archive, '-C', staged], { signal })
      signal.throwIfAborted()
      if (!await executableIn(staged)) throw new VectorError('The runtime archive did not contain llama-server.')
      await rename(staged, dest)
      const binary = await executableIn(dest)
      if (!binary) throw new VectorError('The llama.cpp runtime could not be located.')
      return binary
    } finally {
      await rm(temp, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  private async start(model: ManagedGguf & { backend: Backend }, notify: (e: LocalModelEvent) => void, signal: AbortSignal): Promise<Worker> {
    const file = await stat(model.path).catch(() => undefined)
    if (!file?.isFile() || file.size !== model.bytes) throw new VectorError('The model file moved or changed. Import it again.')
    if (model.backend === 'cpu' && file.size > freemem()) throw new VectorError('The model weights exceed available RAM. Use a smaller quantization or the Vulkan runtime.')
    const exe = await this.install(model.backend, signal, notify)
    signal.throwIfAborted()
    const port = await getFreePort()
    const key = randomBytes(32).toString('hex')
    const keyPath = join(this.root, `worker-${randomUUID()}.key`)
    await writeFile(keyPath, key, { flag: 'wx', mode: 0o600 })
    notify({ name: model.name, status: 'Loading model' })
    const args = ['--model', model.path, '--alias', model.id, '--host', '127.0.0.1', '--port', String(port),
      '--api-key-file', keyPath, '--no-webui', '--jinja', '--ctx-size', String(model.context), '--parallel', '1',
      '--gpu-layers', model.backend === 'cpu' ? '0' : model.gpuLayers === undefined ? 'auto' : String(model.gpuLayers)]
    const child = spawn(exe, args, { cwd: dirname(exe), windowsHide: true, stdio: 'ignore' })
    const worker = { child, id: model.id, url: `http://127.0.0.1:${port}/v1`, key, keyPath }
    let exited = false
    const clean = () => {
      exited = true
      if (this.worker === worker) this.worker = undefined
      void rm(keyPath, { force: true }).catch(() => undefined)
    }
    child.once('exit', clean)
    child.once('error', clean)
    try {
      const deadline = Date.now() + 180_000
      while (!exited && Date.now() < deadline) {
        signal.throwIfAborted()
        const response = await fetch(`http://127.0.0.1:${port}/health`, {
          redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(750)]),
          headers: { Authorization: `Bearer ${key}` },
        }).catch(() => undefined)
        if (response?.ok) {
          await response.body?.cancel()
          if (exited) break
          this.worker = worker
          return worker
        }
        await response?.body?.cancel()
        await delay(300)
      }
      throw new VectorError('llama.cpp could not load this model. Check the model architecture, memory, and graphics drivers.')
    } catch (error) {
      child.kill()
      throw error
    }
  }
}
