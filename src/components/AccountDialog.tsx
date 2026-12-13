import { CheckCircle2, Cloud, Laptop, LoaderCircle, Monitor, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { client } from '../lib/backend'
import { useStore } from '../store'
import type { AccountDevice } from '../types'
import { Button, IconButton, Modal, Toggle, cx } from './ui'

const GoogleG = () => (
  <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.3 5.7c4.3-4 6.8-9.8 7-17.1z" />
    <path fill="#FBBC05" d="M10.5 28.7a14.5 14.5 0 0 1 0-9.4l-7.9-6.1a24 24 0 0 0 0 21.6l7.9-6.1z" />
    <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.3-5.7c-2 1.4-4.9 2.3-8.6 2.3-6.3 0-11.6-4.2-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z" />
  </svg>
)

const seen = (d: AccountDevice) => (d.online ? 'online' : 'offline')

function Device({ d }: { d: AccountDevice }) {
  const [confirming, setConfirming] = useState(false)
  const trust = d.trust
  return (
    <div className="rounded-xl border border-line bg-card p-3" data-device={d.name}>
      <div className="flex items-center gap-3">
        <Laptop size={18} className="shrink-0 text-muted" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[14px] font-medium"><span className="truncate">{d.name}</span>{d.is_self && <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[11px] text-accent">This computer</span>}</div>
          <div className="flex items-center gap-1.5 text-[12px] text-muted"><span className={cx('h-2 w-2 rounded-full', d.online ? 'bg-ok' : 'bg-line')} />{d.os} · {seen(d)}{d.runs_agents && ' · runs agents'}</div>
        </div>
        {!d.is_self && trust === 'trusted' && <><span className="flex items-center gap-1 text-[12px] text-ok"><CheckCircle2 size={14} /> Approved here</span><Button size="sm" onClick={() => client.send({ type: 'account.untrust', id: d.id })}>Stop trusting</Button></>}
        {!d.is_self && trust !== 'trusted' && <Button size="sm" variant="primary" onClick={() => setConfirming(true)}>{trust === 'changed' ? 'Review…' : 'Approve…'}</Button>}
        {!d.is_self && <IconButton label={`Remove ${d.name} from my account`} onClick={() => { if (window.confirm(`Remove “${d.name}” from your account? It can no longer be reached or controlled; it can sign in again later (and would need approving again).`)) client.send({ type: 'account.remove_device', id: d.id }) }}><Trash2 size={15} /></IconButton>}
      </div>
      {confirming && !d.is_self && (
        <div className="mt-3 rounded-xl bg-soft p-3 text-[12.5px] leading-relaxed">
          {trust === 'changed' && <p className="mb-2 flex items-start gap-1.5 text-danger"><TriangleAlert size={14} className="mt-0.5 shrink-0" /> This computer’s security key CHANGED since you approved it. Only continue if you reinstalled DZA OS Agent on it yourself.</p>}
          <p>Check that <b>{d.name}</b> shows this same code under “This computer’s code”, then approve. Approving lets that computer’s agents <b>talk</b> to this one (what it may actually do here is set separately below — both are OFF until you switch them on).</p>
          <div className="my-2 select-all rounded-lg bg-card px-3 py-2 text-center font-mono text-[15px] tracking-wider" aria-label="Security code">{d.fingerprint}</div>
          <div className="flex justify-end gap-2"><Button size="sm" onClick={() => setConfirming(false)}>Cancel</Button><Button size="sm" variant="primary" onClick={() => { client.send({ type: 'account.trust', id: d.id }); setConfirming(false) }}>Codes match — approve</Button></div>
        </div>
      )}
    </div>
  )
}

