import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fitReport, GB, gb, quantOf, type Memory } from './gguf'
import { num, rec, recs, request, VectorError } from './http'
import type { HubFile, HubModel, LocalModelEvent } from './types'

/** Finding and downloading models from Hugging Face, the public library most open models are published on. */
const HOST = 'https://huggingface.co'
const REPO = /^[\w.-]{1,96}\/[\w.-]{1,96}$/
const get = async (path: string, signal = AbortSignal.timeout(20_000)): Promise<unknown> => (await request(HOST + path, { signal, who: 'Hugging Face' })).json()

/** "https://huggingface.co/owner/name/…" or "owner/name" → "owner/name" */
export function repoOf(text: string): string | undefined {
  const m = /^(?:https?:\/\/)?(?:www\.)?(?:huggingface\.co|hf\.co)\/([\w.-]+\/[\w.-]+)/i.exec(text.trim())
  const repo = m ? m[1] : text.trim()
  return REPO.test(repo) ? repo : undefined
}

export async function searchHub(query: string): Promise<HubModel[]> {
  const q = query.trim().slice(0, 120)
  const list = recs(await get(`/api/models?${new URLSearchParams({ search: q, filter: 'gguf', sort: 'downloads', direction: '-1', limit: '40' })}`))
  return list.map((m) => ({ repo: String(m.id ?? m.modelId ?? ''), downloads: num(m.downloads) ?? 0, likes: num(m.likes) ?? 0, updated: typeof m.lastModified === 'string' ? m.lastModified : undefined, gated: !!m.gated })).filter((m) => REPO.test(m.repo))
}

const PREFER = ['Q4_K_M', 'UD-Q4_K_XL', 'Q5_K_M', 'Q4_K_S', 'Q6_K', 'Q5_K_S', 'Q8_0', 'IQ4_XS', 'Q4_0', 'Q3_K_M', 'IQ3_M', 'Q3_K_S', 'Q2_K']

export function hubFiles(repo: string, tree: unknown, memory: Memory): HubFile[] {
  const all = recs(tree).filter((f) => f.type === 'file' && /\.gguf$/i.test(String(f.path)) && !String(f.path).split('/').includes('..'))
    .map((f) => ({ path: String(f.path), size: num(rec(f.lfs).size) ?? num(f.size) ?? 0, sha256: /^[a-f0-9]{64}$/.test(String(rec(f.lfs).oid)) ? String(rec(f.lfs).oid) : undefined }))
  const vision = all.filter((f) => /^mmproj/i.test(basename(f.path))).sort((a, b) => Number(/f16/i.test(b.path)) - Number(/f16/i.test(a.path)) || a.size - b.size)[0]
  const groups = new Map<string, typeof all>()
  for (const f of all) {
    if (/^mmproj|imatrix/i.test(basename(f.path))) continue
    const name = f.path.replace(/-\d{5}-of-\d{5}(?=\.gguf$)/i, '')
    groups.set(name, [...(groups.get(name) ?? []), f])
  }
  const out: HubFile[] = [...groups].map(([name, parts]) => {
    const weights = parts.reduce((n, p) => n + p.size, 0)
    const files = [...parts.sort((a, b) => a.path.localeCompare(b.path)), ...(vision ? [vision] : [])]
    return { repo, name, files, bytes: files.reduce((n, p) => n + p.size, 0), quantization: quantOf(basename(name, '.gguf')), fit: fitReport(Math.round(weights * 1.12 + 0.6 * GB), memory) }
  }).sort((a, b) => a.bytes - b.bytes)
  const rank = (f: HubFile) => { const i = PREFER.indexOf(f.quantization ?? ''); return i < 0 ? 99 : i }
  for (const level of [['gpu'], ['ram', 'split'], ['tight']]) {
    const best = out.filter((f) => level.includes(f.fit.fit) && rank(f) < 99).sort((a, b) => rank(a) - rank(b))[0]
    if (best) { best.recommended = true; break }
  }
  return out
}
export const listFiles = async (repo: string, memory: Memory): Promise<HubFile[]> => {
  if (!REPO.test(repo)) throw new VectorError('That isn’t a Hugging Face model name.')
  const files = hubFiles(repo, await get(`/api/models/${repo}/tree/main?recursive=true`), memory)
  if (!files.length) throw new VectorError('This page has no GGUF files, the format the built-in engine needs. Look for a version of the model with “GGUF” in its name.')
  return files
}

