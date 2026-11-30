import { Sparkles } from 'lucide-react'
import { useState } from 'react'
import { RELEASES } from '../lib/changelog'
import { Button, Modal } from './ui'

/** Shown once after the app updates (and any time from Settings → About). */
export function WhatsNew({ version, onClose }: { version: string; onClose: () => void }) {
  const [older, setOlder] = useState(false)
  const latest = RELEASES.find((r) => r.version === version) ?? RELEASES[0]
  const rest = RELEASES.filter((r) => r !== latest)
  return (
    <Modal title="What’s new" onClose={onClose} width="max-w-[560px]">
      <div className="max-h-[70vh] overflow-y-auto p-6">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent/15 text-accent"><Sparkles size={22} /></span>
          <div>
            <div className="text-[12px] font-medium uppercase tracking-wide text-accent">Version {latest.version}</div>
            <h3 className="font-serif text-[22px] font-semibold leading-snug">{latest.title}</h3>
          </div>
        </div>
        <ul className="selectable mt-5 space-y-2.5 text-[14px] leading-relaxed">
          {latest.items.map((t) => (
            <li key={t} className="flex gap-2.5"><span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />{t}</li>
          ))}
        </ul>
        {rest.length > 0 && (
          <button onClick={() => setOlder(!older)} className="mt-5 text-[13px] text-muted underline-offset-2 hover:text-ink hover:underline">{older ? 'Hide older versions' : 'Show older versions'}</button>
        )}
        {older && (
          <div className="mt-3 space-y-4 border-t border-line pt-4">
            {rest.map((r) => (
              <div key={r.version}>
                <div className="text-[13px] font-semibold">v{r.version} · <span className="font-normal text-muted">{r.title}</span></div>
                <ul className="selectable mt-1 list-disc space-y-1 pl-5 text-[13px] text-muted">{r.items.map((t) => <li key={t}>{t}</li>)}</ul>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="flex justify-end border-t border-line bg-soft px-6 py-4">
        <Button variant="primary" size="lg" onClick={onClose}>Got it</Button>
      </div>
    </Modal>
  )
}
