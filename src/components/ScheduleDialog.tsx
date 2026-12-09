import { useState } from 'react'
import { client } from '../lib/backend'
import { useStore } from '../store'
import { Button, Modal, Toggle, cx } from './ui'
import { LOGIN_LABEL } from '../lib/platform'

export const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] // index = backend weekday (0 = Monday)

/** "Weekdays 09:00", "Daily 07:30", "Mon, Wed 18:00" */
export function describeSchedule(days: number[], time: string): string {
  const d = [...new Set(days)].sort((a, b) => a - b)
  if (d.length === 7) return `Daily ${time}`
  if (d.join() === '0,1,2,3,4') return `Weekdays ${time}`
  if (d.join() === '5,6') return `Weekends ${time}`
  // collapse runs of 3+ consecutive days: "Mon–Sat", "Mon, Wed–Fri"
  const parts: string[] = []
  for (let i = 0; i < d.length; ) {
    let j = i
    while (j + 1 < d.length && d[j + 1] === d[j] + 1) j++
    if (j - i >= 2) parts.push(`${DAY_NAMES[d[i]]}–${DAY_NAMES[d[j]]}`)
    else for (let k = i; k <= j; k++) parts.push(DAY_NAMES[d[k]])
    i = j + 1
  }
  return `${parts.join(', ')} ${time}`
}

/** "today 09:00" / "yesterday 09:00" / "Mon 09:00" for a missed occurrence ('YYYY-MM-DD HH:MM'). */
export function missedLabel(stamp: string): string {
  const [date, time] = stamp.split(' ')
  const d = new Date(`${date}T00:00:00`)
  const days = Math.round((new Date(new Date().toDateString()).getTime() - d.getTime()) / 86_400_000)
  if (days <= 0) return time // today: the time is enough
  return `${days === 1 ? 'yesterday' : DAY_NAMES[(d.getDay() + 6) % 7]} ${time}`
}

export function ScheduleDialog({ workflowId }: { workflowId: string }) {
  const wf = useStore((s) => s.workflows.find((w) => w.id === workflowId))
  const existing = useStore((s) => s.schedules.find((x) => x.workflow_id === workflowId))
  const setUi = useStore((s) => s.setUi)
  const [time, setTime] = useState(existing?.time ?? '09:00')
  const [days, setDays] = useState<number[]>(existing?.days ?? [0, 1, 2, 3, 4])
  const [enabled, setEnabled] = useState(existing?.enabled ?? true)
  const close = () => setUi({ scheduleFor: null })
  if (!wf) return null
  const valid = /^([01]\d|2[0-3]):[0-5]\d$/.test(time) && days.length > 0
  const toggle = (d: number) => setDays((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort()))
  const save = () => {
    if (!valid) return
    client.send({ type: 'schedules.save', id: existing?.id, workflow_id: workflowId, time, days, enabled })
    close()
  }
  return (
    <Modal title={`Schedule “${wf.name}”`} onClose={close} width="max-w-[480px]">
      <div className="space-y-4 p-5">
        <label className="block text-[13px] font-medium">
          Run at
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Time" className="selectable mt-1 block h-10 w-40 rounded-xl border border-line bg-card px-3 text-[14px] outline-none focus:border-accent" />
        </label>
        <div>
          <div className="mb-1.5 text-[13px] font-medium">On these days</div>
          <div className="flex flex-wrap gap-1.5">
            {DAY_NAMES.map((n, i) => (
              <button key={n} type="button" aria-pressed={days.includes(i)} onClick={() => toggle(i)} className={cx('no-drag h-9 w-12 rounded-xl border text-[13px] transition-colors', days.includes(i) ? 'border-accent bg-accent text-accent-fg' : 'border-line bg-card hover:bg-hover')}>
                {n}
              </button>
            ))}
          </div>
          {days.length === 0 && <div className="mt-1.5 text-[12px] text-danger">Choose at least one day.</div>}
        </div>
        <div className="flex items-center justify-between text-[13px] font-medium">
          Enabled <Toggle label="Schedule enabled" checked={enabled} onChange={setEnabled} />
        </div>
        <p className="rounded-xl bg-soft p-3 text-[12.5px] leading-relaxed text-muted">
          Runs only while DZA OS Agent is open (turn on “{LOGIN_LABEL}” in Settings to keep it running). If the AI is busy or the PC was off at that time, that day’s run is skipped. Approvals and the Privacy Guard still apply — an approval nobody answers within 4 minutes is denied.
        </p>
        <div className="flex items-center justify-between gap-2 pt-1">
          {existing ? <Button variant="danger" onClick={() => { client.send({ type: 'schedules.delete', id: existing.id }); close() }}>Remove schedule</Button> : <span />}
          <div className="flex gap-2">
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" onClick={save} disabled={!valid}>Save schedule</Button>
          </div>
        </div>
      </div>
    </Modal>
  )
}
