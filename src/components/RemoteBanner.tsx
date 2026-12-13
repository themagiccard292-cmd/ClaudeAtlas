import { ShieldAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { client } from '../lib/backend'
import { useStore } from '../store'
import { Button } from './ui'

/** Shown on the computer being controlled while another computer's agent is using it (and for a few seconds after). */
export function RemoteBanner() {
  const active = useStore((s) => s.remoteActive)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [active])
  if (!active || Date.now() - active.ts > 12000) return null
  return (
    <div role="alert" className="fixed left-1/2 top-3 z-[60] flex max-w-[92vw] -translate-x-1/2 items-center gap-3 rounded-2xl border border-warn bg-card px-4 py-2.5 text-[13px] shadow-lg" data-testid="remote-banner">
      <ShieldAlert size={18} className="shrink-0 text-warn" />
      <span><b>{active.device || 'Another computer'}</b> is using this computer — {active.what || 'working'}</span>
      <Button size="sm" variant="danger" onClick={() => client.send({ type: 'account.set', allow_screen: false, allow_commands: false })}>Stop & switch off</Button>
    </div>
  )
}
