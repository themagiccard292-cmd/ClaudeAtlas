import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, screen, session, shell } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { autoUpdater } from 'electron-updater'
import { AgentBrowsers } from './agentBrowser'
import { BackendManager } from './backend'
import { openChatSite } from './chatSites'
import { registerVector, systemVault } from './vector/ipc'
import { VectorWorkspace } from './vector/workspace'
import { backupProfile } from './profileBackup'
import { adoptProfile, IS_STORE, storeDataDir } from './storeBuild'

// The Windows taskbar groups and icons windows by this id; it must equal the installer's shortcut id (electron-builder uses appId).
// Set it before anything else so the very first window already belongs to the right taskbar button.
const APP_ID = 'com.claudeosagent.app'
if (!IS_STORE) app.setAppUserModelId(APP_ID) // a Store package gets its id from Windows and may not choose another

/** Linux AppImage: Chromium's sandbox needs either the setuid helper (only the .deb installs it) or unprivileged user namespaces.
 *  Some distributions (e.g. Ubuntu 24.04+) switch the latter off, and Electron then refuses to start at all. Only in that case
 *  (never otherwise) fall back to running without the OS-level sandbox rather than not starting. */
function linuxNeedsNoSandbox(): boolean {
  if (process.platform !== 'linux' || !process.env.APPIMAGE) return false
  const read = (f: string) => { try { return fs.readFileSync(f, 'utf8').trim() } catch { return '' } }
  return read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns') === '1' || read('/proc/sys/kernel/unprivileged_userns_clone') === '0' || read('/proc/sys/user/max_user_namespaces') === '0'
}
if (linuxNeedsNoSandbox()) app.commandLine.appendSwitch('no-sandbox')

// Keep the data folder of the pre-2.0 versions ("Claude OS Agent"): chats, settings and sign-in state stay exactly where they were.
// Must run before anything reads app.getPath('userData').
const usualData = path.join(app.getPath('appData'), 'Claude OS Agent')
const storeData = IS_STORE ? storeDataDir(process.execPath, process.env.LOCALAPPDATA ?? '') : null
if (storeData) {
  try { adoptProfile(usualData, storeData) } catch (e) { console.warn('[store] the data of the normal version could not be copied:', e) }
}
app.setPath('userData', storeData ?? usualData)

const DEV_URL = !app.isPackaged && process.env.ELECTRON_DEV === '1' ? 'http://localhost:5173' : null
/** The app icon for windows. build/ is NOT inside app.asar, so a packaged build reads the copy shipped as resources/icon.ico
 *  (package.json -> build.extraResources); development reads build/ directly. */
function appIcon(): Electron.NativeImage | undefined {
  const name = process.platform === 'win32' ? 'icon.ico' : 'icon.png' // Windows uses the multi-size .ico; other platforms the PNG
  const file = app.isPackaged ? path.join(process.resourcesPath, name) : path.join(__dirname, '..', 'build', name)
  const img = nativeImage.createFromPath(file)
  return img.isEmpty() ? undefined : img
}

