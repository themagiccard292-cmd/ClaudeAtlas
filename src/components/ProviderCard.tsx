import { Check, CheckCircle2, Copy, ExternalLink, LoaderCircle, LogOut, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { client } from '../lib/backend'
import { PROVIDERS } from '../lib/providers'
import { useStore } from '../store'
import type { Subscription } from '../types'
import { Badge, Button, VectorMark, cx } from './ui'

function CopyBox({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <div className="flex items-center gap-2 rounded-xl border border-line bg-card py-2 pl-3.5 pr-2">
      <code className="selectable min-w-0 flex-1 truncate font-mono text-[12.5px]">{text}</code>
      <button aria-label="Copy" className="rounded-lg p-1.5 text-muted hover:bg-hover hover:text-ink" onClick={() => { void navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500) }}>
        {done ? <Check size={15} /> : <Copy size={15} />}
      </button>
    </div>
  )
}

const COPY: Record<Subscription, { install: string; signIn: string; installing: string; how: string; installNote: string; blurb: string }> = {
  claude: {
    install: 'Install Claude Code', signIn: 'Sign in with Claude Pro', installing: 'Installing Claude Code…',
    how: 'You’ll finish signing in on claude.ai in your browser.', installNote: 'Runs Anthropic’s official installer (no Node.js or Python needed). Takes about a minute.',
    blurb: 'Uses your Claude subscription through the official Claude Code app. No API key.',
  },
  chatgpt: {
    install: 'Install Codex (for ChatGPT)', signIn: 'Sign in with ChatGPT', installing: 'Installing Codex…',
    how: 'You’ll finish signing in on chatgpt.com in your browser.', installNote: 'Runs OpenAI’s official Codex installer (no Node.js needed). Takes about a minute.',
    blurb: 'Uses your ChatGPT plan through OpenAI’s official Codex app. No API key.',
  },
}

/** One AI account: install → sign in → connected. Shared by the first-run screen and Settings → Accounts. */
export function ProviderCard({ which, settings = false }: { which: Subscription; settings?: boolean }) {
  const meta = PROVIDERS[which]
  const copy = COPY[which]
  const status = useStore((s) => (which === 'chatgpt' ? s.codex : s.auth))
  const login = useStore((s) => s.login[which])
  const install = useStore((s) => s.install[which])
  const open = (url: string) => void window.api?.openExternal(url)
  const ok = !!status?.subscription_ok
  const missing = !!status && !status.cli_found
  const wrongBilling = !!status && status.logged_in && !status.subscription_ok

  return (
    <div className={cx('rounded-2xl border bg-card p-5 text-left', which === 'chatgpt' ? 'border-gpt/40' : 'border-claude/40')} data-provider-card={which}>
      <div className="flex items-center gap-3">
        <VectorMark size={34} provider={which} />
        <div className="min-w-0 flex-1">
          <div className="text-[16px] font-semibold" style={{ color: `var(--c-${meta.tone})` }}>{meta.name}</div>
          <div className="text-[12px] text-muted">{copy.blurb}</div>
        </div>
        {ok && <Badge tone="ok"><CheckCircle2 size={12} className="mr-1" /> Connected</Badge>}
      </div>

      {!status && <div className="mt-4 flex items-center gap-2 text-[13px] text-muted"><LoaderCircle size={15} className="spin" /> Checking…</div>}

      {ok && settings && (
        <div className="mt-4 flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
          {status?.email && <span className="truncate text-ink">{status.email}</span>}
          <Badge tone="neutral">{status?.plan ? `${meta.name} ${status.plan}` : meta.plan}</Badge>
          <span>via {meta.product} {status?.version}</span>
          <Button size="sm" variant="secondary" className="ml-auto" onClick={() => client.send({ type: 'auth.logout', which })}><LogOut size={14} /> Sign out</Button>
        </div>
      )}

      {missing && (
        <div className="mt-4 space-y-3">
          {install.active ? (
            <div className="rounded-xl border border-line bg-soft p-4 text-center">
              <div className="flex items-center justify-center gap-2.5 text-[14px] font-medium" style={{ color: `var(--c-${meta.tone})` }}><LoaderCircle size={17} className="spin" /> {copy.installing}</div>
              <p className="selectable mt-2 truncate font-mono text-[12px] text-muted">{install.lines[install.lines.length - 1] ?? 'Starting the official installer…'}</p>
            </div>
          ) : (
            <>
              <Button variant="primary" size="lg" className={cx('w-full', which === 'chatgpt' && '!bg-gpt')} onClick={() => client.send({ type: 'auth.install', which })}>{copy.install}</Button>
              {install.error && <p className="text-[13px] text-danger">{install.error}</p>}
              <p className="text-center text-[12px] text-muted">{copy.installNote}</p>
              <details className="rounded-xl border border-line px-3 py-2 text-[13px]">
                <summary className="cursor-pointer text-muted">Install it manually instead</summary>
                <div className="mt-2 space-y-2">
                  <CopyBox text={status?.install_command ?? ''} />
                  <div className="flex gap-2">
                    <Button className="flex-1" onClick={() => client.send({ type: 'auth.status', which, force: true })}><RefreshCw size={15} /> Check again</Button>
                    {status?.install_guide_url && <Button onClick={() => open(status.install_guide_url)}><ExternalLink size={15} /> Guide</Button>}
                  </div>
                </div>
              </details>
            </>
          )}
        </div>
      )}

      {status && !missing && !ok && (
        <div className="mt-4">
          {wrongBilling && <div className="mb-3 rounded-xl bg-warn/15 px-4 py-3 text-[13px] leading-relaxed text-warn">{status.message}</div>}
          {login.active ? (
            <div className="rounded-xl border border-line bg-soft p-4">
              <div className="flex items-center justify-center gap-2.5 text-[14px] font-medium" style={{ color: `var(--c-${meta.tone})` }}><LoaderCircle size={17} className="spin" /> Finish signing in in your browser…</div>
              <p className="mt-2 text-center text-[12.5px] text-muted">This card turns green as soon as you’re signed in.</p>
              {login.url && (
                <div className="mt-3 space-y-2">
                  <div className="text-[12.5px] text-muted">Browser didn’t open? Use this link:</div>
                  <CopyBox text={login.url} />
                  <Button size="sm" onClick={() => open(login.url)}><ExternalLink size={14} /> Open sign-in page</Button>
                </div>
              )}
              <div className="mt-3 text-center"><Button variant="ghost" size="sm" onClick={() => client.send({ type: 'auth.cancel', which })}>Cancel</Button></div>
            </div>
          ) : (
            <>
              <Button variant="primary" size="lg" className={cx('w-full', which === 'chatgpt' && '!bg-gpt')} onClick={() => client.send({ type: 'auth.login', which })}>{copy.signIn}</Button>
              <p className="mt-2 text-center text-[12px] text-muted">{copy.how}</p>
              {login.error && <p className="mt-2 text-[13px] text-danger">{login.error}</p>}
            </>
          )}
        </div>
      )}
    </div>
  )
}
