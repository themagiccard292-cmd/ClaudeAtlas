import { useStore } from '../store'
import type { BackendEvent } from './backend'
import { agentName } from './providers'
import type { Provider } from '../types'

/** Desktop notifications (main window only). The Electron side shows them only while the app is not focused,
 *  e.g. when it has shrunk into the HUD, so the AI finishing or needing approval never goes unnoticed. */
export function notifyFromEvent(e: BackendEvent): void {
  const api = window.api
  if (!api?.notify) return
  const st = useStore.getState()
  if (!st.settings.notifications) return
  const chatTitle = (id: unknown) => st.chats.find((c) => c.id === id)?.title ?? ''
  const who = (typeof e.model_name === 'string' ? e.model_name : st.runModelName)
    ?? agentName((e.provider ?? st.chats.find((c) => c.id === e.chat_id)?.provider ?? st.runProvider ?? st.settings.provider) as Provider)
  if (e.type === 'run.finished') {
    if (e.status === 'error') void api.notify(`${who} ran into a problem`, chatTitle(e.chat_id) || 'Open the chat to see what happened.')
    else if (e.status !== 'stopped') void api.notify(`${who} finished`, chatTitle(e.chat_id) || 'The task is done.')
  } else if (e.type === 'approval.request') {
    void api.notify(`${who} needs your approval`, String(e.summary ?? ''))
  } else if (e.type === 'notify') {
    void api.notify(String(e.title ?? 'DZA Vector'), String(e.body ?? ''))
  }
}
