import { execFile, spawn } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'

/**
 * Claude and ChatGPT without an API key: their own websites, in a window of the browser the user already uses. The sign-in stays in that
 * browser. They are deliberately not shown inside the app: Anthropic does not allow other apps to offer the claude.ai sign-in or keep its
 * session, and Google blocks its sign-in in embedded pages.
 */
export const CHAT_SITES: Record<string, string> = { claude: 'https://claude.ai/new', chatgpt: 'https://chatgpt.com/' }

/** Browsers that can show a page as a plain window without tabs (Chromium's --app). */
const APP_WINDOW = /^(chrome|msedge|brave|vivaldi)\.exe$/i
const LINUX: [RegExp, string[]][] = [
  [/chrome/i, ['google-chrome-stable', 'google-chrome']], [/chromium/i, ['chromium', 'chromium-browser']],
  [/edge/i, ['microsoft-edge-stable', 'microsoft-edge']], [/brave/i, ['brave-browser', 'brave']], [/vivaldi/i, ['vivaldi-stable', 'vivaldi']],
]

/** "C:\...\chrome.exe" --single-argument %1  ->  the program, if it can show such a window. */
export function exeFromCommand(text: string): string | null {
  const exe = /"([^"]+\.exe)"/i.exec(text)?.[1] ?? /([a-z]:\\[^"%]+?\.exe)/i.exec(text)?.[1]
  return exe && APP_WINDOW.test(path.win32.basename(exe)) ? exe : null
}

export function linuxBrowser(desktopId: string, dirs: string[], exists: (p: string) => boolean = fs.existsSync): string | null {
  const names = LINUX.find(([re]) => re.test(desktopId))?.[1] ?? []
  for (const n of names) for (const d of dirs) if (d && exists(path.join(d, n))) return path.join(d, n)
  return null
}

const ask = (file: string, args: string[]) => new Promise<string>((done) => {
  execFile(file, args, { windowsHide: true, timeout: 4000 }, (e, out) => done(e ? '' : String(out)))
})

/** The user's default browser, because that is where they are signed in; null when it only has tabs (Firefox and others). */
async function defaultBrowser(): Promise<string | null> {
  if (process.platform === 'win32') {
    const choice = await ask('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice', '/v', 'ProgId'])
    const id = /ProgId\s+REG_SZ\s+([\w.-]+)/i.exec(choice)?.[1]
    const exe = id ? exeFromCommand(await ask('reg.exe', ['query', `HKCR\\${id}\\shell\\open\\command`, '/ve'])) : null
    return exe && fs.existsSync(exe) ? exe : null
  }
  if (process.platform === 'linux') return linuxBrowser(await ask('xdg-settings', ['get', 'default-web-browser']), (process.env.PATH ?? '').split(':'))
  return null
}

export async function openChatSite(name: string, openTab: (url: string) => Promise<void>): Promise<void> {
  const url = Object.hasOwn(CHAT_SITES, name) ? CHAT_SITES[name] : undefined
  if (!url) throw new Error('Unknown chat.')
  const exe = await defaultBrowser()
  if (exe) {
    const started = await new Promise<boolean>((done) => {
      const p = spawn(exe, [`--app=${url}`], { detached: true, stdio: 'ignore' })
      p.once('error', () => done(false))
      p.once('spawn', () => { p.unref(); done(true) })
    })
    if (started) return
  }
  await openTab(url)
}
