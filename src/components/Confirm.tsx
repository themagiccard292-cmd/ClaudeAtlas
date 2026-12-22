import { create } from 'zustand'
import { Button, Modal } from './ui'

interface Ask { title: string; text: string; action: string; run: () => void }
const useAsk = create<{ ask: Ask | null }>(() => ({ ask: null }))
export const confirmThen = (ask: Ask) => useAsk.setState({ ask })

/** "Are you sure?" in the app's own look. */
export function ConfirmDialog() {
  const ask = useAsk((s) => s.ask)
  if (!ask) return null
  const close = () => useAsk.setState({ ask: null })
  return (
    <Modal title={ask.title} onClose={close} width="max-w-[440px]">
      <div className="p-5">
        <p className="text-[13.5px] leading-relaxed text-muted">{ask.text}</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={close}>Cancel</Button>
          <Button autoFocus variant="danger" onClick={() => { close(); ask.run() }}>{ask.action}</Button>
        </div>
      </div>
    </Modal>
  )
}
