import { CheckCircle2, CircleAlert, Laptop, LoaderCircle, Server, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { client } from '../lib/backend'
import { useStore } from '../store'
import type { Computer } from '../types'
import { Button, IconButton, Modal } from './ui'

const EMPTY = { name: '', host: '', user: '', port: '22', key_path: '', os: 'windows' as Computer['os'] }

/** The computers an agent can be given. Saved on THIS PC only; remote machines are reached over SSH with a key file. */
export function ComputersDialog() {
  const computers = useStore((s) => s.computers)
  const tests = useStore((s) => s.computerTests)
  const setUi = useStore((s) => s.setUi)
  const [editing, setEditing] = useState<string | null>(null)
  const [f, setF] = useState(EMPTY)
  const [testing, setTesting] = useState<string | null>(null)
  const saving = useRef(false)
  const close = () => setUi({ computersOpen: false })
  useEffect(() => {
    // Esc closes only this dialog, not an agent editor that may be open behind it
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setUi({ computersOpen: false }) } }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [setUi])
  const startEdit = (c: Computer | null) => { setEditing(c ? c.id : 'new'); setF(c ? { name: c.name, host: c.host, user: c.user, port: String(c.port), key_path: c.key_path, os: c.os } : EMPTY) }
  const save = () => {
    saving.current = true // keep the form (and what you typed) open until the engine accepts it; a rejection shows a message and leaves it here
    client.send({ type: 'computers.save', id: editing && editing !== 'new' ? editing : undefined, name: f.name, host: f.host, user: f.user, port: Number(f.port) || 22, key_path: f.key_path, os: f.os })
  }
  useEffect(() => {
    if (saving.current) { saving.current = false; setEditing(null) }
  }, [computers])
  const test = (id: string) => { setTesting(id); client.send({ type: 'computers.test', id }); setTimeout(() => setTesting((t) => (t === id ? null : t)), 25000) }
  const field = 'selectable mt-1 h-9 w-full rounded-xl border border-line bg-card px-3 text-[13.5px] outline-none focus:border-accent'
  return (
    <Modal title="Computers" onClose={close} width="max-w-[640px]">
      <div className="max-h-[72vh] space-y-3 overflow-y-auto p-5">
        <p className="rounded-xl bg-soft p-3 text-[12.5px] leading-relaxed text-muted">Computers your agents can be allowed to use. They are saved <b>on this PC only</b>. Other computers are reached over <b>SSH with a key file</b> — the app never stores a password. (Computers linked through a DZA account are managed in the cloud-icon account menu instead.) Agents can only run commands; risky ones always ask you first.</p>
        {computers.map((c) => {
          const t = tests[c.id]
          return (
            <div key={c.id} className="flex items-center gap-3 rounded-xl border border-line bg-card p-3" data-computer={c.name}>
              {c.kind === 'local' ? <Laptop size={18} className="text-muted" /> : <Server size={18} className="text-muted" />}
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-medium">{c.name}</div>
                <div className="truncate text-[12px] text-muted">{c.kind === 'local' ? 'This computer — PowerShell, no screen access' : `${c.user ? c.user + '@' : ''}${c.host}:${c.port} · ${c.os}`}</div>
                {t && <div className={`mt-0.5 flex items-start gap-1 text-[12px] ${t.ok ? 'text-ok' : 'text-danger'}`}>{t.ok ? <CheckCircle2 size={13} className="mt-0.5 shrink-0" /> : <CircleAlert size={13} className="mt-0.5 shrink-0" />}<span className="selectable">{t.detail}</span></div>}
              </div>
              {c.kind === 'ssh' && (
                <>
                  <Button size="sm" disabled={testing === c.id} onClick={() => test(c.id)}>{testing === c.id && !t ? <LoaderCircle size={13} className="spin" /> : null} Test</Button>
                  <Button size="sm" onClick={() => startEdit(c)}>Edit</Button>
                  <IconButton label={`Delete ${c.name}`} onClick={() => { if (window.confirm(`Remove “${c.name}”? Agents lose access to it.`)) client.send({ type: 'computers.delete', id: c.id }) }}><Trash2 size={15} /></IconButton>
                </>
              )}
            </div>
          )
        })}
        {editing ? (
          <div className="space-y-2 rounded-xl border border-accent/40 p-3">
            <div className="text-[13px] font-medium">{editing === 'new' ? 'Add a computer' : 'Edit computer'}</div>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="text-[12.5px]">Name<input aria-label="Computer name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Home server" className={field} /></label>
              <label className="text-[12.5px]">Address<input aria-label="Computer address" value={f.host} onChange={(e) => setF({ ...f, host: e.target.value })} placeholder="192.168.1.20 or myserver.com" className={field} /></label>
              <label className="text-[12.5px]">User name<input aria-label="User name" value={f.user} onChange={(e) => setF({ ...f, user: e.target.value })} placeholder="me" className={field} /></label>
              <label className="text-[12.5px]">SSH port<input aria-label="SSH port" value={f.port} onChange={(e) => setF({ ...f, port: e.target.value })} className={field} /></label>
              <label className="text-[12.5px] sm:col-span-2">Key file (private key on this PC)<input aria-label="Key file" value={f.key_path} onChange={(e) => setF({ ...f, key_path: e.target.value })} placeholder="C:\Users\you\.ssh\id_ed25519" className={field} /></label>
              <label className="text-[12.5px]">System<select aria-label="System" value={f.os} onChange={(e) => setF({ ...f, os: e.target.value as Computer['os'] })} className={field}><option value="windows">Windows</option><option value="linux">Linux</option><option value="mac">macOS</option></select></label>
            </div>
            <p className="text-[12px] text-muted">The other computer needs an SSH server and your public key in its authorized keys. Use Test to check.</p>
            <div className="flex justify-end gap-2"><Button size="sm" onClick={() => setEditing(null)}>Cancel</Button><Button size="sm" variant="primary" disabled={!f.name.trim() || !f.host.trim()} onClick={save}>Save computer</Button></div>
          </div>
        ) : (
          <Button onClick={() => startEdit(null)}>Add a computer</Button>
        )}
      </div>
    </Modal>
  )
}
