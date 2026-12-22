import { app, BrowserWindow, session } from 'electron'
import * as dns from 'dns'
import * as net from 'net'
import { isPrivateHost, urlAllowed as urlAllowedBy } from './urlPolicy'
import type { ModelRef } from './vector/types'
import type { VectorWorkspace } from './vector/workspace'

/**
 * Agent browsers: every always-on agent gets its OWN Chromium window with its OWN persistent profile (cookies, logins).
 * The Python backend asks for actions over its WebSocket (we register as the "browser host"); the agent never sees the page
 * through anything except these few commands. Pages are untrusted: no preload, no Node, sandboxed, no downloads, no
 * permissions, no popups, http(s) only, and never addresses on this PC / the local network.
 */

type Req = { id: string; agent: string; cmd: string; args: Record<string, unknown> }
type Info = { port: number; token: string; status: string }

const WORLD = 1999 // isolated JS world: a hostile page cannot tamper with our snapshot script
const SAFE_ID = /^[a-z0-9]{4,16}$/

// ---------------------------------------------------------------- address policy (see urlPolicy.ts)
const ALLOW_PRIVATE = !app.isPackaged && process.env.DZA_AGENT_BROWSER_ALLOW_PRIVATE === '1' // tests only (never in an installed app)
const urlAllowed = (u: string): boolean => urlAllowedBy(u, ALLOW_PRIVATE)

async function resolvesPublic(u: string): Promise<boolean> {
  if (ALLOW_PRIVATE) return true
  const host = new URL(u).hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host)) return !isPrivateHost(host)
  try {
    const all = await dns.promises.lookup(host, { all: true })
    return all.length > 0 && all.every((a) => !isPrivateHost(a.address))
  } catch {
    return false
  }
}

// ---------------------------------------------------------------- page scripts (run in the isolated world)
const SNAPSHOT = `(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 2 && r.height > 2 && cs.visibility !== 'hidden' && cs.display !== 'none' && r.bottom > -2000 && r.top < innerHeight * 6 }
  const sel = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[onclick],[contenteditable=true]'
  document.querySelectorAll('[data-dza-i]').forEach((e) => e.removeAttribute('data-dza-i'))
  const els = [...document.querySelectorAll(sel)].filter(vis).slice(0, 150)
  const out = els.map((el, k) => {
    el.setAttribute('data-dza-i', String(k + 1))
    const tag = el.tagName.toLowerCase(); const type = el.getAttribute('type') || ''
    const raw = el.getAttribute('aria-label') || el.innerText || (type !== 'password' && el.value) || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || ''
    const label = String(raw).replace(/\\s+/g, ' ').trim().slice(0, 90)
    const href = tag === 'a' ? String(el.href || '').slice(0, 100) : ''
    return { i: k + 1, desc: tag + (type ? '(' + type + ')' : '') + ' "' + label + '"' + (href ? ' -> ' + href : '') + (type === 'password' ? ' [password: the user types this themselves]' : '') }
  })
  return { url: location.href, title: document.title, text: (document.body ? document.body.innerText : '').slice(0, 20000), elements: out }
})()`

const locate = (index: number) => `(() => {
  const el = document.querySelector('[data-dza-i="${Math.trunc(index)}"]')
  if (!el) return { error: 'No element with that number. Read the page again to get fresh numbers.' }
  el.scrollIntoView({ block: 'center', inline: 'center' })
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), tag: el.tagName.toLowerCase(), type: (el.getAttribute('type') || '').toLowerCase(), editable: !!(el.isContentEditable || /^(input|textarea)$/i.test(el.tagName)) }
})()`

const FOCUS = (index: number) => `(() => { const el = document.querySelector('[data-dza-i="${Math.trunc(index)}"]'); if (!el) return false; el.focus(); if (el.select) { try { el.select() } catch (e) {} } return true })()`