/** Linux "start at login": an XDG autostart entry (Electron's setLoginItemSettings does nothing on Linux). */
function autostartFile(): string {
  return path.join(process.env.XDG_CONFIG_HOME || path.join(app.getPath('home'), '.config'), 'autostart', 'dza-os-agent.desktop')
}
function setLinuxAutostart(on: boolean): void {
  const file = autostartFile()
  try {
    if (!on) { fs.rmSync(file, { force: true }); return }
    if (!app.isPackaged) return
    const exec = (process.env.APPIMAGE || process.execPath).replace(/(["\\`$])/g, '\\$1')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=DZA Vector\nExec="${exec}"\nX-GNOME-Autostart-enabled=true\nTerminal=false\n`)
  } catch { /* read-only home etc.: the toggle simply stays off */ }
}

/** Taskbar pins made by an older version point at an exe that no longer exists (the app was renamed), which Windows shows as a
 *  generic icon. Re-point only OUR OWN dangling pins (same AppUserModelID, missing target) at this exe. */
function repairPinnedShortcuts(): void {
  if (process.platform !== 'win32' || !app.isPackaged || IS_STORE || process.env.PORTABLE_EXECUTABLE_DIR) return
  const base = path.join(app.getPath('appData'), 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned')
  for (const dir of [path.join(base, 'TaskBar'), path.join(base, 'StartMenu')]) {
    let names: string[] = []
    try { names = fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.lnk')) } catch { continue }
    for (const n of names) {
      const lnk = path.join(dir, n)
      try {
        const cur = shell.readShortcutLink(lnk)
        if (cur.appUserModelId !== APP_ID || (cur.target && fs.existsSync(cur.target))) continue
        shell.writeShortcutLink(lnk, 'update', { target: process.execPath, cwd: path.dirname(process.execPath), icon: process.execPath, iconIndex: 0, appUserModelId: APP_ID, description: 'DZA Vector' })
      } catch { /* not ours / locked: leave it alone */ }
    }
  }
}

const HUD_TITLE = 'DZA Vector HUD' // the Python side finds these by exact title (click-through shield)

let mainWin: BrowserWindow | null = null
let hudWin: BrowserWindow | null = null
let overlayWin: BrowserWindow | null = null
let minimizedByUs = false
let autoMinimizeArmed = false // 'auto' mode: armed for the current run, fires once if the window turns out to be in the way
let backend: BackendManager | null = null
const agentBrowsers = new AgentBrowsers()
let vector: VectorWorkspace | null = null // API providers, AI Chat and local models
let quitting = false
let backupFailed = false

const palette = {
  light: { bg: '#F5F5F4', fg: '#191A1B' },
  dark: { bg: '#1D1E20', fg: '#F1F2F3' },
}
// Title-bar colours chosen by the renderer to match the surface style (null = built-in palette)
let chrome: { bg: string; fg: string } | null = null
const effective = () => chrome ?? (nativeTheme.shouldUseDarkColors ? palette.dark : palette.light)

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWin) {
      if (mainWin.isMinimized()) mainWin.restore()
      mainWin.show()
      mainWin.focus()
    }
  })
}

function loadRenderer(win: BrowserWindow, hash = ''): void {
  if (DEV_URL) void win.loadURL(DEV_URL + (hash ? `#${hash}` : ''))
  else void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), hash ? { hash } : undefined)
}

function hardenWebContents(win: BrowserWindow): void {
  // Never navigate away from the app, never open new app windows; external links go to the system browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    const allowed = DEV_URL ? url.startsWith(DEV_URL) : url.startsWith('file://')
    if (!allowed) e.preventDefault()
  })
}

function createMainWindow(): void {
  const c = effective()
  mainWin = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 760,
    minHeight: 520,
    show: false,
    backgroundColor: c.bg,
    title: 'DZA Vector',
    icon: appIcon(),
    // Claude-style on Windows: content runs to the top, native caption buttons stay. Linux window managers differ too much: native frame.
    ...(process.platform === 'win32' ? { titleBarStyle: 'hidden' as const, titleBarOverlay: { color: c.bg, symbolColor: c.fg, height: 40 } } : { autoHideMenuBar: true }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // keep voice + WebSocket alive while minimised into the HUD
    },
  })
  hardenWebContents(mainWin)
  mainWin.once('ready-to-show', () => mainWin?.show())
  mainWin.on('closed', () => {
    mainWin = null
    if (!quitting) app.quit()
  })
  loadRenderer(mainWin)
}

function createHud(): BrowserWindow {
  const wa = screen.getPrimaryDisplay().workArea
  const w = 640
  const h = 84
  const win = new BrowserWindow({
    width: w,
    height: h,
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: wa.y + wa.height - h - 24,
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true, // must be truly clickable on Windows (a non-focusable window got NO mouse input); showInactive() still avoids stealing focus on show, and the backend restores focus after an approval
    hasShadow: false,
    show: false,
    title: HUD_TITLE,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  })
  win.setAlwaysOnTop(true, 'screen-saver', 2) // above the live window and the overlay
  win.setContentProtection(true) // keep the HUD out of the screenshots Claude takes
  win.on('page-title-updated', (e) => e.preventDefault()) // title must stay exactly HUD_TITLE
  hardenWebContents(win)
  loadRenderer(win, '/hud')
  win.on('closed', () => {
    hudWin = null
  })
  return win
}

