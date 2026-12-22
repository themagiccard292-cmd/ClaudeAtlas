import { AlertTriangle, Download, Info, LoaderCircle, Monitor, PanelLeft, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { ApprovalModal, respond } from './components/ApprovalModal'
import { ChatView } from './components/ChatView'
import { Hud } from './components/Hud'
import { WhatsNew } from './components/WhatsNew'
import { AUTHORS, BRAND } from './lib/changelog'
import { LiveView } from './components/LiveView'
import { Overlay } from './components/Overlay'
import { PromptBar } from './components/PromptBar'
import { SettingsModal } from './components/SettingsModal'
import { SignIn } from './components/SignIn'
import { Sidebar, WorkflowDialog, createNew, sectionName } from './components/Sidebar'
import { ApiProviders } from './components/ApiProviders'
import { ConfirmDialog } from './components/Confirm'
import { LocalModels } from './components/LocalModels'
import { ChatHeaderButtons, VectorChatView, chatMarkdown } from './components/VectorChat'
import { canUseTools, setOther, startVector, suggestTools, useVector, vectorBusy } from './lib/vector'
import { IconButton, VectorMark, cx } from './components/ui'
import { client } from './lib/backend'
import { liveBus } from './lib/live'
import { applyAppearance, chromeColors } from './lib/theme'
import { notifyFromEvent } from './lib/notify'
import { CustomizeDrawer } from './components/Customize'
import { saveText } from './lib/files'
import { CommandPalette } from './components/CommandPalette'
import { ScheduleDialog } from './components/ScheduleDialog'
import { LegalModal } from './components/LegalModal'
import { AgentsView } from './components/AgentsView'
import { AgentDialog } from './components/AgentDialog'
import { ComputersDialog } from './components/ComputersDialog'
import { AccountDialog } from './components/AccountDialog'
import { RemoteBanner } from './components/RemoteBanner'
import { agentName, useProvider } from './lib/providers'
import { voice } from './lib/voice'
import { useStore } from './store'
import type { BackendInfo } from './types'

const route = () => (location.hash.startsWith('#/hud') ? 'hud' : location.hash.startsWith('#/overlay') ? 'overlay' : 'main')
const isMain = () => route() === 'main'

/** Connect to the Python backend (port/token come from Electron; `?port=&token=` allows browser dev/testing). */
function useBootstrap(): void {
  useEffect(() => {
    const st = useStore.getState
    let connectedTo = ''
    const connect = (info: BackendInfo) => {
      st().setBackend(info)
      if (info.status === 'ready' && `${info.port}:${info.token}` !== connectedTo) {
        connectedTo = `${info.port}:${info.token}`
        client.connect(info)
      }
    }
    client.onState = (c) => st().setConn(c)
    client.onFrame = (b) => liveBus.setFrame(b)
    client.onEvent = (e) => {
      if (isMain()) voice.handleBackendEvent(e)
      liveBus.handle(e)
      if (isMain()) {
        notifyFromEvent(e)
        // 'auto' minimize: the main process steps the window aside only once Claude really acts on the screen
        if (e.type === 'item' && (e.item as { role?: string } | undefined)?.role === 'action') void window.api?.runAction?.()
      }
      st().handleEvent(e)
      if (e.type === 'ready' && isMain()) {
        const id = st().activeChatId
        if (id) client.send({ type: 'chat.load', id }) // events missed while disconnected
      }
    }
    if (isMain()) voice.init(client)
    const offUpdate = isMain() ? window.api?.onUpdateStatus((u) => st().setUpdate(u)) : undefined

    const q = new URLSearchParams(location.search)
    let off = () => {}
    if (q.get('port') && q.get('token')) {
      connect({ port: Number(q.get('port')), token: q.get('token') as string, status: 'ready' })
    } else if (window.api) {
      void window.api.backendInfo().then((i) => i && connect(i))
      off = window.api.onBackendStatus(connect)
    }
    return () => {
      off()
      offUpdate?.()
      client.disconnect()
    }
  }, [])
}

function useThemeAndHud(): void {
  const theme = useStore((s) => s.settings.theme)
  const settingsLoaded = useStore((s) => s.ready !== null)
  const handsFree = useStore((s) => s.settings.hands_free)
  const hudEnabled = useStore((s) => s.settings.hud_enabled)
  const agentState = useStore((s) => s.agentState)
  const hotkeys = useStore((s) => s.ready?.hotkeys)
  const provider = useProvider()
  const { accent, density, look } = useStore(useShallow((s) => ({ accent: s.settings.accent, density: s.settings.density, look: s.settings.look })))

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && mq.matches)
      if (isMain() && !settingsLoaded) return // the last look is already painted (restoreCachedLook)
      applyAppearance({ accent, density, look }, dark, isMain(), provider)
      // keep the native title-bar buttons in the same colour as the chosen surface (main window only)
      const c = isMain() && settingsLoaded ? chromeColors() : null
      if (c) void window.api?.setChrome?.(c.bg, c.fg)
    }
    apply()
    if (isMain() && settingsLoaded) void window.api?.setTheme(theme) // HUD/overlay start with defaults: never push them to the main process
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [theme, settingsLoaded, accent, density, look, provider])

  useEffect(() => {
    if (isMain()) void voice.setHandsFree(handsFree) // HUD/overlay windows must NOT open their own microphones
  }, [handsFree])

  // Alt+Space fallback only when the backend's low-level key hook is unavailable
  useEffect(() => (hotkeys === false ? window.api?.onPttToggle(() => voice.pttToggle()) : undefined), [hotkeys])

  // Ctrl+Alt+Y / Ctrl+Alt+N answer the oldest pending approval without clicking anything
  useEffect(() => window.api?.onApprovalKey((approve) => {
    const a = useStore.getState().approvals[0]
    if (a) respond(a.id, approve)
  }), [])

  // The global Ctrl+Alt+Y/N shortcuts exist ONLY while an approval is waiting (AltGr layouts type characters with Ctrl+Alt)
  const approvalCount = useStore((s) => s.approvals.length)
  useEffect(() => {
    if (isMain()) void window.api?.setApprovalKeys(approvalCount > 0)
  }, [approvalCount])

  // A downloaded update installs by itself, but only when you are really away: no run, nothing open, no input for 2 minutes
  const updateState = useStore((s) => s.update.state)
  const lastInput = useRef(Date.now())
  useEffect(() => {
    const bump = () => { lastInput.current = Date.now() }
    for (const ev of ['keydown', 'pointerdown', 'mousemove']) window.addEventListener(ev, bump, { passive: true })
    return () => { for (const ev of ['keydown', 'pointerdown', 'mousemove']) window.removeEventListener(ev, bump) }
  }, [])
  useEffect(() => {
    if (!isMain() || updateState !== 'ready') return
    const t = setInterval(() => {
      const ui = useStore.getState().ui
      const busy = useStore.getState().agentState !== 'idle' || ui.settingsOpen || ui.workflowDraft || useStore.getState().approvals.length > 0 || vectorBusy() || useStore.getState().agents.some((a) => a.running)
      if (!busy && Date.now() - lastInput.current > 120_000) void window.api?.installUpdate()
    }, 15_000)
    return () => clearInterval(t)
  }, [updateState])

  // While Claude acts: Mini-HUD pill, floating live view and Claude's on-screen cursor (the main window steps aside)
  const liveMode = useStore((s) => s.settings.live_view)
  const agentCursor = useStore((s) => s.settings.agent_cursor || s.settings.screen_glow)
  const hudPosition = useStore((s) => s.settings.hud_position)
  const hudScale = useStore((s) => s.settings.look.hud_scale)
  const minimizeMode = useStore((s) => s.settings.minimize_mode)
  useEffect(() => {
    if (!window.api || !isMain()) return
    const active = agentState === 'running' || agentState === 'paused'
    void window.api.setRunUi({
      active,
      hud: hudEnabled,
      overlay: agentCursor,
      // never hide the window when there is no HUD to get back with, or when you are watching the live panel inside it
      minimize: liveMode === 'panel' || !hudEnabled ? 'never' : minimizeMode,
      hudPosition,
      hudScale: hudScale / 100,
    })
  }, [agentState, hudEnabled, liveMode, agentCursor, hudPosition, minimizeMode, hudScale])
}

