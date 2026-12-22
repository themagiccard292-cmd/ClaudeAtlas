import { BrowserWindow, dialog, ipcMain, safeStorage, shell, type IpcMainInvokeEvent } from 'electron'
import { VectorError } from './http'
import { PROVIDERS, type VectorChatEvent } from './types'
import type { Vault, VectorWorkspace } from './workspace'

/** Keys are encrypted by the operating system: Credential protection (DPAPI) on Windows, the keyring on Linux. */
export const systemVault: Vault = {
  async problem() {
    if (!await safeStorage.isAsyncEncryptionAvailable().catch(() => false)) return NO_KEYRING
    return process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text' ? NO_KEYRING : undefined
  },
  seal: (text) => safeStorage.encryptStringAsync(text),
  open: async (sealed) => (await safeStorage.decryptStringAsync(sealed)).result,
}
const NO_KEYRING = 'This computer has no password store (keyring) where a key could be kept safely. Install and unlock GNOME Keyring or KWallet, or choose “Until I close the app”.'

/** One channel, open only to the app's own window. Results never contain a provider key. */
export function registerVector(ws: VectorWorkspace, isMain: (e: IpcMainInvokeEvent) => boolean): void {
  const ops: Record<string, (a: never, e: IpcMainInvokeEvent) => unknown> = {
    'providers': () => ({ profiles: ws.profiles(), defaults: ws.defaults(), usage: ws.store.usage(), month: ws.store.usage(new Date().toISOString().slice(0, 7)) }),
    'provider.save': (a: never) => ws.saveProfile(a),
    'provider.delete': (id: string) => ws.deleteProfile(id),
    'provider.keys-page': (kind: string) => { const at = Object.hasOwn(PROVIDERS, kind) ? PROVIDERS[kind as keyof typeof PROVIDERS].keysAt : ''; return at ? shell.openExternal(at) : undefined },
    'key.add': (a: { id: string; label: string; value: string; session?: boolean }) => ws.addKey(a.id, a.label, a.value, a.session),
    'key.select': (a: { id: string; keyId: string }) => ws.selectKey(a.id, a.keyId),
    'key.delete': (a: { id: string; keyId: string }) => ws.deleteKey(a.id, a.keyId),
    'discover': async (id: string) => (await ws.discover(id)).found,
    'model.save': (a: { id: string; model: never }) => ws.saveModel(a.id, a.model),
    'model.delete': (a: { id: string; modelId: string }) => ws.deleteModel(a.id, a.modelId),
    'default.set': (a: { section: never; ref?: never }) => ws.setDefault(a.section, a.ref),

    'chats': (q?: string) => ws.store.chatList(q),
    'chat': (id: string) => ws.store.chat(id),
    'chat.running': () => ws.running(),
    'chat.start': (a: never, e) => ws.start(a, (v: VectorChatEvent) => { if (!e.sender.isDestroyed()) e.sender.send('vector:chat', v) }),
    'chat.stop': (id: string) => ws.stop(id),
    'chat.rename': (a: { id: string; title: string }) => ws.renameChat(a.id, a.title),
    'chat.options': (a: { id: string; options: never }) => ws.saveOptions(a.id, a.options),
    'chat.delete': (id: string) => { ws.stop(id); ws.store.deleteChat(id) },

    'local': () => ws.local.list(),
    'local.hardware': () => ws.local.hardware(),
    'local.search': (q: string) => ws.local.search(q),
    'local.files': (repo: string) => ws.local.files(repo),
    'local.download': (a: { repo: string; name: string }) => ws.local.download(a.repo, a.name),
    'local.pull': (name: string) => ws.local.pull(name),
    'local.cancel': (name: string) => ws.local.cancel(name),
    'local.import': async (a: { path?: string; folder?: boolean } | undefined, e) => {
      if (a?.path) return ws.local.import(String(a.path))
      const owner = BrowserWindow.fromWebContents(e.sender)
      if (!owner) return undefined
      const r = await dialog.showOpenDialog(owner, a?.folder ? { properties: ['openDirectory'], title: 'Choose a model folder' } : { properties: ['openFile'], title: 'Choose a model', filters: [{ name: 'Models', extensions: ['gguf', 'safetensors'] }] })
      return r.canceled ? undefined : ws.local.import(r.filePaths[0])
    },
    'local.configure': (a: never) => ws.local.configure(a),
    'local.remove': (a: { runtime: string; id: string }) => (a.runtime === 'ollama' ? ws.local.ollamaRemove(a.id) : ws.local.remove(a.id)),
    'local.load': (a: { runtime: string; id: string; on: boolean }) => ws.local.load(a.runtime, a.id, a.on),
    'local.benchmark': (a: { runtime: string; id: string }) => ws.local.benchmark(a.runtime, a.id),
    'local.ref': (a: { runtime: string; id: string }) => ws.local.ref(a.runtime, a.id),
    'local.server': (a: { on: boolean; port?: number; newKey?: boolean }) => ws.local.server.set(a.on, a.port, a.newKey),
  }
  ipcMain.handle('vector:request', async (event, op: unknown, arg: unknown) => {
    if (!isMain(event)) return { error: 'Not available here.' }
    if (typeof op !== 'string' || !Object.hasOwn(ops, op)) return { error: 'Not available in this version.' }
    try { return { value: await ops[op](arg as never, event) } }
    catch (error) {
      // the details stay out of the log on purpose: they can contain addresses or message text
      if (!(error instanceof VectorError)) console.error(`vector ${op} failed:`, error instanceof Error ? error.name : 'error')
      return { error: error instanceof VectorError ? error.message : 'Something went wrong. Please try again.' }
    }
  })
}