function auxWebPrefs() {
  return {
    preload: path.join(__dirname, 'preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    backgroundThrottling: false,
  }
}

/** Full-screen, click-through overlay on the primary display that draws Claude's cursor + click ripples. */
function createOverlay(): BrowserWindow {
  const b = screen.getPrimaryDisplay().bounds
  const win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height, frame: false, transparent: true, resizable: false, movable: false,
    skipTaskbar: true, alwaysOnTop: true, focusable: false, hasShadow: false, show: false, title: 'DZA Vector Overlay', webPreferences: auxWebPrefs(),
  })
  win.setAlwaysOnTop(true, 'screen-saver', 0) // lowest of ours: must never sit above the HUD buttons
  win.setIgnoreMouseEvents(true, { forward: true }) // never intercepts a click
  win.setContentProtection(true)
  win.on('page-title-updated', (e) => e.preventDefault())
  hardenWebContents(win)
  loadRenderer(win, '/overlay')
  win.on('closed', () => { overlayWin = null })
  return win
}

const wanted = new WeakMap<BrowserWindow, boolean>()
let hudAtTop = false
let hudScale = 1

/** Place the HUD (bottom centre) / overlay (whole display) from the CURRENT primary display (resolution, DPI, docking can change). */
function place(win: BrowserWindow, kind: 'hud' | 'overlay'): void {
  const d = screen.getPrimaryDisplay()
  if (kind === 'overlay') win.setBounds(d.bounds)
  else {
    const wa = d.workArea
    const w = Math.round(640 * hudScale)
    const h = Math.round(84 * hudScale)
    const y = hudAtTop ? wa.y + 24 : wa.y + wa.height - h - 24
    win.setBounds({ x: Math.round(wa.x + (wa.width - w) / 2), y, width: w, height: h })
  }
}

interface RunUi { active: boolean; hud: boolean; overlay: boolean; minimize: 'auto' | 'always' | 'never'; hudPosition?: 'bottom' | 'top'; hudScale?: number }

/** One call from the renderer whenever the agent starts/stops or the related settings change. */
function setRunUi(o: RunUi): void {
  hudAtTop = o.hudPosition === 'top'
  hudScale = Math.min(1.5, Math.max(0.8, Number(o.hudScale) || 1))
  if (hudWin && hudWin.isVisible()) place(hudWin, 'hud') // moved in Settings while Claude is working
  const want = (on: boolean, kind: 'hud' | 'overlay') => {
    const win = kind === 'hud' ? hudWin : overlayWin
    const show = on && o.active
    if (show && !win) {
      const w = kind === 'hud' ? createHud() : createOverlay()
      if (kind === 'hud') hudWin = w
      else overlayWin = w
    }
    const target = kind === 'hud' ? hudWin : overlayWin
    if (!target) return
    wanted.set(target, show)
    if (!show) {
      target.hide()
      return
    }
    const reveal = () => {
      if (wanted.get(target) && !target.isDestroyed()) { // re-check: the run may have ended while the page was loading
        place(target, kind)
        target.showInactive()
        if (kind === 'overlay') hudWin?.moveTop()
      }
    }
    if (target.webContents.isLoading()) {
      target.webContents.removeAllListeners('did-finish-load') // never stack listeners across repeated calls
      target.webContents.once('did-finish-load', reveal)
    } else reveal()
  }
  want(o.hud, 'hud')
  want(o.overlay, 'overlay')
  if (o.active) setTimeout(() => { if (wanted.get(hudWin as BrowserWindow)) hudWin?.moveTop() }, 400)
  autoMinimizeArmed = o.active && o.minimize === 'auto'
  if (o.active && o.minimize === 'always') {
    if (mainWin && !mainWin.isMinimized()) { mainWin.minimize(); minimizedByUs = true }
  } else if (!o.active && minimizedByUs) {
    minimizedByUs = false
    if (mainWin) {
      if (mainWin.isMinimized()) mainWin.restore()
      mainWin.show()
      mainWin.focus()
    }
  }
}

