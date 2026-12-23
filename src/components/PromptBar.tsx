import { ArrowUp, AudioLines, Mic, ShieldCheck, ShieldOff, Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { client } from '../lib/backend'
import { voice } from '../lib/voice'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '../store'
import { ModelMenu } from './ModelMenu'
import { PROVIDERS, agentName, useProvider } from '../lib/providers'
import { findModel, setOther, suggestTools, useVector } from '../lib/vector'
import { ModelPicker } from './ModelPicker'
import type { Provider } from '../types'
import { Visualizer } from './Visualizer'
import { cx } from './ui'

export function PromptBar() {
  const agentState = useStore((s) => s.agentState)
  const activeChat = useStore((s) => s.activeChatId)
  const v = useStore((s) => s.voice)
  const settings = useStore((s) => s.settings)
  const toast = useStore((s) => s.toast)
  const [text, setText] = useState('')
  const area = useRef<HTMLTextAreaElement>(null)
  const busy = agentState !== 'idle'
  const provider = useProvider()
  const name = agentName(provider)
  const listening = v.mode === 'listening' || v.mode === 'speaking' || v.mode === 'transcribing' // (model loading no longer covers the text box)

  useEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
  }, [text])

  const send = () => {
    const t = text.trim()
    if (!t) return
    const running = useStore.getState().runningChatId
    if (busy && running && running !== activeChat) {
      // the engine would refuse this (it belongs to another chat): say so here and keep the draft instead of losing it
      toast(`${agentName(useStore.getState().runProvider)} is still working in another chat. Stop it or wait until it finishes — your message is kept.`, 'warn')
      return
    }
    if (provider === 'other' && !findModel(useVector.getState().profiles, useStore.getState().settings.other_model ?? undefined)) {
      toast('Choose a model first (at the bottom right). Your message is kept.', 'warn')
      return
    }
    if (!client.send({ type: 'chat.send', chat_id: activeChat, text: t, provider })) {
      toast('Not connected to the engine yet — your message is kept.', 'error')
      return // keep the draft: a message typed during a reconnect must not vanish
    }
    setText('')
  }

  const setHandsFree = (on: boolean) => {
    client.send({ type: 'settings.set', patch: { hands_free: on } })
    void voice.setHandsFree(on)
  }

  const approvalsOn = settings.approval_mode !== 'never'
  const toggleApprovals = () => {
    if (approvalsOn && !window.confirm(`Turn OFF approvals?\n\n${name} will delete files, send messages, make purchases and change settings WITHOUT asking you first.\n\n(Signing in to accounts will still always ask.)`)) return
    client.send({ type: 'settings.set', patch: { approval_mode: approvalsOn ? 'never' : 'smart' } })
  }

  const heard = v.heard.length > 70 ? `…${v.heard.slice(-70)}` : v.heard
  const status = v.mode === 'transcribing' ? (v.modelState === 'loading' ? 'Preparing speech recognition (first time only)…' : 'Transcribing…') : v.mode === 'speaking' ? `${name} is speaking — talk to interrupt` : v.mode === 'listening' ? (settings.hands_free ? (settings.wake_word_enabled ? `Listening — say “${settings.wake_word}”` : 'Listening…') : settings.live_voice ? 'Listening — I start while you speak' : 'Listening — release to send') : ''
  const label = v.mode === 'listening' && heard ? `“${heard}”` : status

  return (
    <div className="mx-auto w-full max-w-(--chat-w) px-6 pb-5">
      {busy && (
        <div className="mb-2 flex items-center justify-between px-1 text-[12px] text-muted">
          <span>{agentState === 'paused' ? 'Paused — waiting for your instruction' : `${agentName(useStore.getState().runProvider ?? provider)} is working — send a message to redirect it, or press Stop.`}</span>
          <span className="font-mono">Esc Esc · Ctrl+Shift+Esc = emergency stop</span>
        </div>
      )}
      <div className={cx('rounded-[calc(22px*var(--round))] border bg-card p-2.5 shadow-sm transition-shadow focus-within:shadow-md', listening ? 'border-accent' : 'border-line')}>
        <div className="flex items-end gap-2">
          <div className="relative min-w-0 flex-1">
            {listening && (
              <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex h-[44px] items-center gap-3 rounded-xl bg-card px-3">
                <Visualizer level={v.level} active={v.mode !== 'transcribing'} bars={36} height={30} className="flex-1" />
                <span className="max-w-[75%] shrink-0 truncate text-[12.5px] text-muted" aria-hidden>{label}</span>
                {/* the user's own words change all the time: screen readers only hear the state */}
                <span className="sr-only" aria-live="polite">{status}</span>
              </div>
            )}
            <textarea
              ref={area}
              rows={1}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  send()
                }
              }}
              placeholder={busy ? `Redirect ${name}…` : `Tell ${name} what to do on your PC`}
              className="selectable block max-h-[200px] min-h-[44px] w-full resize-none bg-transparent px-3 py-[10px] text-[15px] outline-none placeholder:text-muted"
              aria-label="Message"
            />
          </div>
          <button
            aria-label={`Talk to ${name}`}
            title="Click to talk (it sends when you stop speaking) — or hold to talk. Hotkey: Alt+Space"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              void voice.pttDown()
            }}
            onPointerUp={() => voice.pttUp()}
            onPointerCancel={() => voice.pttUp()}
            className={cx('no-drag flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors', v.mode === 'listening' && !settings.hands_free ? 'bg-accent text-accent-fg' : 'text-muted hover:bg-hover hover:text-ink')}
          >
            <Mic size={19} />
          </button>
          {busy && !text.trim() ? (
            <button aria-label="Stop" title="Stop" onClick={() => client.send({ type: 'agent.stop' })} className="no-drag flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-danger text-white hover:brightness-110">
              <Square size={15} fill="currentColor" />
            </button>
          ) : (
            <button aria-label="Send" title="Send (Enter)" disabled={!text.trim()} onClick={send} className="no-drag flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg transition-opacity hover:bg-accent-hover disabled:opacity-40">
              <ArrowUp size={20} />
            </button>
          )}
        </div>
        <div className="@container mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 whitespace-nowrap px-1.5 text-[12px] text-muted">
          <button onClick={() => setHandsFree(!settings.hands_free)} aria-label={`Hands-free ${settings.hands_free ? 'on' : 'off'}`} title={`Hands-free ${settings.hands_free ? 'on' : 'off'}`} aria-pressed={settings.hands_free} className={cx('no-drag flex items-center gap-1.5 rounded-full px-2.5 py-1 transition-colors hover:bg-hover', settings.hands_free && 'bg-accent/15 text-accent')}>
            <AudioLines size={14} /> <span className="@max-[560px]:hidden">Hands-free {settings.hands_free ? 'on' : 'off'}</span>
          </button>
          <button onClick={toggleApprovals} aria-label={`Approvals ${approvalsOn ? 'on' : 'off'}`} aria-pressed={approvalsOn} title={approvalsOn ? `${name} asks before risky actions (click to turn off). Sign-ins always ask.` : `${name} will NOT ask before risky actions (click to turn on). Sign-ins still always ask.`} className={cx('no-drag flex items-center gap-1.5 rounded-full px-2.5 py-1 transition-colors hover:bg-hover', approvalsOn ? '' : 'bg-warn/15 text-warn')}>
            {approvalsOn ? <ShieldCheck size={14} /> : <ShieldOff size={14} />} <span className="@max-[560px]:hidden">Approvals {approvalsOn ? 'on' : 'off'}</span>
          </button>
          <span className="hidden xl:inline">Hold <kbd className="rounded border border-line px-1 font-mono text-[11px]">Alt</kbd>+<kbd className="rounded border border-line px-1 font-mono text-[11px]">Space</kbd> to talk</span>
          <span className="ml-auto" />
          <ContextMeter />
          <ProviderSwitch />
          {provider === 'other' ? <OtherModelMenu /> : <ModelMenu />}
        </div>
      </div>
    </div>
  )
}

