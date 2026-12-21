import { X } from 'lucide-react'
import { useEffect, type ButtonHTMLAttributes, type ReactNode } from 'react'
import vectorIcon from '../vector.svg'

export const cx = (...c: Array<string | false | null | undefined>): string => c.filter(Boolean).join(' ')

export function VectorMark({ size = 24, className }: { size?: number; className?: string }) {
  return <img src={vectorIcon} width={size} height={size} alt="" className={cx('shrink-0', className)} draggable={false} />
}

/** Agent avatar, tinted by its existing subscription provider. */
export function RobotMark({ size = 24, className = '', provider }: { size?: number; className?: string; provider?: 'claude' | 'chatgpt' }) {
  const tint = provider === 'chatgpt' ? 'var(--c-gpt)' : provider === 'claude' ? 'var(--c-claude)' : undefined
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" className={cx(!tint && 'text-accent', 'shrink-0', className)} style={tint ? { color: tint } : undefined} aria-hidden="true">
      <line x1="24" y1="12" x2="24" y2="6.5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
      <circle cx="24" cy="5" r="3" fill="currentColor" />
      <rect x="3" y="21" width="5" height="9" rx="2.5" fill="currentColor" />
      <rect x="40" y="21" width="5" height="9" rx="2.5" fill="currentColor" />
      <rect x="8" y="12" width="32" height="26" rx="9" fill="currentColor" />
      <rect x="12.5" y="17" width="23" height="15.5" rx="6" fill="var(--c-bg)" />
      <circle cx="19.2" cy="24" r="3.1" fill="currentColor" />
      <circle cx="28.8" cy="24" r="3.1" fill="currentColor" />
      <rect x="20.5" y="28.6" width="7" height="1.9" rx="0.95" fill="currentColor" opacity="0.8" />
      <rect x="15" y="39.5" width="18" height="5" rx="2.5" fill="currentColor" />
    </svg>
  )
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'sm' | 'md' | 'lg' }
export function Button({ variant = 'secondary', size = 'md', className, ...p }: BtnProps) {
  const base = 'inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-colors disabled:opacity-50 disabled:pointer-events-none no-drag'
  const sizes = { sm: 'h-8 px-3 text-[13px]', md: 'h-9 px-4 text-sm', lg: 'h-11 px-6 text-[15px]' }
  const variants = {
    primary: 'bg-accent text-accent-fg hover:bg-accent-hover',
    secondary: 'border border-line bg-card hover:bg-hover',
    ghost: 'hover:bg-hover',
    danger: 'bg-danger text-white hover:brightness-110',
  }
  return <button className={cx(base, sizes[size], variants[variant], className)} {...p} />
}

export function IconButton({ className, children, label, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button aria-label={label} title={label} className={cx('no-drag inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-ink disabled:opacity-40', className)} {...p}>
      {children}
    </button>
  )
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} className={cx('no-drag relative h-[22px] w-[38px] shrink-0 rounded-full transition-colors disabled:opacity-50', checked ? 'bg-accent' : 'bg-line')}>
      <span className={cx('absolute top-[3px] h-4 w-4 rounded-full bg-white shadow transition-all', checked ? 'left-[19px]' : 'left-[3px]')} />
    </button>
  )
}

export function Modal({ title, onClose, children, width = 'max-w-[780px]' }: { title: string; onClose?: () => void; children: ReactNode; width?: string }) {
  useEffect(() => {
    if (!onClose) return
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6 backdrop-blur-[2px]" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div role="dialog" aria-label={title} className={cx('rise flex max-h-full w-full flex-col overflow-hidden rounded-2xl border border-line bg-bg shadow-2xl', width)}>
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="font-serif text-lg font-semibold">{title}</h2>
          {onClose && (
            <IconButton label="Close" onClick={onClose}>
              <X size={18} />
            </IconButton>
          )}
        </div>
        {children}
      </div>
    </div>
  )
}

export function Badge({ children, tone = 'neutral', className }: { children: ReactNode; tone?: 'neutral' | 'accent' | 'warn' | 'danger' | 'ok'; className?: string }) {
  const tones = {
    neutral: 'bg-hover text-muted',
    accent: 'bg-accent/15 text-accent',
    warn: 'bg-warn/15 text-warn',
    danger: 'bg-danger/15 text-danger',
    ok: 'bg-ok/15 text-ok',
  }
  return <span className={cx('inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium leading-4', tones[tone], className)}>{children}</span>
}
