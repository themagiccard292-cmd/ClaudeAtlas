import type { BackendInfo, UpdateStatus } from './types'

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
      /** installed from the Microsoft Store: updates and startup belong to Windows */
      store?: boolean
      backendInfo(): Promise<BackendInfo | null>
      restartBackend(): Promise<BackendInfo | null>
      onBackendStatus(cb: (info: BackendInfo) => void): Unsub
      openExternal(url: string): Promise<void>
      openChatSite(name: 'claude' | 'chatgpt'): Promise<void>
      setTheme(theme: 'light' | 'dark' | 'system'): Promise<void>
      setRunUi(o: { active: boolean; hud: boolean; overlay: boolean; minimize: 'auto' | 'always' | 'never'; hudPosition: 'bottom' | 'top'; hudScale: number }): Promise<void>
      runAction?(): Promise<void>
      setChrome?(bg: string, fg: string): Promise<void>
      notify?(title: string, body: string, force?: boolean): Promise<void>
      setApprovalKeys(armed: boolean): Promise<void>
      onApprovalKey(cb: (approve: boolean) => void): Unsub
      onUpdateStatus(cb: (s: UpdateStatus) => void): Unsub
      checkForUpdates(): Promise<void>
      installUpdate(): Promise<void>
      windowState(): Promise<WindowState>
      getAutoLaunch(): Promise<boolean>
      setAutoLaunch(on: boolean): Promise<boolean>
      appInfo(): Promise<{ version: string; dataDir: string; packaged: boolean; backupFailed: boolean }>
      sendVoiceLevel(level: number, mode: string): void
      onVoiceLevel(cb: (v: { level: number; mode: string }) => void): Unsub
      vector(op: string, arg?: unknown): Promise<{ value?: unknown; error?: string }>
      onVectorChat(cb: (e: import('../electron/vector/types').VectorChatEvent) => void): Unsub
      onVectorLocal(cb: (e: import('../electron/vector/types').LocalModelEvent) => void): Unsub
      filePath(file: File): string
      onPttToggle(cb: () => void): Unsub
    }
  }
}
export {}
