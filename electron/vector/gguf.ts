import { randomUUID } from 'node:crypto'
import { open, readdir, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { VectorError } from './http'
import type { FitReport, LocalBackend, LocalStats } from './types'

/** A model file in the library (the shape the 4.1 beta saved, plus optional fields). */
export interface ManagedGguf {
  id: string
  name: string
  path: string
  bytes: number
  context: number
  autoContext?: boolean
  backend: LocalBackend
  gpuLayers?: number
  kvBytesPerToken?: number
  architecture?: string
  desktopTools?: boolean
  trained?: number
  layers?: number
  quantization?: string
  /** Picture support comes in a second file (mmproj) next to the model. */
  vision?: string
  benchmark?: LocalStats
}

export const GB = 2 ** 30
export const gb = (n: number) => `${(n / GB).toFixed(n < 10 * GB ? 1 : 0)} GB`
const SPLIT = /-(\d{5})-of-(\d{5})\.gguf$/i
const WANTED = /^general\.(architecture|name|file_type|size_label)$|^tokenizer\.chat_template$|\.(context_length|block_count|embedding_length|attention\.(head_count|head_count_kv|key_length|value_length))$/
/** llama.cpp's own numbering of file types. */
const FILE_TYPES: Record<number, string> = { 0: 'F32', 1: 'F16', 2: 'Q4_0', 7: 'Q8_0', 8: 'Q5_0', 10: 'Q2_K', 11: 'Q3_K_S', 12: 'Q3_K_M', 13: 'Q3_K_L', 14: 'Q4_K_S', 15: 'Q4_K_M', 16: 'Q5_K_S', 17: 'Q5_K_M', 18: 'Q6_K', 32: 'BF16' }

export const quantOf = (name: string): string | undefined => /(?:^|[-_.])((?:UD-)?(?:I?Q\d(?:_[A-Z0-9]+)*|BF16|F16|F32))(?=[-_.]|$)/i.exec(name)?.[1].toUpperCase()

/** Reads the key/value table at the start of a GGUF file. Throws RangeError when the buffer ends before the table does. */
export function ggufMetadata(b: Buffer): Record<string, number | string> {
  const out: Record<string, number | string> = {}
  let at = 16
  const u32 = () => { const v = b.readUInt32LE(at); at += 4; return v }
  const u64 = () => { const v = Number(b.readBigUInt64LE(at)); at += 8; return v }
  const text = (keep: boolean) => {
    const n = u64()
    if (n > b.length - at) throw new RangeError('more')
    const v = keep ? b.toString('utf8', at, at + n) : ''
    at += n
    return v
  }
  const size = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8]
  const skip = (type: number, n = 1): void => {
    if (type === 8) for (let i = 0; i < n; i++) text(false)
    else if (type === 9) for (let i = 0; i < n; i++) { const t = u32(); skip(t, u64()) }
    else if (size[type]) at += size[type] * n
    else throw new VectorError('This GGUF file is damaged.')
    if (at > b.length) throw new RangeError('more')
  }
  const count = u64()
  if (count > 65_536) throw new VectorError('This GGUF file is damaged.')
  for (let i = 0; i < count; i++) {
    const key = text(true)
    const type = u32()
    if (!WANTED.test(key)) skip(type)
    else if (type === 8) out[key] = text(true)
    else if (type === 4) out[key] = u32()
    else if (type === 10) out[key] = u64()
    else skip(type)
  }
  return out
}

async function readTable(path: string): Promise<{ meta: Record<string, number | string>; bytes: number }> {
  const file = await open(path, 'r').catch(() => { throw new VectorError('That file could not be opened.') })
  try {
    const info = await file.stat()
    if (!info.isFile()) throw new VectorError('Choose a model file.')
    for (let want = 4 * 2 ** 20; ; want *= 4) {
      const n = Math.min(info.size, want)
      const { buffer, bytesRead } = await file.read(Buffer.alloc(n), 0, n, 0)
      if (bytesRead < 24 || buffer.toString('ascii', 0, 4) !== 'GGUF') throw new VectorError('This isn’t a GGUF model file.')
      if (![2, 3].includes(buffer.readUInt32LE(4))) throw new VectorError('This GGUF file uses a version the built-in engine can’t read.')
      try { return { meta: ggufMetadata(buffer.subarray(0, bytesRead)), bytes: info.size } }
      catch (error) {
        if (!(error instanceof RangeError)) throw error
        if (n >= info.size || want >= 256 * 2 ** 20) throw new VectorError('This GGUF file is incomplete. Download it again.')
      }
    }
  } finally { await file.close() }
}