/** True when the app window hides so much of the primary screen that Claude could not see or reach what it works on. */
function windowInTheWay(): boolean {
  if (!mainWin || mainWin.isDestroyed() || !mainWin.isVisible() || mainWin.isMinimized()) return false
  const wa = screen.getPrimaryDisplay().workArea
  if (mainWin.isFullScreen() || mainWin.isMaximized()) return true
  const b = mainWin.getBounds()
  const w = Math.max(0, Math.min(b.x + b.width, wa.x + wa.width) - Math.max(b.x, wa.x))
  const h = Math.max(0, Math.min(b.y + b.height, wa.y + wa.height) - Math.max(b.y, wa.y))
  return (w * h) / (wa.width * wa.height) >= 0.55
}

function applyTitleBarTheme(): void {
  const c = effective()
  if (mainWin && process.platform === 'win32') {
    try {
      mainWin.setTitleBarOverlay({ color: c.bg, symbolColor: c.fg, height: 40 })
      mainWin.setBackgroundColor(c.bg)
    } catch {
      /* not supported on this Windows build */
    }
  }
}

const DIRECT_FEED = 'https://github.com/themagiccard292-cmd/DZA-Vector/releases/latest/download'

/** Auto-update from GitHub Releases (installed build only; the portable exe cannot self-update). */
function setupUpdater(): void {
  const send = (st: Record<string, unknown>) => mainWin?.webContents.send('update:status', st)
  // Windows: the installed (NSIS) build. Linux: only the AppImage can replace itself; a .deb is updated by installing the new .deb.
  const supported = app.isPackaged && !IS_STORE && (process.platform === 'linux' ? !!process.env.APPIMAGE : !process.env.PORTABLE_EXECUTABLE_DIR)
  const reason = !app.isPackaged
    ? 'Updates only work in the installed app, not in development.'
    : process.platform === 'linux'
      ? 'This Linux install cannot update itself. Use the AppImage for automatic updates, or download the newest .deb from the Releases page.'
      : 'The portable version cannot update itself. Install the Setup version to get automatic updates.'

  // The normal way asks GitHub's release feed, which sometimes comes back empty or blocked ("No published versions on GitHub") although
  // the release is there. Then read the newest release's update file directly; the download is still checked against its SHA-512.
  let direct = false
  let checking = false
  const ask = async () => {
    let timer: NodeJS.Timeout | undefined
    try {
      const timeout = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('The update server did not answer in time.')), 30_000) })
      await Promise.race([autoUpdater.checkForUpdates(), timeout])
    } finally { clearTimeout(timer) }
  }
  const check = async () => {
    if (checking) return
    checking = true
    send({ state: 'checking' })
    try {
      try { await ask() } catch (e) {
        if (direct) throw e
        console.warn('[update] release feed failed, asking the newest release directly:', e instanceof Error ? e.message.split('\n')[0] : e)
        direct = true
        autoUpdater.disableDifferentialDownload = true // file names carry no version, so there is no old block map to compare with here
        autoUpdater.setFeedURL({ provider: 'generic', url: DIRECT_FEED, channel: 'latest', useMultipleRangeRequest: false })
        await ask()
      }
    } catch (e) {
      const text = e instanceof Error ? e.message.split('\n')[0] : String(e)
      send({ state: 'error', message: /ERR_(INTERNET|NAME|CONNECTION|NETWORK|ADDRESS|PROXY)|ENOTFOUND|ECONN/.test(text) ? 'GitHub can’t be reached. Check your internet connection.' : text })
    } finally { checking = false }
  }

  // Handlers are ALWAYS registered so the button never throws; unsupported builds say why.
  ipcMain.handle('update:check', () => {
    if (IS_STORE) return shell.openExternal('ms-windows-store://downloadsandupdates').then(() => send({ state: 'idle' }))
    return supported ? check() : send({ state: 'unsupported', message: reason })
  })
  ipcMain.handle('update:install', () => {
    if (!supported) return
    backend?.stop() // free backend.exe so the installer can replace it
    autoUpdater.quitAndInstall(true, true)
    setTimeout(() => void backend?.start(), 20_000) // never reached if the app really quits; revives the engine if the install didn't start
  })
  if (!supported) return

  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true // also installs silently the next time the app is closed
  let version = ''
  let downloaded = false
  autoUpdater.on('checking-for-update', () => send({ state: 'checking' }))
  autoUpdater.on('update-available', (i) => { version = i.version; send({ state: 'downloading', version, percent: 0 }) })
  autoUpdater.on('update-not-available', () => send({ state: 'none', version: app.getVersion() }))
  autoUpdater.on('download-progress', (p) => send({ state: 'downloading', version, percent: Math.round(p.percent) }))
  autoUpdater.on('update-downloaded', (i) => { downloaded = true; send({ state: 'ready', version: i.version }) })
  autoUpdater.on('error', (e) => !checking && send({ state: 'error', message: String(e.message).split('\n')[0] }))
  setTimeout(() => void check(), 8000)
  setInterval(() => { if (!downloaded) void check() }, 30 * 60_000) // every 30 min
}

