import type { BackendInfo, UpdateStatus } from './types'
import type { LocalModelEvent, VectorChatEvent } from '../electron/vectorTypes'

type Unsub = () => void
type Rect = { x: number; y: number; width: number; height: number }
export interface WindowState {
  main: boolean
  mainMinimized?: boolean
  hud: boolean
  overlay: boolean
  hudBounds?: Rect | null
  overlayBounds?: Rect | null
  workArea?: Rect
  display?: Rect
  scale?: number
  notifications?: boolean
}

declare global {
  interface Window {
    api?: {
      platform: string
      backendInfo(): Promise<BackendInfo | null>
      restartBackend(): Promise<BackendInfo | null>
      onBackendStatus(cb: (info: BackendInfo) => void): Unsub
      openExternal(url: string): Promise<void>
      setTheme(theme: 'light' | 'dark' | 'system'): Promise<void>
      setRunUi(o: { active: boolean; hud: boolean; overlay: boolean; minimize: 'auto' | 'always' | 'never'; hudPosition: 'bottom' | 'top' }): Promise<void>
      runAction?(): Promise<void>
      setChrome?(bg: string, fg: string): Promise<void>
      notify?(title: string, body: string, force?: boolean): Promise<void>
      setApprovalKeys(armed: boolean): Promise<void>
      onApprovalKey(cb: (approve: boolean) => void): Unsub
      onUpdateStatus(cb: (s: UpdateStatus) => void): Unsub
      checkForUpdates(): Promise<void>
      downloadUpdate(): Promise<void>
      installUpdate(): Promise<void>
      windowState(): Promise<WindowState>
      getAutoLaunch(): Promise<boolean>
      setAutoLaunch(on: boolean): Promise<boolean>
      appInfo(): Promise<{ version: string; dataDir: string; packaged: boolean; legacyProfile: boolean }>
      vector(operation: string, args?: unknown): Promise<unknown>
      onVectorChat(cb: (event: VectorChatEvent) => void): Unsub
      onVectorLocal(cb: (event: LocalModelEvent) => void): Unsub
      importVectorModel(file: File, runtime: 'ollama' | 'llama'): Promise<unknown>
      sendVoiceLevel(level: number, mode: string): void
      onVoiceLevel(cb: (v: { level: number; mode: string }) => void): Unsub
      onPttToggle(cb: () => void): Unsub
    }
  }
}
export {}
