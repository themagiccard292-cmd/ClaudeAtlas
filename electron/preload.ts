import { contextBridge, ipcRenderer, webUtils } from 'electron'

type Unsub = () => void
const on = <T>(channel: string, cb: (payload: T) => void): Unsub => {
  const handler = (_e: unknown, payload: T) => cb(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

contextBridge.exposeInMainWorld('api', {
  platform: process.platform,
  store: process.windowsStore === true,
  backendInfo: () => ipcRenderer.invoke('backend:info'),
  restartBackend: () => ipcRenderer.invoke('backend:restart'),
  onBackendStatus: (cb: (info: unknown) => void) => on('backend:status', cb),
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  openChatSite: (name: 'claude' | 'chatgpt') => ipcRenderer.invoke('chat:site', name),
  setTheme: (theme: 'light' | 'dark' | 'system') => ipcRenderer.invoke('theme:set', theme),
  setRunUi: (o: { active: boolean; hud: boolean; overlay: boolean; minimize: 'auto' | 'always' | 'never'; hudPosition: 'bottom' | 'top'; hudScale: number }) => ipcRenderer.invoke('run:ui', o),
  runAction: () => ipcRenderer.invoke('run:action'),
  setChrome: (bg: string, fg: string) => ipcRenderer.invoke('chrome:set', bg, fg),
  notify: (title: string, body: string, force?: boolean) => ipcRenderer.invoke('notify:show', title, body, force === true),
  setApprovalKeys: (armed: boolean) => ipcRenderer.invoke('approval:armed', armed),
  onApprovalKey: (cb: (approve: boolean) => void) => on('approval:key', cb),
  onUpdateStatus: (cb: (s: unknown) => void) => on('update:status', cb),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  windowState: () => ipcRenderer.invoke('app:windows'),
  getAutoLaunch: () => ipcRenderer.invoke('login:get'),
  setAutoLaunch: (on_: boolean) => ipcRenderer.invoke('login:set', on_),
  appInfo: () => ipcRenderer.invoke('app:info'),
  sendVoiceLevel: (level: number, mode: string) => ipcRenderer.send('voice:level', { level, mode }),
  onVoiceLevel: (cb: (v: { level: number; mode: string }) => void) => on('voice:level', cb),
  vector: (op: string, arg?: unknown) => ipcRenderer.invoke('vector:request', op, arg),
  onVectorChat: (cb: (e: unknown) => void) => on('vector:chat', cb),
  onVectorLocal: (cb: (e: unknown) => void) => on('vector:local', cb),
  filePath: (file: File) => webUtils.getPathForFile(file),
  onPttToggle: (cb: () => void) => on('ptt:toggle', cb),
})