function Splash({ error, action }: { text?: string; error?: string; action?: () => void }) {
  return (
    <div className="drag flex h-full flex-col items-center justify-center gap-3 bg-bg p-8 text-center">
      <VectorMark size={64} />
      {error ? (
        <>
          <div className="mt-2 font-serif text-2xl">Something went wrong</div>
          <p className="selectable no-drag max-w-[460px] text-[13.5px] text-muted">{error}</p>
          {action && <button onClick={action} className="no-drag rounded-xl border border-line bg-card px-4 py-2 text-sm hover:bg-hover">Restart</button>}
        </>
      ) : (
        <>
          <div className="mt-3 font-serif text-[34px] font-medium leading-none tracking-tight">{BRAND}</div>
          <div className="text-[12px] font-medium uppercase tracking-[0.28em] text-muted">By {AUTHORS}</div>
          <LoaderCircle size={18} className="spin mt-3 text-muted" aria-label="Starting" />
        </>
      )}
    </div>
  )
}

function UpdateBanner() {
  const u = useStore((s) => s.update)
  if (u.state !== 'ready' && u.state !== 'downloading') return null
  return (
    <div className="rise fixed left-1/2 top-12 z-[65] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 rounded-2xl border border-accent/40 bg-card p-4 shadow-2xl">
      {u.state === 'downloading' ? (
        <>
          <div className="flex items-center gap-2 text-[14px] font-medium"><LoaderCircle size={17} className="spin text-accent" /> Downloading update{u.version ? ` ${u.version}` : ''}… {u.percent ?? 0}%</div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-hover"><div className="h-full rounded-full bg-accent transition-all" style={{ width: `${u.percent ?? 0}%` }} /></div>
        </>
      ) : (
        <div className="flex items-center gap-4">
          <div className="min-w-0 flex-1"><div className="text-[15px] font-semibold">Update {u.version} is ready</div><div className="text-[12.5px] text-muted">Restart to finish — it takes a few seconds.</div></div>
          <button onClick={() => void window.api?.installUpdate()} className="flex h-12 shrink-0 items-center gap-2 rounded-xl bg-accent px-6 text-[15px] font-semibold text-accent-fg shadow-md transition hover:bg-accent-hover active:scale-[.98]"><Download size={18} /> Update now</button>
        </div>
      )}
    </div>
  )
}