/** Click-free approvals: Ctrl+Alt+Y / N are registered ONLY while an approval waits (AltGr layouts type characters with Ctrl+Alt). */
function setApprovalKeys(armed: boolean): void {
  globalShortcut.unregister('Control+Alt+Y')
  globalShortcut.unregister('Control+Alt+N')
  if (!armed) return
  globalShortcut.register('Control+Alt+Y', () => mainWin?.webContents.send('approval:key', true))
  globalShortcut.register('Control+Alt+N', () => mainWin?.webContents.send('approval:key', false))
}

function registerIpc(): void {
  ipcMain.handle('backend:info', () => backend?.info ?? null)
  ipcMain.handle('backend:restart', async () => {
    await backend?.restart()
    return backend?.info ?? null
  })
  ipcMain.handle('shell:openExternal', (_e, url: string) => {
    if (typeof url === 'string' && (/^https:\/\//i.test(url) || url === 'ms-settings:privacy-microphone')) return shell.openExternal(url)
    return undefined
  })
  ipcMain.handle('chat:site', (_e, name: string) => openChatSite(String(name), (url) => shell.openExternal(url)))
  ipcMain.handle('theme:set', (_e, theme: 'light' | 'dark' | 'system') => {
    if (theme !== 'light' && theme !== 'dark' && theme !== 'system') return
    nativeTheme.themeSource = theme
    applyTitleBarTheme()
  })
  ipcMain.handle('run:ui', (_e, o: RunUi) => setRunUi(o))
  ipcMain.handle('chrome:set', (e, bg: unknown, fg: unknown) => {
    // only the main window may restyle itself, and only with plain #RRGGBB colours
    if (e.sender !== mainWin?.webContents) return
    const hex = /^#[0-9a-f]{6}$/i
    if (typeof bg !== 'string' || typeof fg !== 'string' || !hex.test(bg) || !hex.test(fg)) return
    chrome = { bg, fg }
    applyTitleBarTheme()
  })
  ipcMain.handle('notify:show', (e, title: unknown, body: unknown, force: unknown) => {
    if (e.sender !== mainWin?.webContents || !Notification.isSupported()) return
    if (force !== true && mainWin && mainWin.isFocused() && mainWin.isVisible() && !mainWin.isMinimized()) return // you are looking at it already
    const n = new Notification({ title: String(title ?? '').slice(0, 80) || 'DZA Vector', body: String(body ?? '').slice(0, 200), silent: false })
    n.on('click', () => {
      if (!mainWin) return
      if (mainWin.isMinimized()) mainWin.restore()
      mainWin.show()
      mainWin.focus()
    })
    n.show()
  })
  ipcMain.handle('run:action', (e) => {
    // Claude just acted on the screen: in 'auto' mode step the window aside, but only if it is really covering the desktop
    if (e.sender !== mainWin?.webContents || !autoMinimizeArmed) return
    if (windowInTheWay()) {
      autoMinimizeArmed = false
      mainWin?.minimize()
      minimizedByUs = true
    }
  })
  ipcMain.handle('approval:armed', (_e, armed: boolean) => setApprovalKeys(!!armed))
  ipcMain.handle('app:windows', () => ({
    main: !!mainWin && mainWin.isVisible(), mainMinimized: !!mainWin && mainWin.isMinimized(), hud: !!hudWin && hudWin.isVisible(), overlay: !!overlayWin && overlayWin.isVisible(),
    hudBounds: hudWin && hudWin.isVisible() ? hudWin.getBounds() : null, overlayBounds: overlayWin && overlayWin.isVisible() ? overlayWin.getBounds() : null,
    workArea: screen.getPrimaryDisplay().workArea, display: screen.getPrimaryDisplay().bounds, scale: screen.getPrimaryDisplay().scaleFactor,
    notifications: Notification.isSupported(),
  })) // diagnostics + the in-app self-test
  ipcMain.handle('login:get', () => (IS_STORE ? false : process.platform === 'linux' ? fs.existsSync(autostartFile()) : app.getLoginItemSettings().openAtLogin))
  ipcMain.handle('login:set', async (_e, on: boolean) => {
    if (IS_STORE) { await shell.openExternal('ms-settings:startupapps'); return false } // only Windows may switch a Store app's startup
    if (process.platform === 'linux') { setLinuxAutostart(!!on); return fs.existsSync(autostartFile()) }
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!on })
    return app.getLoginItemSettings().openAtLogin
  })
  ipcMain.handle('app:info', () => ({ version: app.getVersion(), dataDir: app.getPath('userData'), packaged: app.isPackaged, backupFailed }))
  ipcMain.on('voice:level', (_e, payload) => hudWin?.webContents.send('voice:level', payload))
}

