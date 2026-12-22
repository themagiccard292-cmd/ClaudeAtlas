import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { rec, VectorError } from './http'
import type { LocalModels } from './local'
import type { VectorStore } from './store'
import type { LocalServerState } from './types'
import type { Vault } from './workspace'

const PORT = 11435
const MAX_BODY = 64 * 2 ** 20
const POSTS = new Set(['/v1/chat/completions', '/v1/completions'])
interface Saved { enabled: boolean; port: number; key?: string }

/**
 * An OpenAI-compatible API for other programs on this computer, answered by the user's own models (loaded on demand).
 * It listens on 127.0.0.1 only and always asks for its key, so neither the network nor a web page can use it.
 */
export class LocalServer {
  private http?: Server
  private key = ''
  private error?: string

  constructor(private readonly models: LocalModels, private readonly store: () => VectorStore, private readonly vault: Vault) {}

  private saved(): Saved { return this.store().pref<Saved>('api-server') ?? { enabled: false, port: PORT } }
  state(): LocalServerState { const { port } = this.saved(); return { running: !!this.http, port, url: `http://127.0.0.1:${port}/v1`, key: this.http ? this.key : '', error: this.error } }

  /** At launch: start again if it was on. A problem (port in use) is shown on the page, never thrown at the user. */
  async resume(): Promise<void> { const s = this.saved(); if (s.enabled) await this.set(true, s.port).catch(() => undefined) }

  async set(on: boolean, port = this.saved().port, newKey = false): Promise<LocalServerState> {
    if (!Number.isInteger(port) || port < 1024 || port > 65_535) throw new VectorError('Choose a port between 1024 and 65535.')
    await this.halt()
    this.error = undefined
    const old = this.saved()
    let sealed = newKey ? undefined : old.key
    if (on) {
      this.key = sealed ? await this.vault.open(Buffer.from(sealed, 'base64')).catch(() => '') : newKey ? '' : this.key
      if (!this.key) { // without a system keyring the key simply isn't saved: a new one is made each time
        this.key = `dza-${randomBytes(24).toString('hex')}`
        sealed = await this.vault.problem() ? undefined : (await this.vault.seal(this.key)).toString('base64')
      }
    }
    this.store().setPref('api-server', { enabled: on, port, key: sealed })
    if (!on) return this.state()
    const http = createServer((req, res) => { void this.answer(req, res).catch(() => { if (!res.headersSent) fail(res, 500, 'The request could not be completed.'); else res.destroy() }) })
    try {
      await new Promise<void>((resolve, reject) => { http.once('error', reject); http.listen(port, '127.0.0.1', resolve) })
    } catch {
      this.error = `Port ${port} is already used by another program. Choose a different one.`
      throw new VectorError(this.error)
    }
    this.http = http
    return this.state()
  }
  private halt(): Promise<void> {
    const h = this.http
    this.http = undefined
    if (!h) return Promise.resolve()
    return new Promise((r) => { h.close(() => r()); h.closeAllConnections() })
  }
  close(): void { void this.halt() }

  private async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const given = Buffer.from(/^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '')
    const want = Buffer.from(this.key)
    if (given.length !== want.length || !timingSafeEqual(given, want)) return fail(res, 401, 'Wrong or missing API key. Copy it from DZA Vector → Local Models.')
    const path = (req.url ?? '').split('?')[0].replace(/\/+$/, '')
    if (req.method === 'GET' && path === '/v1/models') {
      const { models } = await this.models.list()
      return json(res, 200, { object: 'list', data: models.filter((m) => !m.missing).map((m) => ({ id: m.name, object: 'model', owned_by: m.runtime })) })
    }
    if (req.method !== 'POST' || !POSTS.has(path)) return fail(res, 404, 'This server answers GET /v1/models, POST /v1/chat/completions and POST /v1/completions.')
    const chunks: Buffer[] = []
    let size = 0
    for await (const c of req) { size += (c as Buffer).length; if (size > MAX_BODY) return fail(res, 413, 'The request is too large.'); chunks.push(c as Buffer) }
    let body: Record<string, unknown>
    try { body = rec(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch { return fail(res, 400, 'The request body is not valid JSON.') }
    const { models } = await this.models.list()
    const wanted = String(body.model ?? '')
    const model = models.find((m) => m.name === wanted || m.id === wanted || m.name === `${wanted}:latest`) ?? (wanted ? undefined : models.find((m) => m.loaded))
    if (!model || model.missing) return fail(res, 404, `No local model called “${wanted}”. GET /v1/models lists them.`)
    const stop = new AbortController()
    res.once('close', () => stop.abort())
    const send = async (url: string, key?: string) => {
      const r = await fetch(url + path.slice(3), { method: 'POST', redirect: 'error', signal: stop.signal, headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify({ ...body, model: model.id }) })
      res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') ?? 'application/json', 'Cache-Control': 'no-store' })
      if (!r.body) { res.end(); return }
      await new Promise<void>((resolve, reject) => { Readable.fromWeb(r.body as never).once('error', reject).pipe(res).once('finish', resolve).once('close', resolve) })
    }
    try {
      if (model.runtime === 'ollama') await send(`${this.models.ollamaUrl()}/v1`)
      else await this.models.use(model.id, stop.signal, (w) => send(w.url, w.key))
    } catch (error) {
      if (stop.signal.aborted) return
      if (res.headersSent) res.destroy()
      else fail(res, 503, error instanceof VectorError ? error.message : 'The model stopped answering.')
    }
  }
}

function json(res: ServerResponse, status: number, body: unknown): void { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
function fail(res: ServerResponse, status: number, message: string): void { json(res, status, { error: { message, type: status === 401 ? 'authentication_error' : 'invalid_request_error' } }) }
