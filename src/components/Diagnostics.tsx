import { CheckCircle2, CircleAlert, ClipboardCopy, Eye, FlaskConical, LoaderCircle } from 'lucide-react'
import { useRef, useState } from 'react'
import { client } from '../lib/backend'
import { chromeColors } from '../lib/theme'
import { useStore } from '../store'
import { OS_NAME } from '../lib/platform'
import { Button, cx } from './ui'

interface Step {
  name: string
  state: 'pass' | 'fail' | 'check' // check = you have to look at the screen to confirm
  detail: string
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol

/** About tab: a one-click Windows self-test (what I can't verify from a Linux build machine) + a privacy-safe diagnostics report. */
export function DiagnosticsPanel() {
  const [steps, setSteps] = useState<Step[]>([])
  const [running, setRunning] = useState(false)
  const [report, setReport] = useState('')
  const [copying, setCopying] = useState(false)
  const stepsRef = useRef<Step[]>([])
  const busy = useStore((s) => s.agentState !== 'idle')

  const push = (s: Step) => {
    stepsRef.current = [...stepsRef.current, s]
    setSteps(stepsRef.current)
  }

  const selfTest = async () => {
    const api = window.api
    stepsRef.current = []
    setSteps([])
    if (!api) { push({ name: 'Desktop app', state: 'fail', detail: 'Not running inside the desktop app.' }); return }
    setRunning(true)
    try {
      const info = await api.appInfo()
      push({ name: 'App', state: 'pass', detail: `v${info.version} · ${info.packaged ? 'installed build' : 'development build'}` })

      const { auth, codex } = useStore.getState()
      push({ name: 'Claude', state: auth?.subscription_ok ? 'pass' : 'check', detail: !auth ? 'No status yet.' : auth.subscription_ok ? `Signed in${auth.plan ? ` (${auth.plan})` : ''} via Claude Code ${auth.version}.` : auth.cli_found ? 'Not signed in (optional if you only use ChatGPT).' : 'Claude Code is not installed (optional if you only use ChatGPT).' })
      push({ name: 'ChatGPT', state: codex?.subscription_ok ? 'pass' : 'check', detail: !codex ? 'No status yet.' : codex.subscription_ok ? `Signed in via Codex ${codex.version}. Use Settings → Accounts → “Test ChatGPT” to confirm it can see your screen.` : codex.cli_found ? `Not signed in: ${codex.message || 'sign in with ChatGPT'} (optional if you only use Claude).` : 'Codex is not installed (optional if you only use Claude).' })

      const c = chromeColors()
      if (c) { await api.setChrome?.(c.bg, c.fg); push({ name: 'Title bar colour', state: 'check', detail: `Sent ${c.bg} / ${c.fg}. The window buttons (— ☐ ✕) at the top right should match the window colour.` }) }
      else push({ name: 'Title bar colour', state: 'fail', detail: 'Could not read the theme colours.' })

      const before = await api.windowState()
      await api.notify?.('DZA Vector test', 'If you can read this, desktop notifications work.', true)
      push({ name: 'Desktop notification', state: before.notifications === false ? 'fail' : 'check', detail: before.notifications === false ? 'The system reports notifications as unsupported for this app.' : 'A test notification was sent — look at the bottom-right corner (or the notification area).' })

      const position = useStore.getState().settings.hud_position
      await api.setRunUi({ active: true, hud: true, overlay: true, minimize: 'never', hudPosition: position, hudScale: useStore.getState().settings.look.hud_scale / 100 })
      await sleep(2500)
      const w = await api.windowState()
      await api.setRunUi({ active: false, hud: true, overlay: true, minimize: 'never', hudPosition: position, hudScale: useStore.getState().settings.look.hud_scale / 100 })
      push({ name: 'Mini-HUD window', state: w.hud ? 'pass' : 'fail', detail: w.hud ? 'The HUD pill opened.' : 'The HUD pill did not open.' })
      push({ name: 'Orange glow / cursor overlay', state: w.overlay ? 'pass' : 'fail', detail: w.overlay ? 'The full-screen overlay opened.' : 'The overlay window did not open.' })
      if (w.hudBounds && w.workArea) {
        const topOk = near(w.hudBounds.y, w.workArea.y + 24, 6)
        const bottomOk = near(w.hudBounds.y + w.hudBounds.height, w.workArea.y + w.workArea.height - 24, 6)
        const ok = position === 'top' ? topOk : bottomOk
        push({ name: `HUD position (${position})`, state: ok ? 'pass' : 'fail', detail: `HUD at y=${w.hudBounds.y}, screen work area y=${w.workArea.y}–${w.workArea.y + w.workArea.height} (display scale ${w.scale ?? 1}).` })
      }
      const u = useStore.getState().update
      push({ name: 'Updates', state: u.state === 'error' ? 'fail' : 'pass', detail: u.state === 'unsupported' ? (u.message ?? 'Not available in this build.') : `Status: ${u.state}${u.version ? ` (${u.version})` : ''}. Use “Check for updates” to test a real download.` })
    } catch (e) {
      push({ name: 'Self-test', state: 'fail', detail: e instanceof Error ? e.message : String(e) })
    } finally {
      setRunning(false)
    }
  }

  const copy = async () => {
    setCopying(true)
    try {
      const backend = await new Promise<string>((resolve) => {
        const on = (e: Event) => { clearTimeout(t); window.removeEventListener('diagnostics', on); resolve((e as CustomEvent<string>).detail) }
        const t = setTimeout(() => { window.removeEventListener('diagnostics', on); resolve('(the engine did not answer in time)') }, 10_000)
        window.addEventListener('diagnostics', on)
        client.send({ type: 'diagnostics.get' })
      })
      const api = window.api
      const info = api ? await api.appInfo().catch(() => null) : null
      const win = api ? await api.windowState().catch(() => null) : null
      const scrub = (t: string) => t.replace(/([\\/]Users[\\/])[^\\/]+/gi, '$1<user>')
      const st = useStore.getState()
      const app = [
        '',
        '--- desktop app ---',
        `app: ${info ? `v${info.version} ${info.packaged ? 'installed' : 'dev'}` : 'n/a'} · data dir: ${info ? scrub(info.dataDir) : 'n/a'}`,
        `update: ${JSON.stringify(st.update)}`,
        `windows: ${win ? JSON.stringify(win) : 'n/a'}`,
        `connection: ${st.conn} · backend: ${st.backend?.status}${st.backend?.error ? ` (${scrub(st.backend.error)})` : ''}`,
        `user agent: ${navigator.userAgent}`,
        ...(stepsRef.current.length ? ['', '--- self-test ---', ...stepsRef.current.map((s) => `${s.state.toUpperCase()} ${s.name}: ${s.detail}`)] : []),
      ].join('\n')
      const text = backend + '\n' + app
      setReport(text)
      try {
        await navigator.clipboard.writeText(text)
        st.toast('Diagnostics copied — it contains no e-mail address, tokens or chat text.')
      } catch {
        st.toast('Could not use the clipboard — select the text below and copy it.', 'warn')
      }
    } finally {
      setCopying(false)
    }
  }

  return (
    <div className="rounded-xl border border-line bg-card p-3 text-[12.5px]">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => void selfTest()} disabled={running || busy} title={busy ? 'Wait until the AI has finished its task' : undefined}>
          {running ? <LoaderCircle size={14} className="spin" /> : <FlaskConical size={14} />} Run {OS_NAME} self-test
        </Button>
        <Button size="sm" onClick={() => void copy()} disabled={copying}>
          {copying ? <LoaderCircle size={14} className="spin" /> : <ClipboardCopy size={14} />} Copy diagnostics
        </Button>
      </div>
      <p className="text-muted">The self-test briefly opens the HUD and glow overlay and sends a test notification. Diagnostics never include your e-mail, tokens, chat text or user name.</p>
      {steps.length > 0 && (
        <ul className="mt-2 space-y-1.5" aria-label="Self-test results">
          {steps.map((s) => (
            <li key={s.name} className="flex items-start gap-2">
              {s.state === 'pass' ? <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-ok" /> : s.state === 'fail' ? <CircleAlert size={15} className="mt-0.5 shrink-0 text-danger" /> : <Eye size={15} className="mt-0.5 shrink-0 text-warn" />}
              <span className={cx('selectable', s.state === 'fail' && 'text-danger')}><b>{s.name}</b> — {s.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {report && <textarea readOnly value={report} aria-label="Diagnostics report" rows={6} className="selectable mt-2 w-full resize-y rounded-lg border border-line bg-soft p-2 font-mono text-[11px] outline-none" />}
    </div>
  )
}