const trusted = (u: URL) => u.protocol === 'https:' && !u.port && !u.username && !u.password && (u.hostname === 'huggingface.co' || u.hostname.endsWith('.huggingface.co') || u.hostname.endsWith('.hf.co'))

async function follow(url: URL, headers: Headers, signal: AbortSignal): Promise<Response> {
  let target = url
  for (let i = 0; i < 6; i++) {
    if (!trusted(target)) throw new VectorError('The download was sent to an address outside Hugging Face, so it was stopped.')
    const r = await fetch(target, { signal, headers, redirect: 'manual' })
    if (![301, 302, 303, 307, 308].includes(r.status)) return r
    const location = r.headers.get('location')
    await r.body?.cancel()
    if (!location) break
    target = new URL(location, target)
  }
  throw new VectorError('Hugging Face didn’t send the file. Try again later.')
}

/** Downloads one file: continues where it stopped last time, checks free space first and the checksum afterwards. */
export async function downloadFile(repo: string, file: HubFile['files'][number], folder: string, signal: AbortSignal, notify: (done: number, status: string) => void, get: typeof follow = follow): Promise<string> {
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const dest = join(folder, basename(file.path))
  if (await stat(dest).then((s) => s.isFile() && s.size === file.size, () => false)) return dest
  const part = `${dest}.part`, note = `${dest}.resume`
  const etag = await readFile(note, 'utf8').catch(() => '')
  const have = etag ? await stat(part).then((s) => s.size, () => 0) : 0
  const disk = await statfs(folder)
  if (file.size - have > disk.bavail * disk.bsize - 0.5 * GB) throw new VectorError(`Not enough disk space: this download needs ${gb(file.size - have)} and ${gb(disk.bavail * disk.bsize)} is free.`)
  const headers = new Headers(have && have < file.size ? { Range: `bytes=${have}-`, 'If-Range': etag } : {})
  if (have !== file.size || !have) {
    const r = await get(new URL(`${HOST}/${repo}/resolve/main/${file.path.split('/').map(encodeURIComponent).join('/')}`), headers, signal)
    if (!r.ok || !r.body) {
      await r.body?.cancel().catch(() => undefined)
      if (r.status === 401 || r.status === 403) throw new VectorError('This model’s owner asks people to accept their terms on Hugging Face first, so it can’t be downloaded here. Download it in your browser, then drop the file on this page.')
      throw new VectorError(r.status === 404 ? 'That file is no longer on Hugging Face.' : `Hugging Face answered with error ${r.status}. Try again later.`)
    }
    const at = r.status === 206 && r.headers.get('content-range')?.startsWith(`bytes ${have}-`) ? have : 0
    if (r.status === 206 && !at) { await r.body.cancel(); await rm(note, { force: true }); throw new VectorError('The download could not be continued. Try again to start over.') }
    await writeFile(note, r.headers.get('etag') ?? '', { mode: 0o600 })
    let done = at, last = 0
    const meter = new Transform({ transform(chunk: Buffer, _e, cb) { done += chunk.length; if (Date.now() - last > 200) { last = Date.now(); notify(done, 'Downloading') } cb(null, chunk) } })
    await pipeline(Readable.fromWeb(r.body as never), meter, createWriteStream(part, { flags: at ? 'a' : 'w', mode: 0o600 }), { signal })
    if (file.size && done !== file.size) throw new VectorError('The download stopped early. Try again: it continues where it left off.')
  }
  if (file.sha256) {
    const hash = createHash('sha256')
    let done = 0, last = 0
    for await (const chunk of createReadStream(part, { signal, highWaterMark: 4 * 2 ** 20 })) {
      hash.update(chunk as Buffer)
      done += (chunk as Buffer).length
      if (Date.now() - last > 200) { last = Date.now(); notify(done, 'Checking the file') }
    }
    if (hash.digest('hex') !== file.sha256) {
      await Promise.all([rm(part, { force: true }), rm(note, { force: true })])
      throw new VectorError('The downloaded file was damaged on the way, so it was deleted. Try again.')
    }
  }
  await rename(part, dest)
  await rm(note, { force: true })
  return dest
}

export function downloadStatus(name: string, total: number, notify: (e: LocalModelEvent) => void, before: number) {
  return (done: number, status: string) => notify({ name, status, completed: before + done, total })
}
