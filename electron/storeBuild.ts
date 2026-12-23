import * as fs from 'fs'
import * as path from 'path'

/** The Microsoft Store version of the app (an MSIX package). The Store installs and updates it, and Windows gives it a private AppData. */
export const IS_STORE = process.windowsStore === true

const DATA = 'Claude OS Agent'
/** Chats, settings, agents and AI Chat; "Local State" holds the key that opens the saved API keys. Left behind: the account sign-in
 *  (two installs sharing one sign-in would log each other out), and models, screenshots and logs (big; models stay usable where they are). */
const BRING = ['settings.json', 'workflows.json', 'schedules.json', 'computers.json', 'chats', 'agents', 'Local State',
  'vector/workspace.sqlite', 'vector/workspace.sqlite-wal', 'vector/workspace.sqlite-shm']

/** ...\WindowsApps\Name_1.2.3.0_x64__hash\app\X.exe -> Name_hash, the folder name Windows uses under AppData\Local\Packages. */
export function packageFamily(exe: string): string | null {
  const m = /[\\/]WindowsApps[\\/]([^\\/_]+)_[^\\/]*_([a-z0-9]{13})[\\/]/i.exec(exe)
  return m ? `${m[1]}_${m[2]}` : null
}

/** The package's own folder by its real path. Windows would send writes to %APPDATA% here anyway, but then programs outside the package
 *  (Claude Code, Codex) could not find a file we name to them; under the real path everyone sees the same file. */
export function storeDataDir(exe: string, localAppData: string): string | null {
  const family = packageFamily(exe)
  return family && localAppData ? path.join(localAppData, 'Packages', family, 'LocalCache', 'Roaming', DATA) : null
}

/** First start of the Store version: copy what the normal version saved, so nobody starts from zero. The original is never changed. */
export function adoptProfile(from: string, to: string): boolean {
  if (fs.existsSync(to) || !fs.existsSync(path.join(from, 'settings.json'))) return false
  const part = `${to}.unfinished`
  fs.rmSync(part, { recursive: true, force: true })
  fs.mkdirSync(part, { recursive: true })
  for (const item of BRING) {
    const src = path.join(from, item)
    if (fs.existsSync(src)) fs.cpSync(src, path.join(part, item), { recursive: true, preserveTimestamps: true })
  }
  fs.renameSync(part, to)
  return true
}