/** Pick which AI answers the next message. Each chat remembers its AI; you can also switch inside a chat. */
function ProviderSwitch() {
  const provider = useProvider()
  const busy = useStore((s) => s.agentState !== 'idle')
  const ready = useStore(useShallow((s) => ({ claude: !!s.auth?.subscription_ok, chatgpt: !!s.codex?.subscription_ok })))
  const setUi = useStore((s) => s.setUi)
  const toast = useStore((s) => s.toast)
  const pick = (p: Provider) => {
    if (p === provider) return
    if (p === 'other') { const st = useStore.getState(); if (!st.settings.other_model) { const first = suggestTools('desktop'); if (first) setOther(first) } }
    else if (!ready[p]) {
      toast(`${PROVIDERS[p].name} isn’t connected yet — connect it in Settings → Accounts.`, 'warn')
      setUi({ settingsOpen: true, settingsTab: 'account' })
      return
    }
    setUi({ composeProvider: p })
    client.send({ type: 'settings.set', patch: { provider: p } }) // new chats start with the AI you used last
  }
  return (
    <div role="radiogroup" aria-label="AI" className="no-drag mr-1 flex rounded-full border border-line bg-soft p-0.5">
      {(['claude', 'chatgpt', 'other'] as Provider[]).map((p) => (
        <button key={p} role="radio" aria-label={p === 'other' ? 'Other' : PROVIDERS[p].name} aria-checked={p === provider} disabled={busy} title={busy ? 'Wait until the current task has finished' : p === 'other' ? 'Use a model from API Providers or Local Models' : `Answer with ${PROVIDERS[p].name}`} onClick={() => pick(p)} className={cx('flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors disabled:cursor-not-allowed', p === provider ? (p === 'chatgpt' ? 'bg-gpt text-white' : p === 'other' ? 'bg-accent text-accent-fg' : 'bg-claude text-white') : 'text-muted hover:text-ink')}>
          <span className={cx('h-2 w-2 rounded-full', p === provider ? 'bg-current' : p === 'other' ? 'bg-accent' : p === 'chatgpt' ? 'bg-gpt' : 'bg-claude')} /> <span className={cx(p !== provider && '@max-[560px]:hidden')}>{p === 'other' ? 'Other' : PROVIDERS[p].name}</span>
        </button>
      ))}
    </div>
  )
}