function Toasts() {
  const toasts = useStore((s) => s.toasts)
  const dismiss = useStore((s) => s.dismissToast)
  return (
    <div className="pointer-events-none fixed bottom-24 left-1/2 z-[70] flex -translate-x-1/2 flex-col items-center gap-2">
      {toasts.map((t) => (
        <div key={t.id} role="status" className={cx('rise pointer-events-auto flex max-w-[560px] items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[13px] shadow-lg', t.kind === 'error' ? 'border-danger/40 bg-card text-danger' : t.kind === 'warn' ? 'border-warn/40 bg-card text-warn' : 'border-line bg-card')}>
          {t.kind === 'info' ? <Info size={16} className="mt-0.5 shrink-0" /> : <AlertTriangle size={16} className="mt-0.5 shrink-0" />}
          <span className="selectable">{t.text}</span>
          <button onClick={() => dismiss(t.id)} aria-label="Dismiss" className="ml-1 text-muted hover:text-ink">
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  )
}

function exportChat(title: string, items: import('./types').Item[]): void {
  const lines = [`# ${title}`, '']
  for (const it of items) {
    if (it.role === 'user') lines.push(`**You:** ${it.text ?? ''}`, '')
    else if (it.role === 'assistant') lines.push(`**${agentName(it.provider, it.model)}:** ${it.text ?? ''}`, '')
    else if (it.role === 'action') lines.push(`> ${it.summary ?? it.tool}${it.coord ? ` (${it.coord.join(', ')})` : ''}`, '')
    else if (it.role === 'system') lines.push(`_${it.text ?? ''}_`, '')
  }
  saveText(fileName(title), lines.join('\n'))
}
const fileName = (title: string) => `${title.replace(/[^\p{L}\p{N} ._-]+/gu, '_').slice(0, 60) || 'chat'}.md`

function Shell() {
  const { sidebarOpen, settingsOpen, workflowDraft } = useStore(useShallow((s) => ({ sidebarOpen: s.ui.sidebarOpen, settingsOpen: s.ui.settingsOpen, workflowDraft: s.ui.workflowDraft })))
  const osTitle = useStore((s) => s.chats.find((c) => c.id === s.activeChatId)?.title ?? '')
  const vectorTitle = useVector((s) => s.chat?.title ?? '')
  const setUi = useStore((s) => s.setUi)
  const agentState = useStore((s) => s.agentState)
  const ready = useStore((s) => s.ready)
  const livePanel = useStore((s) => s.ui.livePanel)
  const liveMode = useStore((s) => s.settings.live_view)
  const showPanel = useStore((s) => s.ui.view === 'chats') && liveMode !== 'off' && (livePanel || (liveMode === 'panel' && agentState !== 'idle'))
  const whatsNew = useStore((s) => s.ui.whatsNew)
  const items = useStore((s) => s.items)
  const provider = useProvider()
  const palette = useStore((s) => s.ui.palette)
  const view = useStore((s) => s.ui.view)
  const title = view === 'chats' ? osTitle : view === 'chat' ? vectorTitle : sectionName(view)
  const hasModel = useVector((s) => s.profiles.some((p) => p.models.some(canUseTools)))
  const canRun = useStore((s) => !!(s.auth?.subscription_ok || s.codex?.subscription_ok || s.settings.other_model || s.items.length)) || hasModel
  // No subscription, but there is a model that can do the work: start with that one instead of with a sign-in message.
  const connected = useStore((s) => (s.auth && s.codex ? !!(s.auth.subscription_ok || s.codex.subscription_ok) : null))
  useEffect(() => {
    const st = useStore.getState()
    if (view !== 'chats' || connected !== false || !hasModel || st.ui.composeProvider || st.agentState !== 'idle') return
    if (!st.settings.other_model) { const first = suggestTools('desktop'); if (first) setOther(first) }
    st.setUi({ composeProvider: 'other' })
  }, [view, connected, hasModel])
  const agentDraft = useStore((s) => s.ui.agentDraft)
  const computersOpen = useStore((s) => s.ui.computersOpen)
  const customize = useStore((s) => s.ui.customize)
  const accountOpen = useStore((s) => s.ui.accountOpen)
  const scheduleFor = useStore((s) => s.ui.scheduleFor)

  // show "What's new" once per version (first launch after an update)
  useEffect(() => {
    const v = ready?.version
    if (!v) return
    try {
      if (localStorage.getItem('seenVersion') !== v) {
        setUi({ whatsNew: true })
      }
    } catch { /* storage unavailable: skip */ }
  }, [ready?.version, setUi])
  const closeWhatsNew = () => {
    try { if (ready?.version) localStorage.setItem('seenVersion', ready.version) } catch { /* ignore */ }
    setUi({ whatsNew: false })
  }

  // keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      const k = e.key.toLowerCase()
      if (k === 'p' && e.shiftKey) { e.preventDefault(); setUi({ palette: !useStore.getState().ui.palette }) }
      else if (k === 'n') { e.preventDefault(); createNew() }
      else if (k === 'b') { e.preventDefault(); setUi({ sidebarOpen: !useStore.getState().ui.sidebarOpen }) }
      else if (k === ',') { e.preventDefault(); setUi({ settingsOpen: true, settingsTab: 'general' }) }
      else if (k === 'k') { e.preventDefault(); const v = useStore.getState().ui.view; setUi({ sidebarOpen: true, ...(v === 'chat' || v === 'chats' ? {} : { view: 'chat' as const }) }); setTimeout(() => document.getElementById('chat-search')?.focus(), 50) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setUi])

  return (
    <div className="flex h-full">
      {sidebarOpen && <Sidebar />}
      <main className="relative flex min-w-0 flex-1 flex-col bg-bg">
        <header className="drag flex h-10 shrink-0 items-center gap-1 pl-2 pr-[150px]">
          <IconButton label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'} onClick={() => setUi({ sidebarOpen: !sidebarOpen })}>
            <PanelLeft size={18} />
          </IconButton>
          <span className="min-w-0 flex-1 truncate text-center text-[13px] text-muted">{title}</span>
          {view === 'chat' && <ChatHeaderButtons />}
          {((view === 'chats' && items.length > 0) || (view === 'chat' && vectorTitle)) && (
            <IconButton label="Export chat (Markdown)" onClick={() => { if (view === 'chats') return exportChat(title || 'chat', items); const c = chatMarkdown(); if (c) saveText(fileName(c.title), c.text) }}>
              <Download size={18} />
            </IconButton>
          )}
          {liveMode !== 'off' && view === 'chats' && (
            <IconButton label={showPanel ? 'Hide live view' : 'Show live view'} onClick={() => setUi({ livePanel: !livePanel })} className={showPanel ? 'text-accent' : ''}>
              <Monitor size={18} />
            </IconButton>
          )}
          {agentState !== 'idle' && (
            <span className="flex items-center gap-1.5 text-[12px] text-accent">
              <LoaderCircle size={13} className="spin" /> {agentState === 'paused' ? 'Paused' : 'Working'}
            </span>
          )}
        </header>
        {ready && ready.os_errors.length > 0 && <div className="mx-6 mb-2 rounded-xl bg-danger/10 px-3 py-2 text-[12.5px] text-danger">{ready.os_errors.join(' · ')}</div>}
        {view === 'agents' ? (
          <div className="min-h-0 flex-1"><AgentsView /></div>
        ) : view === 'chat' ? (
          <div className="min-h-0 flex-1"><VectorChatView /></div>
        ) : view === 'local' ? (
          <div className="min-h-0 flex-1"><LocalModels /></div>
        ) : view === 'api' ? (
          <div className="min-h-0 flex-1"><ApiProviders /></div>
        ) : !canRun ? (
          <div className="min-h-0 flex-1"><SignIn inApp canContinue={false} onContinue={() => undefined} /></div>
        ) : (
          <>
            <div className="min-h-0 flex-1">
              <ChatView />
            </div>
            <PromptBar />
          </>
        )}
      </main>
      {showPanel && (
        <aside className="flex w-[430px] shrink-0 flex-col border-l border-line bg-soft">
          <div className="drag flex h-10 shrink-0 items-center gap-2 px-4 text-[12px] font-medium">
            <span className="relative flex h-2.5 w-2.5"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-danger opacity-60" /><span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-danger" /></span>
            LIVE <span className="font-normal text-muted">{agentName(provider)}’s screen</span>
          </div>
          <div className="px-3"><LiveView /></div>
          <p className="px-4 pt-3 text-[12px] leading-relaxed text-muted">Watch {agentName(provider)}’s cursor work on your primary monitor in real time. ({agentName(provider)} itself perceives the screen in snapshots; this view is live video for you.)</p>
        </aside>
      )}
      {customize && <CustomizeDrawer />}
      {settingsOpen && <SettingsModal />}
      {whatsNew && ready && <WhatsNew version={ready.version} onClose={closeWhatsNew} />}
      {workflowDraft && <WorkflowDialog />}
      {scheduleFor && <ScheduleDialog workflowId={scheduleFor} />}
      {palette && <CommandPalette />}
      {agentDraft && <AgentDialog key={agentDraft.id ?? 'new'} />}
      {computersOpen && <ComputersDialog />}
      {accountOpen && <AccountDialog />}
      <ConfirmDialog />
      <RemoteBanner />
      <ApprovalModal />
      <UpdateBanner />
      <Toasts />
    </div>
  )
}

export default function App() {
  useBootstrap()
  useThemeAndHud()
  const { backend, auth, codex } = useStore(useShallow((s) => ({ backend: s.backend, auth: s.auth, codex: s.codex })))
  const [stay, setStay] = useState(false) // keep the Connect screen up after the first sign-in so you can add the other AI too
  const anyReady = !!(auth?.subscription_ok || codex?.subscription_ok)
  useEffect(() => { if (auth && codex && !anyReady) setStay(true) }, [auth, codex, anyReady])
  useEffect(() => (isMain() ? startVector() : undefined), [])
  useEffect(() => {
    if (isMain()) void window.api?.appInfo().then((i) => { if (i.backupFailed) useStore.getState().toast('The safety copy of your data before this update could not be made (is the disk full?). It will be tried again at the next start.', 'warn') })
  }, [])
  // AI Chat, Local Models and API Providers need no subscription, so the Connect screen can be skipped (and stays skipped)
  const [skipped, setSkipped] = useState(() => { try { return localStorage.getItem('skipConnect') === '1' } catch { return false } })
  const skip = () => { try { localStorage.setItem('skipConnect', '1') } catch { /* asked again next time */ } setSkipped(true); useStore.getState().setUi({ view: 'chat' }) }

  const r = route()
  if (r === 'hud') return <Hud />
  if (r === 'overlay') return <Overlay />
  if (!backend || backend.status === 'starting' || backend.status === 'restarting') return <Splash />
  if (backend.status === 'failed') return <Splash error={backend.error} action={() => void window.api?.restartBackend()} />
  if (!auth || !codex) return <Splash />
  return (
    <>
      {skipped || (anyReady && !stay) ? <Shell /> : <SignIn canContinue={anyReady} onContinue={() => setStay(false)} onSkip={skip} />}
      <LegalModal />
    </>
  )
}