export async function inspectGguf(path: string): Promise<ManagedGguf> {
  if (extname(path).toLowerCase() !== '.gguf') throw new VectorError('Choose a file that ends in .gguf.')
  const dir = dirname(path)
  let name = basename(path)
  if (/^mmproj/i.test(name)) throw new VectorError('This file only adds picture support. Choose the model file next to it.')
  let { meta, bytes } = await readTable(path)
  const part = SPLIT.exec(name)
  if (part) {
    if (part[1] !== '00001') {
      path = join(dir, name.replace(SPLIT, `-00001-of-${part[2]}.gguf`))
      return inspectGguf(path)
    }
    for (let i = 2; i <= Number(part[2]); i++) {
      const next = await stat(join(dir, name.replace(SPLIT, `-${String(i).padStart(5, '0')}-of-${part[2]}.gguf`))).catch(() => undefined)
      if (!next?.isFile()) throw new VectorError(`This model is split into ${Number(part[2])} files and part ${i} is missing. Put all parts in the same folder.`)
      bytes += next.size
    }
    name = name.replace(SPLIT, '.gguf')
  }
  const arch = String(meta['general.architecture'] ?? '')
  if (arch === 'clip') throw new VectorError('This file only adds picture support. Choose the model file next to it.')
  const info = (key: string) => { const v = Number(meta[`${arch}.${key}`]); return Number.isFinite(v) && v > 0 ? v : undefined }
  const trained = info('context_length')
  const layers = info('block_count')
  const heads = info('attention.head_count')
  const width = info('embedding_length')
  const head = width && heads ? width / heads : undefined
  const kv = 2 * (layers ?? NaN) * (info('attention.head_count_kv') ?? heads ?? NaN) * ((info('attention.key_length') ?? head ?? NaN) + (info('attention.value_length') ?? head ?? NaN))
  const vision = (await readdir(dir).catch(() => [])).filter((f) => /^mmproj.*\.gguf$/i.test(f)).sort((a, b) => Number(/bf16|f16/i.test(b)) - Number(/bf16|f16/i.test(a)))[0]
  return {
    id: randomUUID(), name: basename(name, extname(name)), path, bytes, context: Math.min(trained ?? 4096, 8192), autoContext: true, backend: 'auto',
    architecture: arch || undefined, trained, layers, quantization: quantOf(name) ?? FILE_TYPES[Number(meta['general.file_type'])],
    kvBytesPerToken: Number.isFinite(kv) ? kv : undefined, desktopTools: /\btools\b/.test(String(meta['tokenizer.chat_template'] ?? '')), vision: vision && join(dir, vision),
  }
}

export interface Memory { ram: number; vram: number }

/** Weights + conversation memory + working buffers. */
export const needs = (m: Pick<ManagedGguf, 'bytes' | 'kvBytesPerToken'>, context: number) => Math.round(m.bytes * 1.03 + (m.kvBytesPerToken ?? m.bytes / 40_000) * context + 0.4 * GB)

/** The longest conversation that still fits comfortably, between 2K and 16K tokens unless the user picks their own. */
export function autoContext(m: ManagedGguf, memory: Memory): number {
  let context = Math.min(m.trained ?? 8192, 16_384)
  const budget = needs(m, 2048) <= memory.vram * 0.92 ? memory.vram * 0.92 : memory.vram + memory.ram * 0.7
  while (context > 2048 && needs(m, context) > budget) context = Math.max(2048, Math.floor(context / 2))
  return context
}

export function fitReport(need: number, { ram, vram }: Memory): FitReport {
  const about = `Needs about ${gb(need)}`
  if (vram && need <= vram * 0.92) return { fit: 'gpu', need, text: `${about}. Fits on your graphics card: fast.` }
  if (vram >= GB && need <= vram * 0.92 + ram * 0.7) return { fit: 'split', need, text: `${about}. Shared between your graphics card and memory: slower than fitting entirely on the card.` }
  if (need <= ram * 0.7) return { fit: 'ram', need, text: `${about}. Runs on your processor.` }
  if (need <= ram * 0.92) return { fit: 'tight', need, text: `${about} of your ${gb(ram)} memory. It may run, but slowly: close other programs first.` }
  return { fit: 'no', need, text: `${about}, more than this computer has (${gb(ram)} memory${vram ? ` and ${gb(vram)} on the graphics card` : ''}).` }
}
