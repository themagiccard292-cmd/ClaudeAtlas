import { Check, ChevronDown, Plus, Search } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { canUseTools, findModel, perMillion, tokens, useVector, type ModelRef } from '../lib/vector'
import { useStore } from '../store'
import { cx } from './ui'

/** Every model from API Providers and Local Models in one menu. `tools`: only offer the ones that can work as an agent. */
export function ModelPicker({ value, onPick, tools = false, empty, placeholder = 'Choose a model', field = false, disabled, label = 'Model' }: {
  value?: ModelRef; onPick: (r: ModelRef | undefined) => void; tools?: boolean; empty?: string; placeholder?: string; field?: boolean; disabled?: boolean; label?: string
}) {
  const profiles = useVector((s) => s.profiles)
  const setUi = useStore((s) => s.setUi)
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [box, setBox] = useState<React.CSSProperties>({ visibility: 'hidden' })
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const current = findModel(profiles, value)
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const groups = profiles.map((p) => ({ p, models: p.models.filter((m) => (!tools || canUseTools(m)) && words.every((w) => `${p.name} ${m.name} ${m.id}`.toLowerCase().includes(w))) })).filter((g) => g.models.length)
  const total = profiles.reduce((n, p) => n + p.models.length, 0)

  // a fixed box next to the button, so it is never cut off by a dialog or a scrolling list
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const r = button.current?.getBoundingClientRect()
      if (!r) return
      const width = Math.min(Math.max(320, field ? r.width : 0), innerWidth - 16)
      const up = r.top > innerHeight - r.bottom
      setBox({ width, left: Math.max(8, Math.min(field ? r.left : r.right - width, innerWidth - width - 8)), maxHeight: Math.min(440, (up ? r.top : innerHeight - r.bottom) - 16), ...(up ? { bottom: innerHeight - r.top + 8 } : { top: r.bottom + 8 }) })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open, field])
  useEffect(() => {
    if (!open) return
    setQ('')
    const down = (e: MouseEvent) => { if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); button.current?.focus() }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      e.preventDefault()
      const all = [...menu.current?.querySelectorAll<HTMLElement>('[role=menuitemradio]') ?? []]
      const i = all.indexOf(document.activeElement as HTMLElement)
      all[Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus()
    }
    window.addEventListener('mousedown', down)
    window.addEventListener('keydown', key, true) // before the dialog behind it closes itself
    return () => { window.removeEventListener('mousedown', down); window.removeEventListener('keydown', key, true) }
  }, [open])
  const pick = (r: ModelRef | undefined) => { onPick(r); setOpen(false); button.current?.focus() }
  const go = (view: 'api' | 'local') => { setOpen(false); setUi({ view, settingsOpen: false, agentDraft: null }) }

  const row = (r: ModelRef | undefined, name: string, detail: string) => {
    const on = r ? value?.providerId === r.providerId && value.modelId === r.modelId : !value
    return (
      <button type="button" key={r?.modelId ?? ''} role="menuitemradio" aria-checked={on} onClick={() => pick(r)} className="no-drag flex w-full items-start gap-2 rounded-xl px-3 py-1.5 text-left hover:bg-hover">
        <span className="min-w-0 flex-1"><span className="block truncate text-[13.5px] font-medium" title={r?.modelId}>{name}</span>{detail && <span className="block truncate text-[12px] text-muted">{detail}</span>}</span>
        {on && <Check size={16} className="mt-0.5 shrink-0 text-accent" />}
      </button>
    )
  }
  return (
    <>
      <button ref={button} type="button" disabled={disabled} aria-label={`${label}: ${current?.model.name ?? empty ?? placeholder}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        className={cx('no-drag flex min-w-0 items-center gap-1 transition-colors hover:bg-hover disabled:opacity-50', field ? 'h-10 w-full rounded-xl border border-line bg-card px-3 text-[13.5px]' : 'rounded-full px-2.5 py-1 text-[12px]', open && 'bg-hover')}>
        <span className={cx('truncate text-left', field && 'flex-1', current ? 'font-medium text-ink' : value ? 'text-warn' : 'text-muted')}>{current?.model.name ?? (value ? 'Model removed — choose another' : empty ?? placeholder)}</span>
        {field && current && <span className="shrink-0 truncate text-[12px] text-muted">{current.profile.name}</span>}
        <ChevronDown size={13} className={cx('shrink-0 text-muted transition-transform', open && 'rotate-180')} />
      </button>
      {open && createPortal(
        <div ref={menu} role="menu" aria-label={label} style={box} className="rise no-drag fixed z-[80] flex flex-col overflow-hidden rounded-2xl border border-line bg-card shadow-xl">
          {total > 6 && (
            <label className="flex items-center gap-2 border-b border-line px-3.5 py-2.5"><Search size={14} className="text-muted" />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search models" aria-label="Search models" style={{ outline: 'none' }} className="selectable min-w-0 flex-1 bg-transparent text-[13.5px] placeholder:text-muted" />
            </label>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {empty && !q && row(undefined, empty, '')}
            {groups.map(({ p, models }) => (
              <div key={p.id}>
                <div className="px-3 pb-0.5 pt-2 text-[11.5px] text-muted">{p.name}</div>
                {models.map((m) => row({ providerId: p.id, modelId: m.id }, m.name, [
                  p.kind === 'llama' || p.kind === 'ollama' ? 'Runs on this computer, free' : m.inputPrice !== undefined && m.outputPrice !== undefined ? `${perMillion(m.inputPrice)} in · ${perMillion(m.outputPrice)} out per million` : '',
                  m.context ? `${tokens(m.context)} context` : '',
                ].filter(Boolean).join(' · ')))}
              </div>
            ))}
            {groups.length === 0 && <p className="px-3 py-3 text-[13px] text-muted">{q ? 'No model matches that.' : tools && total ? 'None of your models can use tools, which this needs. If one can, switch on “Can use tools” for it in API Providers.' : 'You haven’t added any models yet.'}</p>}
          </div>
          <div className="flex gap-1 border-t border-line p-1.5">
            <button type="button" onClick={() => go('api')} className="no-drag flex flex-1 items-center gap-1.5 rounded-xl px-3 py-1.5 text-[12.5px] text-muted hover:bg-hover hover:text-ink"><Plus size={14} /> API provider</button>
            <button type="button" onClick={() => go('local')} className="no-drag flex flex-1 items-center gap-1.5 rounded-xl px-3 py-1.5 text-[12.5px] text-muted hover:bg-hover hover:text-ink"><Plus size={14} /> Local model</button>
          </div>
        </div>, document.body)}
    </>
  )
}
