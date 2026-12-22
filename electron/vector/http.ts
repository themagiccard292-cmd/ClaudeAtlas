import { isPrivateHost } from '../urlPolicy'
import { PROVIDERS, type EditableKind } from './types'

/** An error whose message is written for the user and is safe to show and log (never contains a key). */
export class VectorError extends Error {}

export function endpoint(kind: EditableKind, value: string): string {
  const entry = PROVIDERS[kind]
  if (kind !== 'compatible' && kind !== 'ollama') return entry.baseUrl
  let url: URL
  try { url = new URL(value.trim() || entry.baseUrl) }
  catch { throw new VectorError('Enter the web address of the API, for example https://api.example.com/v1') }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const local = host === 'localhost' || isPrivateHost(host)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new VectorError('Use an https:// address. Plain http:// is only allowed for servers on this computer or your own network.')
  if (url.username || url.password || url.search || url.hash) throw new VectorError('Leave passwords and anything after a ? or # out of the address. Add keys under “API keys” instead.')
  return url.href.replace(/\/+$/, '')
}

/** Removes anything that looks like a credential from text that came from outside. */
export function scrub(text: string, key?: string): string {
  let out = text
  if (key && key.length >= 6) out = out.split(key).join('[key]')
  return out
    .replace(/\b(sk|pk|xai|gsk|key|rk|AIza)[-_A-Za-z0-9*.]{10,}/g, '[key]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [key]')
    .replace(/[\x00-\x1f\s]+/g, ' ').trim()
}

function detailOf(body: string, key?: string): string {
  let text = ''
  try {
    let v: unknown = JSON.parse(body)
    if (Array.isArray(v)) v = v[0]
    const o = v as { error?: unknown; message?: unknown; detail?: unknown }
    const e = o?.error
    text = typeof e === 'string' ? e : String((e as { message?: unknown } | undefined)?.message ?? o?.message ?? (typeof o?.detail === 'string' ? o.detail : ''))
  } catch { /* an HTML error page tells the user nothing */ }
  text = scrub(text, key)
  return text.length > 300 ? text.slice(0, 299) + '…' : text
}

const wait = (ms: number, signal?: AbortSignal | null) => new Promise<void>((resolve, reject) => {
  const t = setTimeout(done, ms)
  function done() { signal?.removeEventListener('abort', stop); resolve() }
  function stop() { clearTimeout(t); reject(signal?.reason) }
  signal?.addEventListener('abort', stop, { once: true })
})

/** One request with clear errors. Busy servers (429 with a short wait, 5xx) are retried twice before anything was generated. */
export async function request(url: string, init: RequestInit & { key?: string; who?: string; retry?: boolean } = {}): Promise<Response> {
  const { key, who = 'The provider', retry = true, ...rest } = init
  for (let attempt = 0; ; attempt++) {
    let response: Response
    try {
      response = await fetch(url, { ...rest, redirect: 'error' })
    } catch (error) {
      if (rest.signal?.aborted) throw error
      throw new VectorError(`Could not reach ${who === 'The provider' ? 'the provider' : who}. Check the address and your internet connection.`)
    }
    if (response.ok) return response
    const status = response.status
    const after = Number(response.headers.get('retry-after')) * 1000
    if (retry && attempt < 2 && ([500, 502, 503, 529].includes(status) || (status === 429 && after > 0 && after <= 20_000))) {
      await response.body?.cancel().catch(() => undefined)
      await wait(after > 0 ? Math.min(after, 20_000) : 800 * 2 ** attempt, rest.signal)
      continue
    }
    const detail = detailOf(await response.text().then((t) => t.slice(0, 20_000), () => ''), key)
    const plus = detail ? ` It said: “${detail}”` : ''
    if (status === 401) throw new VectorError(`${who} rejected the API key.${plus}`)
    if (status === 402) throw new VectorError(`${who} says this account has no credit left.${plus}`)
    if (status === 403) throw new VectorError(`This account or key isn’t allowed to use that.${plus}`)
    if (status === 404) throw new VectorError(`${who} doesn’t know this address or model.${plus}`)
    if (status === 413) throw new VectorError(`The request was too large for ${who === 'The provider' ? 'the provider' : who}. Remove an attachment or start a new chat.${plus}`)
    if (status === 429) throw new VectorError(`${who} says you’ve hit a rate or spending limit.${plus}`)
    if (status >= 500) throw new VectorError(`${who} is having problems right now (error ${status}). Try again in a moment.${plus}`)
    throw new VectorError(`${who} refused the request (error ${status}).${plus}`)
  }
}

const MAX_EVENT = 24_000_000

async function* lines(response: Response): AsyncGenerator<string> {
  const reader = response.body?.getReader()
  if (!reader) throw new VectorError('The provider sent an empty answer.')
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      let from = 0
      for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n', from)) {
        yield buffer.slice(from, nl).replace(/\r$/, '')
        from = nl + 1
      }
      buffer = buffer.slice(from)
      if (buffer.length > MAX_EVENT) throw new VectorError('The provider sent an answer that is too large to read.')
      if (done) break
    }
    if (buffer) yield buffer
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export type Rec = Record<string, unknown>
export const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Rec
export const recs = (v: unknown): Rec[] => (Array.isArray(v) ? v.map(rec) : [])
export const num = (v: unknown): number | undefined => {
  if (v === null || v === undefined || v === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

function parse(value: string): Rec {
  try {
    const v: unknown = JSON.parse(value)
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Rec
  } catch { /* reported below without echoing the raw content */ }
  throw new VectorError('The provider sent an answer this app can’t read. Check that the address and provider type are right.')
}

/** Server-sent events or newline-delimited JSON. The end marker `[DONE]` arrives as { type: 'stream.end' }. */
export async function* readEvents(response: Response, ndjson = false): AsyncGenerator<Rec> {
  let data: string[] = []
  const flush = () => { const v = data.join('\n'); data = []; return v === '[DONE]' ? { type: 'stream.end' } : parse(v) }
  for await (const line of lines(response)) {
    if (ndjson) { if (line.trim()) yield parse(line) }
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
    else if (!line && data.length) yield flush()
  }
  if (data.length) yield flush()
}
