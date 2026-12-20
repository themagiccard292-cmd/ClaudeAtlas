import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { inspectGguf, type ManagedGguf } from './llamaRuntime'
import { VectorError } from './vectorProviders'
import type { LocalModelEvent } from './vectorTypes'

export function modelSource(input: string): { url: URL; name: string } {
  let url: URL
  try { url = new URL(input.trim()) }
  catch { throw new VectorError('Enter a Hugging Face GGUF download URL.') }
  const match = /^\/[\w.-]+\/[\w.-]+\/resolve\/[^/]+\/(?:.+\/)?([\w.-]+\.gguf)$/i.exec(url.pathname)
  if (url.protocol !== 'https:' || url.hostname !== 'huggingface.co' || url.port ||
      url.username || url.password || !match) throw new VectorError('Use an HTTPS Hugging Face GGUF file download link. It contains /resolve/ and ends in .gguf.')
  url.search = ''
  url.hash = ''
  return { url, name: match[1] }
}

async function fetchWeights(url: URL, headers: Headers, signal: AbortSignal) {
  let target = url
  let digest: string | undefined
  for (let i = 0; i < 6; i++) {
    if (target.protocol !== 'https:' || target.port || target.username || target.password ||
      !(target.hostname === 'huggingface.co' || target.hostname.endsWith('.huggingface.co') || target.hostname.endsWith('.hf.co'))) {
      throw new VectorError('The model download redirected outside the expected Hugging Face file service.')
    }
    const response = await fetch(target, { signal, headers, redirect: 'manual' })
    const linked = response.headers.get('x-linked-etag')?.replaceAll('"', '').toLowerCase()
    if (linked && /^[a-f0-9]{64}$/.test(linked)) digest = linked
    if (![301, 302, 303, 307, 308].includes(response.status)) return { response, digest }
    const location = response.headers.get('location')
    await response.body?.cancel()
    if (!location) break
    target = new URL(location, target)
  }
  throw new VectorError('The download source did not return a model file.')
}

export async function downloadModel(input: string, root: string, signal: AbortSignal, notify: (value: LocalModelEvent) => void): Promise<ManagedGguf> {
  const { url, name } = modelSource(input)
  const folder = join(root, createHash('sha256').update(url.href).digest('hex'))
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const finished = join(folder, name)
  if (await stat(finished).then((entry) => entry.isFile(), () => false)) return inspectGguf(finished)
  const part = join(folder, 'download.partial.gguf')
  const resume = join(folder, 'resume.json')
  const prior = await readFile(resume, 'utf8').then((raw) => JSON.parse(raw) as { etag?: string }, () => ({})).catch(() => ({})) as { etag?: string }
  const offset = prior.etag ? await stat(part).then((value) => value.size, () => 0) : 0
  const headers = new Headers()
  if (offset && prior.etag) {
    headers.set('Range', `bytes=${offset}-`)
    headers.set('If-Range', prior.etag)
  }
  const { response, digest } = await fetchWeights(url, headers, signal)
  if (!response.ok || !response.body) {
    if (response.status === 416) await rm(resume, { force: true })
    await response.body?.cancel().catch(() => undefined)
    throw new VectorError(`The model download returned HTTP ${response.status}.`)
  }
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '')
  const resumeAt = response.status === 206 && range && Number(range[1]) === offset ? offset : 0
  if (response.status === 206 && (!range || Number(range[1]) !== offset)) {
    await response.body.cancel()
    throw new VectorError('The file server returned an unexpected resume position.')
  }
  const length = Number(response.headers.get('content-length')) || undefined
  const total = range ? Number(range[3]) : length
  const disk = await statfs(folder)
  if (total !== undefined && total - resumeAt > disk.bavail * disk.bsize) {
    await response.body.cancel()
    throw new VectorError('There is not enough free disk space for this model.')
  }
  const etag = response.headers.get('etag') ?? (resumeAt ? prior.etag : undefined)
  await writeFile(resume, JSON.stringify({ etag }), { mode: 0o600 })
  let completed = resumeAt
  let last = 0
  const report = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      completed += chunk.length
      if (Date.now() - last > 150) {
        notify({ name, status: 'Downloading model', completed, total })
        last = Date.now()
      }
      callback(null, chunk)
    },
  })
  await pipeline(Readable.fromWeb(response.body), report, createWriteStream(part, { flags: resumeAt ? 'a' : 'w', mode: 0o600 }), { signal })
  if (total !== undefined && total !== completed) throw new VectorError('The model download ended early. Try again to resume it.')
  if (digest) {
    notify({ name, status: 'Verifying downloaded weights' })
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(part, { signal })) hash.update(chunk)
    if (hash.digest('hex') !== digest) {
      await rm(resume, { force: true })
      throw new VectorError('The downloaded weights did not match the source file digest.')
    }
  }
  const result = await inspectGguf(part)
  await rename(part, finished)
  await rm(resume, { force: true })
  return { ...result, path: finished, name: name.slice(0, -5) }
}