const KEYS: Record<string, { keyCode: string; char?: string }> = {
  enter: { keyCode: 'Enter', char: '\r' }, tab: { keyCode: 'Tab' }, escape: { keyCode: 'Escape' }, esc: { keyCode: 'Escape' },
  arrowdown: { keyCode: 'Down' }, arrowup: { keyCode: 'Up' }, pagedown: { keyCode: 'PageDown' }, pageup: { keyCode: 'PageUp' }, space: { keyCode: 'Space', char: ' ' },
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class AgentBrowsers {
  /** Models from API Providers / Local Models: the backend asks for one step at a time and runs the tools itself. */
  models: VectorWorkspace | null = null
  private steps = new Map<string, AbortController>()
  private ws: WebSocket | null = null
  private wins = new Map<string, BrowserWindow>()
  private names = new Map<string, string>()
  private destroying = new Set<string>()
  private info: Info | null = null
  private retry: ReturnType<typeof setTimeout> | null = null
  private stopped = false

  /** Called whenever the backend (re)starts: (re)connect as the browser host. */
  connect(info: Info): void {
    this.info = info
    if (info.status !== 'ready') return
    this.open()
  }

  private open(): void {
    if (this.stopped || !this.info || this.info.status !== 'ready') return
    try { this.ws?.close() } catch { /* already closed */ }
    const { port, token } = this.info
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`)
    this.ws = ws
    ws.onopen = () => ws.send(JSON.stringify({ type: 'browser.host' }))
    ws.onmessage = (ev) => {
      let msg: Req & { type?: string }
      try { msg = JSON.parse(String(ev.data)) } catch { return }
      if (msg.type === 'browser.request') void this.serve(msg)
      else if (msg.type === 'browser.cancel') this.steps.get(msg.id)?.abort()
    }
    ws.onclose = () => {
      for (const s of this.steps.values()) s.abort() // nobody is waiting for these answers any more
      if (this.ws !== ws || this.stopped) return
      if (this.retry) clearTimeout(this.retry)
      this.retry = setTimeout(() => this.open(), 2000) // the engine restarted: reconnect
    }
    ws.onerror = () => { /* onclose follows */ }
  }

  private async serve(r: Req): Promise<void> {
    let reply: Record<string, unknown>
    try {
      reply = { type: 'browser.response', id: r.id, ok: true, result: r.cmd.startsWith('model.') ? await this.model(r) : await this.run(r) }
    } catch (e) {
      reply = { type: 'browser.response', id: r.id, ok: false, error: e instanceof Error ? e.message : String(e) }
    }
    try { this.ws?.send(JSON.stringify(reply)) } catch { /* backend gone */ }
  }

  private async model(r: Req): Promise<Record<string, unknown>> {
    if (!this.models) throw new Error('The app is still starting.')
    const a = r.args as { ref: ModelRef }
    if (r.cmd === 'model.describe') return this.models.describe(a.ref)
    if (r.cmd !== 'model.step') throw new Error('Unknown request.')
    const stop = new AbortController()
    this.steps.set(r.id, stop)
    let text = '', timer: ReturnType<typeof setTimeout> | undefined
    const flush = () => { timer = undefined; try { this.ws?.send(JSON.stringify({ type: 'browser.delta', id: r.id, text })) } catch { /* backend gone */ } text = '' }
    try {
      return { ...await this.models.step(r.args as unknown as Parameters<VectorWorkspace['step']>[0], stop.signal, (d) => { text += d; timer ??= setTimeout(flush, 60) }) }
    } finally {
      if (timer) { clearTimeout(timer); flush() }
      this.steps.delete(r.id)
    }
  }

  // ---------------------------------------------------------------- windows
  private win(agent: string, name?: string): BrowserWindow {
    if (!SAFE_ID.test(agent)) throw new Error('bad agent id')
    if (name) this.names.set(agent, name)
    let win = this.wins.get(agent)
    if (win && !win.isDestroyed()) {
      if (name) win.setTitle(`Agent browser — ${name}`) // the agent may have been renamed
      return win
    }
    const partition = `persist:agent-${agent}` // own cookies / storage / logins, shared with no other agent and not with the app
    const ses = session.fromPartition(partition)
    ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false))
    ses.setPermissionCheckHandler(() => false)
    ses.on('will-download', (e) => e.preventDefault())
    win = new BrowserWindow({
      show: false, width: 1100, height: 760, title: `Agent browser — ${this.names.get(agent) ?? agent}`, autoHideMenuBar: true,
      webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false },
    })
    const wc = win.webContents
    wc.setWindowOpenHandler(({ url }) => { if (urlAllowed(url)) void wc.loadURL(url).catch(() => undefined); return { action: 'deny' } })
    wc.on('will-navigate', (e, url) => { if (!urlAllowed(url) && url !== 'about:blank') e.preventDefault() })
    wc.on('will-redirect', (e, url) => { if (!urlAllowed(url) && url !== 'about:blank') e.preventDefault() })
    win.on('page-title-updated', (e) => e.preventDefault())
    win.on('close', (e) => {
      if (!this.destroying.has(agent) && !this.stopped) { e.preventDefault(); win?.hide() } // closing the window only hides it: the agent keeps its browser
    })
    this.wins.set(agent, win)
    return win
  }

  // ---------------------------------------------------------------- commands
  private async snapshot(win: BrowserWindow): Promise<Record<string, unknown>> {
    const r = (await win.webContents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: SNAPSHOT }])) as Record<string, unknown>
    return r
  }

  private async settle(win: BrowserWindow, ms = 700): Promise<void> {
    await sleep(150)
    const wc = win.webContents
    const end = Date.now() + 8000
    while (wc.isLoading() && Date.now() < end) await sleep(100)
    await sleep(ms)
  }

  private async run(r: Req): Promise<Record<string, unknown>> {
    const a = r.args ?? {}
    switch (r.cmd) {
      case 'destroy': return this.destroy(r.agent)
      case 'show': {
        const w = this.win(r.agent, typeof a.name === 'string' ? a.name : undefined)
        if (!w.webContents.getURL()) await w.loadURL('about:blank')
        w.show()
        w.focus()
        return { shown: true }
      }
      default: break
    }
    const win = this.win(r.agent, typeof a.name === 'string' ? a.name : undefined)
    const wc = win.webContents
    switch (r.cmd) {
      case 'open': {
        const url = String(a.url ?? '')
        if (!urlAllowed(url)) throw new Error('That address is not allowed: agents can only open public http(s) websites (not this PC or your local network).')
        if (!(await resolvesPublic(url))) throw new Error('That address points at a private network and is not allowed.')
        try {
          await Promise.race([wc.loadURL(url), sleep(30000).then(() => { throw new Error('The page took too long to load.') })])
        } catch (e) {
          const m = e instanceof Error ? e.message : String(e)
          if (!/ERR_ABORTED/.test(m)) throw new Error(m.replace(/^Error invoking remote method.*?: /, '').slice(0, 200))
        }
        await this.settle(win)
        return this.snapshot(win)
      }
      case 'blank': await wc.loadURL('about:blank'); return { url: 'about:blank', title: '', text: '' }
      case 'read': await this.settle(win, 100); return this.snapshot(win)
      case 'click': {
        const loc = (await wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: locate(Number(a.index)) }])) as { error?: string; x: number; y: number }
        if (loc.error) throw new Error(loc.error)
        wc.sendInputEvent({ type: 'mouseMove', x: loc.x, y: loc.y })
        wc.sendInputEvent({ type: 'mouseDown', x: loc.x, y: loc.y, button: 'left', clickCount: 1 })
        wc.sendInputEvent({ type: 'mouseUp', x: loc.x, y: loc.y, button: 'left', clickCount: 1 })
        await this.settle(win)
        return this.snapshot(win)
      }
      case 'type': {
        const loc = (await wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: locate(Number(a.index)) }])) as { error?: string; type: string; editable: boolean }
        if (loc.error) throw new Error(loc.error)
        if (loc.type === 'password') throw new Error('That is a password field. You must never type passwords: ask the user to sign in themselves in your browser.')
        if (!loc.editable) throw new Error('That element cannot take text. Pick an input / textarea (use the numbers from the last read).')
        await wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: FOCUS(Number(a.index)) }])
        await wc.insertText(String(a.text ?? '').slice(0, 2000))
        if (a.submit) {
          wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' })
          wc.sendInputEvent({ type: 'char', keyCode: '\r' })
          wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' })
        }
        await this.settle(win)
        return this.snapshot(win)
      }
      case 'press': {
        const k = KEYS[String(a.key ?? '').toLowerCase()]
        if (!k) throw new Error('Unsupported key. Use Enter, Tab, Escape, ArrowDown, ArrowUp, PageDown, PageUp or Space.')
        wc.sendInputEvent({ type: 'keyDown', keyCode: k.keyCode })
        if (k.char) wc.sendInputEvent({ type: 'char', keyCode: k.char })
        wc.sendInputEvent({ type: 'keyUp', keyCode: k.keyCode })
        await this.settle(win, 400)
        return this.snapshot(win)
      }
      case 'scroll': {
        const h = win.getContentSize()[1]
        const dy = -Math.round(Number(a.amount ?? 1) * h * 0.9) // wheel delta: negative = down
        wc.sendInputEvent({ type: 'mouseWheel', x: 300, y: 300, deltaX: 0, deltaY: dy })
        await this.settle(win, 400)
        return this.snapshot(win)
      }
      case 'back': {
        if (!wc.navigationHistory.canGoBack()) throw new Error('There is no previous page.')
        wc.navigationHistory.goBack()
        await this.settle(win)
        return this.snapshot(win)
      }
      case 'screenshot': {
        const snap = await this.snapshot(win)
        const key = await wc.insertCSS('input[type=password]{filter:blur(10px)!important;color:transparent!important}') // never capture a typed password
        let img = await wc.capturePage()
        if (img.isEmpty()) { // some systems do not paint hidden windows: show it invisibly for a moment
          win.setOpacity(0); win.showInactive(); await sleep(250)
          img = await wc.capturePage(); win.hide(); win.setOpacity(1)
        }
        await wc.removeInsertedCSS(key)
        if (img.isEmpty()) throw new Error('Could not capture the page.')
        const size = img.getSize()
        if (size.width > 1400) img = img.resize({ width: 1280 })
        return { ...snap, text: '', elements: [], jpeg: img.toJPEG(62).toString('base64') }
      }
      default: throw new Error(`Unknown browser command: ${r.cmd}`)
    }
  }

  private async destroy(agent: string): Promise<Record<string, unknown>> {
    const win = this.wins.get(agent)
    this.destroying.add(agent)
    try {
      if (win && !win.isDestroyed()) win.close()
      this.wins.delete(agent)
      if (SAFE_ID.test(agent)) await session.fromPartition(`persist:agent-${agent}`).clearStorageData() // the agent is gone: its logins go too
    } finally {
      this.destroying.delete(agent)
    }
    return { destroyed: true }
  }

  /** The app is quitting: really close everything. */
  shutdown(): void {
    this.stopped = true
    if (this.retry) clearTimeout(this.retry)
    try { this.ws?.close() } catch { /* ignore */ }
    for (const w of this.wins.values()) if (!w.isDestroyed()) w.destroy()
    this.wins.clear()
  }
}
