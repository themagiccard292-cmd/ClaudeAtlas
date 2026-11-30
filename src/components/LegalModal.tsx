import { useEffect, useRef } from 'react'
import privacy from '../../docs/PRIVACY.md?raw'
import terms from '../../docs/TERMS.md?raw'
import { useStore } from '../store'
import { Markdown } from './Markdown'
import { Modal, cx } from './ui'

export type LegalDoc = 'privacy' | 'terms'

const DOCS: Array<{ id: LegalDoc; label: string; text: string }> = [
  { id: 'privacy', label: 'Privacy Policy', text: privacy },
  { id: 'terms', label: 'Terms & Conditions', text: terms },
]

/** Privacy Policy + Terms & Conditions. The text lives in docs/PRIVACY.md and docs/TERMS.md (also linked from the README). */
export function LegalModal() {
  const doc = useStore((s) => s.ui.legal)
  const setUi = useStore((s) => s.setUi)
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => { scroller.current?.scrollTo({ top: 0 }) }, [doc])
  useEffect(() => {
    if (!doc) return
    // Esc closes only this page, not a Settings window that may be open behind it
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setUi({ legal: null }) } }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [doc, setUi])
  if (!doc) return null
  const current = DOCS.find((d) => d.id === doc) ?? DOCS[0]
  return (
    <div className="fixed inset-0 z-[55]">
      <Modal title={current.label} onClose={() => setUi({ legal: null })} width="max-w-[720px]">
        <div role="tablist" aria-label="Legal documents" className="flex gap-1 border-b border-line px-4 pt-2">
          {DOCS.map((d) => (
            <button key={d.id} role="tab" aria-selected={d.id === doc} onClick={() => setUi({ legal: d.id })} className={cx('no-drag -mb-px rounded-t-lg border-b-2 px-3 py-2 text-[13.5px] transition-colors', d.id === doc ? 'border-accent font-medium' : 'border-transparent text-muted hover:text-ink')}>
              {d.label}
            </button>
          ))}
        </div>
        <div ref={scroller} className="legal selectable min-h-0 flex-1 overflow-y-auto px-7 py-5" style={{ maxHeight: '68vh' }}>
          <Markdown text={current.text} />
        </div>
      </Modal>
    </div>
  )
}