function OtherModelMenu() {
  const ref = useStore((s) => s.settings.other_model) ?? undefined
  const busy = useStore((s) => s.agentState !== 'idle')
  return <ModelPicker tools value={ref} disabled={busy} onPick={(r) => r && setOther(r)} label="Model for OS Agent" />
}

const fmtTokens = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))

/** How full the open chat's context window is (the AI forgets / compacts older messages when it fills up). */
function ContextMeter() {
  const provider = useProvider()
  const info = useStore((s) => s.context[provider])
  const pct = info ? Math.min(100, Math.round((info.used * 100) / info.window)) : 0
  const tone = pct >= 90 ? 'text-danger' : pct >= 70 ? 'text-warn' : 'text-muted'
  const bar = pct >= 90 ? 'bg-danger' : pct >= 70 ? 'bg-warn' : 'bg-accent'
  const detail = info
    ? `${fmtTokens(info.used)} of ${fmtTokens(info.window)} tokens used${info.approx ? ' (an estimate — ChatGPT only reports totals per task)' : ''}.${pct >= 80 ? ' Start a new chat soon to keep answers sharp.' : ''}`
    : 'Nothing used yet. This shows how full the AI’s memory for this chat is.'
  return (
    <div role="meter" aria-label="Context used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} title={`Context ${info?.approx ? '~' : ''}${pct}% full — ${detail}`} className={cx('no-drag mr-1 hidden items-center gap-1.5 rounded-full px-2 py-1 text-[12px] sm:flex', tone)}>
      <span className="hidden h-1.5 w-12 overflow-hidden @min-[680px]:block rounded-full bg-hover"><span className={cx('block h-full rounded-full transition-all', bar)} style={{ width: `${pct}%` }} /></span>
      <span className="tabular-nums"><span className="hidden @min-[680px]:inline">Context </span>{info?.approx ? '~' : ''}{pct}%</span>
    </div>
  )
}