// Voice: hotkey-started capture/TTS has no user gesture; without this Chromium keeps AudioContexts suspended (no audio).
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

app.whenReady().then(async () => {
  if (!app.hasSingleInstanceLock()) return
  if (app.isPackaged) Menu.setApplicationMenu(null)
  repairPinnedShortcuts()
  registerIpc()
  setupUpdater()

  // Microphone for voice control - only for our own pages; nothing else is ever granted.
  const ours = (url: string) => url.startsWith('file://') || (DEV_URL !== null && url.startsWith(DEV_URL))
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'media' && ours(wc.getURL())))
  session.defaultSession.setPermissionCheckHandler((wc, permission) => permission === 'media' && !!wc && ours(wc.getURL()))

  try {
    const copy = await backupProfile(app.getPath('userData'), app.getVersion()) // before this version writes anything
    if (copy) console.log(`[backup] ${copy}`)
  } catch (e) { // e.g. a full disk. Nothing this version changes is destructive, so it still starts, but the person is told.
    backupFailed = true
    console.error('[backup] failed', e)
  }
  backend = new BackendManager(app.getPath('userData'))
  backend.on('status', (info) => {
    for (const w of [mainWin, hudWin, overlayWin]) w?.webContents.send('backend:status', info)
    agentBrowsers.connect(info) // the always-on agents' browsers live in this process
  })
  const workspace = vector = new VectorWorkspace(path.join(app.getPath('userData'), 'vector'), systemVault, (e) => mainWin?.webContents.send('vector:local', e))
  registerVector(workspace, (e) => !!mainWin && e.sender === mainWin.webContents && e.senderFrame === mainWin.webContents.mainFrame)
  agentBrowsers.models = workspace // agents and the OS Agent can think with any of these models too
  setTimeout(() => void workspace.local.server.resume().catch(() => undefined), 3000)
  void backend.start() // renderer shows "starting engine…" until the sidecar reports ready

  createMainWindow()
  nativeTheme.on('updated', applyTitleBarTheme)
  const replace = () => {
    if (hudWin && hudWin.isVisible()) place(hudWin, 'hud')
    if (overlayWin && overlayWin.isVisible()) place(overlayWin, 'overlay')
  }
  screen.on('display-metrics-changed', replace)
  screen.on('display-added', replace)
  screen.on('display-removed', replace)

  // Alt+Space would open the window system menu; swallow it. Press/release detection lives in the
  // backend's low-level hook; this handler is only the fallback when that hook is unavailable.
  globalShortcut.register('Alt+Space', () => mainWin?.webContents.send('ptt:toggle'))

})

app.on('before-quit', () => {
  quitting = true
  agentBrowsers.shutdown()
  vector?.close() // stops the local engine and marks unfinished answers
  globalShortcut.unregisterAll()
  backend?.stop() // kills backend.exe and its whole process tree (PowerShell, claude CLI)
})
app.on('window-all-closed', () => app.quit())
process.on('exit', () => backend?.stop())
