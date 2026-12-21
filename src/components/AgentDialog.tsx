import { useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { client } from '../lib/backend'
import { useStore } from '../store'
import type { AgentInfo, Provider } from '../types'
import { Button, Modal, Toggle, cx } from './ui'
import { LOGIN_LABEL } from '../lib/platform'
import { modelKey, parseModel, useVector } from '../lib/vector'

function Seg<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: Array<[T, string]>; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="no-drag flex rounded-xl border border-line bg-card p-0.5">
      {options.map(([v, l]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)} className={cx('h-8 flex-1 rounded-[10px] px-3 text-[13px] transition-colors', value === v ? (v === 'chatgpt' ? 'bg-gpt text-white' : v === 'claude' ? 'bg-claude text-white' : 'bg-accent text-accent-fg') : 'hover:bg-hover')}>{l}</button>
      ))}
    </div>
  )
}

/** Create / edit an agent. */
export function AgentDialog() {
  const draft = useStore((s) => s.ui.agentDraft)
  const setUi = useStore((s) => s.setUi)
  const computers = useStore((s) => s.computers)
  const account = useStore((s) => s.account)
  const ready = useStore(useShallow((s) => ({ claude: !!s.auth?.subscription_ok, chatgpt: !!s.codex?.subscription_ok })))
  const defaultProvider = useStore((s) => s.settings.provider)
  const profiles = useVector((s) => s.profiles)
  const [where, setWhere] = useState<'local' | 'account'>(() => (draft?.account ? 'account' : 'local'))
  const [host, setHost] = useState<string>(() => draft?.account?.host ?? account?.device_id ?? '')
  const [f, setF] = useState<Partial<AgentInfo>>(() => ({ name: '', role: '', provider: defaultProvider, mode: 'standby', interval_min: 30, enabled: true, browser: true, computers: [], autonomy: 'ask_risky', ...draft }))
  useEffect(() => {
    let active = true
    void useVector.getState().refresh().then(() => {
      const preferred = useVector.getState().agentDefault
      if (active && !draft?.id && preferred) setF((fields) => fields.model_ref === undefined ? { ...fields, model_ref: preferred } : fields)
    }).catch(() => undefined)
    return () => { active = false }
  }, [])
  if (!draft) return null
  const editing = !!draft.id
  const signedIn = !!account?.signed_in
  const isAccount = signedIn && where === 'account'
  const devices = account?.devices ?? []
  const linked = devices.filter((d) => !d.is_self)
  const close = () => setUi({ agentDraft: null })
  const set = (p: Partial<AgentInfo>) => setF((cur) => ({ ...cur, ...p }))
  const toggleComputer = (id: string) => set({ computers: (f.computers ?? []).includes(id) ? (f.computers ?? []).filter((c) => c !== id) : [...(f.computers ?? []), id] })
  const valid = !!f.name?.trim() && !!f.role?.trim()
  const save = () => {
    if (!valid) return
    const body = { name: f.name?.trim(), role: f.role?.trim(), provider: f.provider, mode: f.mode, interval_min: Number(f.interval_min) || 30, enabled: f.enabled, browser: f.browser, computers: f.computers, autonomy: f.autonomy }
    if (isAccount) client.send({ type: 'cloud.agents.save', id: draft.account?.row, host, ...body, computers: (f.computers ?? []).filter((c) => c.startsWith('dev:')) })
    else client.send({ type: 'agents.save', id: draft.id, ...body, cli_model: f.cli_model, model_ref: f.model_ref,
      browser: f.model_ref ? false : f.browser, computers: f.model_ref ? [] : f.computers })
    close()
  }
  const hasLocal = (f.computers ?? []).includes('local')
  return (
    <Modal title={editing ? `Edit ${draft.name}` : 'New agent'} onClose={close} width="max-w-[640px]">
      <div className="max-h-[72vh] space-y-4 overflow-y-auto p-5">
        <label className="block text-[13px] font-medium">Name
          <input autoFocus value={f.name ?? ''} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Morning briefing" className="selectable mt-1 h-10 w-full rounded-xl border border-line bg-card px-3 text-[14px] outline-none focus:border-accent" />
        </label>
        <label className="block text-[13px] font-medium">Its job — what should it do?
          <textarea value={f.role ?? ''} onChange={(e) => set({ role: e.target.value })} rows={5} placeholder="Describe the job like you would to an assistant. Be specific: where to look, what counts as important, when to tell you." className="selectable mt-1 w-full resize-y rounded-xl border border-line bg-card px-3 py-2 text-[14px] outline-none focus:border-accent" />
        </label>
        <div>
          <div className="mb-1 text-[13px] font-medium">Which AI runs it</div>
          <Seg<Provider> label="AI" value={f.provider ?? 'claude'} onChange={(v) => set({ provider: v })} options={[['claude', 'Claude'], ['chatgpt', 'ChatGPT']]} />
          {!f.model_ref && !ready[f.provider ?? 'claude'] && <p className="mt-1 text-[12px] text-warn">Connect this subscription in Settings → Accounts before running the agent.</p>}
          {!isAccount && <label className="mt-2 block text-[13px]">API or local model
            <select value={f.model_ref ? modelKey(f.model_ref) : ''} onChange={(e) => set({ model_ref: parseModel(e.target.value) ?? null })}
              className="mt-1 block w-full rounded-xl border border-line bg-card px-3 py-2">
              <option value="">Use the subscription above</option>
              {profiles.flatMap((profile) => profile.models.map((model) => {
                const key = modelKey({ providerId: profile.id, modelId: model.id })
                return <option key={key} value={key}>{profile.name} · {model.name}</option>
              }))}
            </select>
          </label>}
          {!isAccount && !f.model_ref && <label className="mt-2 block text-[13px]">Subscription model
            <input value={f.cli_model ?? ''} maxLength={80} onChange={(e) => set({ cli_model: e.target.value })}
              placeholder="Use the account default" className="selectable mt-1 block w-full rounded-xl border border-line bg-card px-3 py-2" />
          </label>}
          {f.model_ref && !isAccount && <p className="mt-1 text-[12px] text-muted">API and local models run text tasks on this device. Choose a subscription to use browser or computer tools.</p>}
        </div>
        <div>
          <div className="mb-1 text-[13px] font-medium">When does it work?</div>
          <Seg label="When" value={f.mode ?? 'standby'} onChange={(v) => set({ mode: v })} options={[['schedule', 'On a schedule'], ['standby', 'When I message it'], ['once', 'Once']]} />
          {f.mode === 'schedule' && (
            <label className="mt-2 flex items-center gap-2 text-[13px]">Every
              <input type="number" min={1} max={1440} aria-label="Minutes between runs" value={f.interval_min ?? 30} onChange={(e) => set({ interval_min: Number(e.target.value) })} className="selectable h-9 w-24 rounded-xl border border-line bg-card px-3 outline-none focus:border-accent" /> minutes
            </label>
          )}
          <p className="mt-1.5 text-[12px] text-muted">“Always on” means it wakes by itself while DZA Vector is running (turn on “{LOGIN_LABEL}” in Settings to keep it going). It only uses your AI plan while it is actually working.</p>
        </div>
        {(!f.model_ref || isAccount) && <div className="rounded-xl border border-line p-3">
          <div className="flex items-center justify-between text-[13px] font-medium">Its own web browser <Toggle label="Own browser" checked={!!f.browser} onChange={(v) => set({ browser: v })} /></div>
          <p className="mt-1 text-[12px] text-muted">A private browser window with its own cookies — nothing shared with your browser or other agents. It can’t sign in or type passwords: you sign in yourself once (Open browser), and the agent reuses the session.</p>
        </div>}
        {signedIn && (
          <div className="rounded-xl border border-line p-3">
            <div className="mb-1 text-[13px] font-medium">Where does it live?</div>
            <Seg<'local' | 'account'> label="Where" value={where} onChange={(v) => { if (!editing) setWhere(v) }} options={[['local', 'Only on this computer'], ['account', 'My account (any computer)']]} />
            {editing && <p className="mt-1 text-[12px] text-muted">An agent can’t be moved between “only this computer” and “my account” — create a new one instead.</p>}
            {isAccount && (
              <label className="mt-2 block text-[13px] font-medium">Which computer runs it
                <select aria-label="Computer that runs this agent" value={host} onChange={(e) => setHost(e.target.value)} className="no-drag mt-1 h-9 w-full rounded-xl border border-line bg-card px-3 text-[13.5px] outline-none focus:border-accent">
                  {devices.map((d) => <option key={d.id} value={d.id}>{d.name}{d.is_self ? ' (this computer)' : ''}{d.online ? '' : ' — offline'}{d.runs_agents ? '' : ' — hosting is off'}</option>)}
                </select>
                {devices.find((d) => d.id === host && !d.runs_agents) && <span className="mt-1 block text-[12px] font-normal text-warn">That computer isn’t set to run account agents yet — open DZA account on it and switch on “Run my account’s agents here”.</span>}
                <span className="mt-1 block text-[12px] font-normal text-muted">Only that computer runs the agent (and uses your AI plan there). Every computer of your account can see it, message it and change it.</span>
              </label>
            )}
          </div>
        )}
        {(!f.model_ref || isAccount) && <div className="rounded-xl border border-line p-3">
          <div className="text-[13px] font-medium">Computers it may use</div>
          <div className="mt-2 space-y-1.5">
            {!isAccount && computers.map((c) => (
              <label key={c.id} className="flex items-center gap-2.5 text-[13px]"><input type="checkbox" checked={(f.computers ?? []).includes(c.id)} onChange={() => toggleComputer(c.id)} className="h-4 w-4 accent-[var(--c-accent)]" /> {c.name} <span className="text-muted">{c.kind === 'local' ? '(runs PowerShell here)' : `(${c.user ? c.user + '@' : ''}${c.host})`}</span></label>
            ))}
            {signedIn && (isAccount ? devices.filter((d) => d.id !== host) : linked).map((d) => (
              <label key={d.id} className="flex items-center gap-2.5 text-[13px]"><input type="checkbox" checked={(f.computers ?? []).includes('dev:' + d.id)} onChange={() => toggleComputer('dev:' + d.id)} className="h-4 w-4 accent-[var(--c-accent)]" /> {d.name} <span className="text-muted">(linked computer · {d.os}{d.online ? '' : ', offline'}{!isAccount && d.trust !== 'trusted' ? ', not approved here yet' : ''})</span></label>
            ))}
          </div>
          {!isAccount && <button type="button" className="no-drag mt-2 text-[12.5px] text-accent underline underline-offset-2" onClick={() => setUi({ computersOpen: true })}>Add or manage computers</button>}
          {(f.computers ?? []).some((c) => c.startsWith('dev:')) && <p className="mt-2 rounded-lg bg-soft p-2 text-[12px] leading-relaxed text-muted">Linked computers: the agent can run commands there and — if that computer’s owner switched it on — see its screen and use its mouse and keyboard. Each computer decides this for itself, and its owner can stop it any time.</p>}
          {(f.computers ?? []).length > 0 && (
            <div className="mt-3">
              <div className="mb-1 text-[12.5px] font-medium">Approvals for commands</div>
              <Seg label="Approvals" value={f.autonomy ?? 'ask_risky'} onChange={(v) => set({ autonomy: v })} options={[['ask_risky', 'Ask for risky ones'], ['ask_all', 'Ask for every command']]} />
              <p className="mt-1 text-[12px] text-muted">Risky commands (deleting, installing, restarting, admin…) <b>always</b> need your OK — even if you turned approvals off elsewhere.</p>
              {hasLocal && <p className="mt-1 text-[12px] text-warn">“This PC” gives the agent a PowerShell on this computer (it cannot see or control your screen).</p>}
            </div>
          )}
        </div>}
        <div className="flex items-center justify-between text-[13px] font-medium">Turned on <Toggle label="Agent enabled" checked={!!f.enabled} onChange={(v) => set({ enabled: v })} /></div>
      </div>
      <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
        <Button onClick={close}>Cancel</Button>
        <Button variant="primary" disabled={!valid} onClick={save}>{editing ? 'Save changes' : 'Create agent'}</Button>
      </div>
    </Modal>
  )
}