/** Optional DZA account: sign in with Google, link computers, choose what the others may do here. */
export function AccountDialog() {
  const a = useStore((s) => s.account)
  const setUi = useStore((s) => s.setUi)
  const [name, setName] = useState('')
  const close = () => setUi({ accountOpen: false })
  useEffect(() => { client.send({ type: 'account.status' }) }, [])
  useEffect(() => { if (a?.device_name) setName(a.device_name) }, [a?.device_name])
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }) // eslint-disable-line react-hooks/exhaustive-deps
  const set = (patch: Record<string, unknown>) => client.send({ type: 'account.set', ...patch })
  const others = a?.devices.filter((d) => !d.is_self) ?? []
  return (
    <Modal title="DZA account" onClose={close} width="max-w-[680px]">
      <div className="max-h-[74vh] space-y-4 overflow-y-auto p-5">
        {!a?.signed_in ? (
          <div className="space-y-3">
            <div className="flex items-start gap-3 rounded-2xl border border-line bg-card p-4">
              <Cloud size={26} className="mt-0.5 shrink-0 text-accent" />
              <div className="text-[13.5px] leading-relaxed">
                <div className="font-serif text-[18px]">An account is optional</div>
                DZA OS Agent works fully without one. Sign in only if you want to <b>link your computers</b>: create an agent on any of them, let <b>one computer run it</b>, and let it look at and control the others (commands, screen, mouse, keyboard) — wherever you are.
              </div>
            </div>
            {a?.notice && <p className="rounded-xl bg-warn/15 px-3 py-2 text-[13px] text-warn">{a.notice}</p>}
            {a?.error && <p className="rounded-xl bg-danger/10 px-3 py-2 text-[13px] text-danger selectable">{a.error}</p>}
            {a && !a.configured ? <p className="text-[13px] text-muted">The account service isn’t set up in this build.</p> : a?.login_pending ? (
              <div className="flex items-center gap-3 rounded-xl bg-soft p-3 text-[13.5px]"><LoaderCircle size={16} className="spin shrink-0" /> Finish signing in with Google in the browser window that just opened…<span className="flex-1" /><Button size="sm" onClick={() => client.send({ type: 'account.login' })}>Open it again</Button><Button size="sm" onClick={() => client.send({ type: 'account.cancel_login' })}>Cancel</Button></div>
            ) : (
              <Button variant="primary" className="h-11 w-full text-[14.5px]" onClick={() => client.send({ type: 'account.login' })} disabled={!a || a.busy}><GoogleG /> Sign in with Google</Button>
            )}
            <ul className="space-y-1.5 text-[12.5px] leading-relaxed text-muted">
              <li>• You sign in on Google’s own page in your browser — this app never sees your Google password.</li>
              <li>• The account stores your email, your computers’ names and the agents’ names and jobs. Commands, screens and agent notes between your computers are <b>end-to-end encrypted</b>: the server only carries scrambled data it can’t read.</li>
              <li>• Nothing is ever controlled remotely unless you approve that computer <i>and</i> switch it on, separately, on the computer being controlled.</li>
            </ul>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-3 rounded-2xl border border-line bg-card p-3">
              {a.user?.avatar ? <img src={a.user.avatar} alt="" referrerPolicy="no-referrer" className="h-10 w-10 rounded-full" /> : <span className="flex h-10 w-10 items-center justify-center rounded-full bg-accent font-semibold text-accent-fg">{(a.user?.email || '?')[0].toUpperCase()}</span>}
              <div className="min-w-0 flex-1"><div className="truncate text-[14.5px] font-medium">{a.user?.name || a.user?.email}</div><div className="truncate text-[12.5px] text-muted">{a.user?.email}</div></div>
              <Button onClick={() => { if (window.confirm('Sign out on this computer? Your other computers stay linked. This computer stops accepting anything from them, and its remote permissions are reset to OFF.')) client.send({ type: 'account.logout' }) }}>Sign out</Button>
            </div>
            {a.error && <p className="rounded-xl bg-danger/10 px-3 py-2 text-[13px] text-danger selectable">{a.error}</p>}

            <section>
              <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-muted">This computer</h3>
              <div className="space-y-3 rounded-2xl border border-line bg-card p-4">
                <div className="flex items-end gap-2">
                  <label className="block flex-1 text-[13px] font-medium">Name
                    <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} className="selectable mt-1 h-9 w-full rounded-xl border border-line bg-bg px-3 text-[13.5px] outline-none focus:border-accent" />
                  </label>
                  <Button disabled={!name.trim() || name.trim() === a.device_name} onClick={() => set({ device_name: name.trim() })}>Rename</Button>
                </div>
                <div className="text-[12.5px] text-muted">This computer’s code: <span className="selectable font-mono text-ink">{a.fingerprint}</span> <span>(shown on your other computers when you approve this one)</span></div>
                <label className="flex items-start gap-3 text-[13.5px]"><span className="flex-1"><b>Run my account’s agents here</b><span className="block text-[12.5px] text-muted">Agents you set to run on this computer start working here (it must stay on, with DZA OS Agent open).</span></span><Toggle label="Run my account's agents on this computer" checked={a.runs_agents} onChange={(v) => set({ runs_agents: v })} /></label>
                <label className="flex items-start gap-3 text-[13.5px]"><span className="flex-1"><b>Let my other computers’ agents run commands here</b><span className="block text-[12.5px] text-muted">Only computers you approved. Risky commands still ask <i>you</i>, on this computer, first.</span></span><Toggle label="Let my other computers run commands here" checked={a.allow_commands} onChange={(v) => set({ allow_commands: v })} /></label>
                <label className="flex items-start gap-3 text-[13.5px]"><span className="flex-1"><b>Let my other computers see and control this screen</b><span className="block text-[12.5px] text-muted">Screenshots, mouse and keyboard. Banking, mail and password windows stay hidden (Privacy Guard); press <b>Esc twice</b> or the Stop button to cut it off instantly.</span></span><Toggle label="Let my other computers see and control this screen" checked={a.allow_screen} onChange={(v) => { if (!v || window.confirm('Allow agents on your approved computers to see this screen and use its mouse and keyboard?\n\nSensitive windows stay hidden and you can stop it any time (Esc twice).')) set({ allow_screen: v }) }} /></label>
              </div>
            </section>

            <section>
              <h3 className="mb-2 flex items-center gap-2 text-[12px] font-semibold uppercase tracking-wide text-muted">My computers <Button size="sm" onClick={() => client.send({ type: 'account.refresh' })}>Refresh</Button></h3>
              <div className="space-y-2">
                {a.devices.map((d) => <Device key={d.id} d={d} />)}
              </div>
              {others.length === 0 && <p className="mt-2 flex items-start gap-2 rounded-xl bg-soft p-3 text-[12.5px] leading-relaxed text-muted"><Monitor size={15} className="mt-0.5 shrink-0" /> Install DZA OS Agent on your other computers and sign in with the same Google account — they will show up here. <b>Approve each computer on every computer</b> (both ways), after checking the matching codes.</p>}
              {others.some((d) => d.trust !== 'trusted') && <p className="mt-2 flex items-start gap-2 rounded-xl bg-soft p-3 text-[12.5px] leading-relaxed text-muted"><ShieldCheck size={15} className="mt-0.5 shrink-0" /> New computers must be approved here before they can talk to this one — someone who only knows your Google password can’t take control without being approved on your computer.</p>}
            </section>
          </>
        )}
      </div>
    </Modal>
  )
}
