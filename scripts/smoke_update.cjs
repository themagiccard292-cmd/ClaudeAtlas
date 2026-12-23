// CI only: installs the published v4.0.0 on a throw-away machine and lets ITS updater fetch the build in release/ from a local feed.
// Then it checks that the new version starts on the old data, made its safety copy, and that v4.0.0 can be put back.
const assert = require('node:assert/strict')
const { spawn, execFile } = require('node:child_process')
const { createHash } = require('node:crypto')
const { createServer } = require('node:http')
const { createReadStream, createWriteStream } = require('node:fs')
const { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rename, stat, writeFile } = require('node:fs/promises')
const { dirname, join, resolve } = require('node:path')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { promisify } = require('node:util')
const { extractFile, uncache } = require('@electron/asar')

const win = process.platform === 'win32'
const args = process.argv.slice(2)
const exec = promisify(execFile)
const previousVersion = '4.0.0'
const releaseRoot = 'https://github.com/themagiccard292-cmd/ClaudeAtlas/releases/download/v4.0.0/'
const asset = win ? 'DZA-OS-Agent-Setup.exe' : 'DZA-OS-Agent-Linux.AppImage'
const manifest = win ? 'latest.yml' : 'latest-linux.yml'
const candidate = resolve('release', asset)
const executables = win ? 'DZA OS Agent.exe' : 'dza-os-agent'
const prefix = win ? 'DZA OS Agent' : 'dza-os-agent'
const settings = '{"theme":"dark","accent":"#2873A4","approval_mode":"all"}'
const legacyChat = JSON.stringify({ id: 'upgradefixture', title: 'Upgrade fixture', provider: 'claude',
  created: 1, updated: 1, session_id: null, items: [{ id: 'oldmessage', role: 'user', text: 'Keep this conversation', ts: 1 }] })
const delay = (ms) => new Promise((done) => setTimeout(done, ms))

async function until(label, check, timeout = 120_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const result = await check().catch(() => false)
    if (result) return result
    await delay(500)
  }
  throw new Error(`Timed out waiting for ${label}.`)
}

async function hash(path) {
  const digest = createHash('sha512')
  for await (const chunk of createReadStream(path)) digest.update(chunk)
  return digest.digest('base64')
}

async function fetchPrevious(output) {
  const info = await (await fetch(releaseRoot + manifest)).text()
  const digest = /^sha512:\s+(\S+)/m.exec(info)?.[1]
  assert.ok(digest)
  const response = await fetch(releaseRoot + asset)
  assert.ok(response.ok && response.body)
  await pipeline(Readable.fromWeb(response.body), createWriteStream(output))
  assert.equal(await hash(output), digest)
}

async function listen(server) {
  await new Promise((done, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', done)
  })
  return server.address().port
}

async function feed() {
  const served = new Set([manifest, asset, `${asset}.blockmap`])
  const server = createServer(async (request, response) => {
    const requested = new URL(request.url, 'http://127.0.0.1').pathname.slice(1)
    if (!served.has(requested)) { response.writeHead(404).end(); return }
    const file = resolve('release', requested)
    try {
      const size = (await stat(file)).size
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '')
      const start = range ? Number(range[1]) : 0
      const end = range && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
      if (start >= size || end < start) { response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end(); return }
      response.writeHead(range ? 206 : 200, {
        'content-length': end - start + 1, 'accept-ranges': 'bytes',
        ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
      })
      if (request.method === 'HEAD') response.end()
      else await pipeline(createReadStream(file, { start, end }), response)
    } catch { if (!response.headersSent) response.writeHead(404).end() }
  })
  return { server, port: await listen(server) }
}

async function debug(exe, env) {
  const reserve = createServer()
  const port = await listen(reserve)
  await new Promise((done) => reserve.close(done))
  const app = spawn(exe, [`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1'],
    { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  const record = (chunk) => { output = (output + String(chunk)).slice(-14000) }
  app.stdout.on('data', record)
  app.stderr.on('data', record)
  app.on('error', record)
  const target = await until('the app renderer', async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) })
    return (await response.json()).find((item) => item.type === 'page' && item.url.includes('index.html') && !item.url.includes('#/'))
  }).catch((error) => {
    console.error(output)
    app.kill()
    throw error
  })
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((done, reject) => {
    socket.addEventListener('open', done, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  let seq = 0
  function evaluate(expression, timeout = 150_000) {
    const id = ++seq
    return new Promise((done, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error('Renderer command timed out.')) }, timeout)
      const cleanup = () => { clearTimeout(timer); socket.removeEventListener('message', receive) }
      function receive(event) {
        const value = JSON.parse(event.data)
        if (value.id !== id) return
        cleanup()
        if (value.error || value.result.exceptionDetails) reject(new Error(value.error?.message ?? value.result.exceptionDetails.text))
        else done(value.result.result.value)
      }
      socket.addEventListener('message', receive)
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
    })
  }
  return { app, socket, evaluate, output: () => output }
}

async function stopWindows(exe) {
  const script = String.raw`
    $root = [IO.Path]::GetDirectoryName($env:VECTOR_UPGRADE_EXE) + [IO.Path]::DirectorySeparatorChar
    function InstalledProcesses {
      Get-CimInstance Win32_Process | Where-Object {
        $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)
      }
    }
    foreach ($entry in @(InstalledProcesses | Where-Object { $_.ExecutablePath -eq $env:VECTOR_UPGRADE_EXE })) {
      $app = Get-Process -Id $entry.ProcessId -ErrorAction SilentlyContinue
      if ($app -and $app.MainWindowHandle -ne 0) { $null = $app.CloseMainWindow() }
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(6)
    do {
      $remaining = @(InstalledProcesses)
      if ($remaining.Count -eq 0) { exit 0 }
      Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)

    # A backend can outlive Electron briefly. Release its installed files before rollback.
    foreach ($entry in $remaining) {
      $app = Get-Process -Id $entry.ProcessId -ErrorAction SilentlyContinue
      if ($app -and $app.Path -eq $entry.ExecutablePath) {
        Stop-Process -InputObject $app -Force -ErrorAction SilentlyContinue
        $null = $app.WaitForExit(3000)
      }
    }
    if (@(InstalledProcesses).Count) { throw 'The test installation still has running processes.' }
  `
  await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, env: { ...process.env, VECTOR_UPGRADE_EXE: exe }, timeout: 30_000 })
}

async function install(file, dir) {
  await exec(file, ['/S', `/D=${dir}`], { windowsHide: true, windowsVerbatimArguments: true, timeout: 120_000 })
}

function installedVersion(dir) {
  const archive = join(dir, 'resources', 'app.asar')
  uncache(archive) // The installer replaces the archive at the same path.
  return JSON.parse(extractFile(archive, 'package.json')).version
}

async function windowsState(installRoot) {
  const script = String.raw`
    $location = $env:VECTOR_INSTALL_ROOT
    $apps = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
      'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
      Where-Object { $_.DisplayName -like 'DZA*' } |
      Select-Object DisplayName, DisplayVersion, UninstallString
    $processes = Get-CimInstance Win32_Process |
      Where-Object { $_.Name -like '*DZA*' -or $_.Name -eq 'old-uninstaller.exe' -or ($_.ExecutablePath -and
        $_.ExecutablePath.StartsWith($location, [StringComparison]::OrdinalIgnoreCase)) } |
      Select-Object Name, ProcessId, ParentProcessId, ExecutablePath
    [pscustomobject]@{ apps = @($apps); processes = @($processes) } | ConvertTo-Json -Depth 4 -Compress
  `
  const result = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, env: { ...process.env, VECTOR_INSTALL_ROOT: installRoot }, timeout: 15_000 })
  return result.stdout.trim()
}

async function imageExtract(file, dir) {
  await mkdir(dir, { recursive: true })
  await chmod(file, 0o755)
  await exec(file, ['--appimage-extract'], { cwd: dir, timeout: 120_000, maxBuffer: 8_000_000 })
  return join(dir, 'squashfs-root', executables)
}

async function assertLegacy(root) {
  const now = JSON.parse(await readFile(join(root, 'settings.json'), 'utf8'))
  for (const [k, v] of Object.entries(JSON.parse(settings))) assert.equal(now[k], v, k)
  assert.equal(await readFile(join(root, 'chats', 'upgradefixture.json'), 'utf8'), legacyChat)
}

async function safetyCopy(dataRoot, version) {
  const dir = join(dataRoot, 'backups')
  const name = (await readdir(dir)).find((n) => n.endsWith(` before ${version}`))
  return name && join(dir, name)
}

/** The app the updater started again is not ours to talk to; close it so that this test can start its own copy. */
async function stopRelaunched(exe) {
  if (win) return stopWindows(exe)
  await exec('pkill', ['-x', executables]).catch(() => undefined)
  // Both copies unpack to the same temporary folder, and the closing one deletes it at the very end: wait until it is really gone.
  await until('the relaunched app to close', () => exec('pgrep', ['-x', `${executables}|${asset.slice(0, 15)}`]).then(() => false, (e) => e.code === 1), 60_000)
}

async function main() {
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Run installer smoke tests only on a disposable GitHub Actions runner.')
  assert.ok(process.env.RUNNER_TEMP)
  const work = await mkdtemp(join(process.env.RUNNER_TEMP, 'vector-upgrade-'))
  const previous = join(work, `original-${asset}`)
  await fetchPrevious(previous)
  const installRoot = join(work, prefix)
  const stage = join(work, 'old-image', asset)
  const env = { ...process.env }
  let xvfb
  let running
  const { server, port } = await feed()
  try {
    let oldExe
    if (win) {
      assert.ok(env.APPDATA)
      await install(previous, installRoot)
      oldExe = join(installRoot, executables)
      await stopWindows(oldExe)
      console.log(`Previous Windows installation: ${await windowsState(installRoot)}`)
    } else {
      env.XDG_CONFIG_HOME = join(work, 'config')
      env.APPIMAGE = stage
      env.APPIMAGE_EXTRACT_AND_RUN = '1'
      env.DISPLAY = ':91'
      xvfb = spawn('Xvfb', [env.DISPLAY, '-screen', '0', '1280x800x24'], { stdio: 'ignore' })
      xvfb.on('error', () => undefined)
      await until('Xvfb', async () => stat('/tmp/.X11-unix/X91'), 20_000)
      await mkdir(dirname(stage), { recursive: true })
      await copyFile(previous, stage)
      oldExe = await imageExtract(stage, dirname(stage))
    }
    assert.equal(installedVersion(dirname(oldExe)), previousVersion)
    const dataRoot = join(win ? env.APPDATA : env.XDG_CONFIG_HOME, 'Claude OS Agent')
    await mkdir(join(dataRoot, 'chats'), { recursive: true })
    await writeFile(join(dataRoot, 'settings.json'), settings, { flag: 'wx' })
    await writeFile(join(dataRoot, 'chats', 'upgradefixture.json'), legacyChat, { flag: 'wx' })

    // Redirect only this disposable v4.0.0 installation to a temporary feed.
    // The updater, candidate binary, identity and legacy profile are otherwise unchanged.
    await writeFile(join(dirname(oldExe), 'resources', 'app-update.yml'),
      `provider: generic\nurl: http://127.0.0.1:${port}\nuseMultipleRangeRequest: false\nupdaterCacheDirName: vector-upgrade-smoke\n`)
    running = await debug(oldExe, env)
    await until('the previous preload', () => running.evaluate('Boolean(window.api)'))
    const version = JSON.parse(await readFile('package.json', 'utf8')).version
    const status = await running.evaluate(`new Promise(resolve => {
      const off = window.api.onUpdateStatus(s => {
        if (s.state === 'ready' || s.state === 'error' || s.state === 'none') { off(); resolve(s) }
      });
      void window.api.checkForUpdates();
    })`)
    assert.equal(status.state, 'ready', status.message ?? 'The previous updater did not download the candidate.')
    assert.equal(status.version, version)
    console.log(`v${previousVersion} downloaded v${version}. Starting the installer.`)
    await running.evaluate('void window.api.installUpdate(); true')

    if (win) {
      try {
        await until('the previous Windows application to exit', async () => running.app.exitCode !== null, 30_000)
        console.log(`Previous application exited with code ${running.app.exitCode}.`)
        await until('the upgraded executable in the original install directory', async () =>
          installedVersion(installRoot) === version, 180_000)
      } catch (error) {
        console.error(`Windows state: ${await windowsState(installRoot).catch(String)}`)
        console.error(`Install directory: ${await readdir(installRoot).catch(String)}`)
        throw error
      }
    } else {
      const expectedSize = (await stat(candidate)).size
      await until('the upgraded AppImage at its previous path', async () => (await stat(stage)).size === expectedSize)
      assert.equal(await hash(stage), await hash(candidate))
    }
    const copy = await until('the safety copy made at the first start', () => safetyCopy(dataRoot, version))
    await assertLegacy(dataRoot)
    await assertLegacy(copy)
    console.log(`The v${previousVersion} updater installed ${version} on ${win ? 'Windows' : 'Linux'} and kept the data.`)

    await stopRelaunched(oldExe)
    running.socket.close()
    running = await debug(win ? oldExe : stage, env)
    await until('the preload', () => running.evaluate('Boolean(window.api)'))
    const info = await running.evaluate('window.api.appInfo()')
    assert.equal(info.version, version)
    assert.equal(info.backupFailed, false)
    await until('the engine and the first screen', () => running.evaluate(`document.body.innerText.includes('Continue without signing in')`))
    // The real update check, with GitHub's release feed unusable (a repository that does not exist): it must still get an answer.
    const live = win ? join(installRoot, 'resources', 'app-update.yml') : null
    if (live) {
      const shipped = await readFile(live, 'utf8')
      assert.match(shipped, /repo: ClaudeAtlas/)
      running.socket.close()
      running.app.kill()
      await stopRelaunched(oldExe)
      await writeFile(live, shipped.replace('repo: ClaudeAtlas', 'repo: ClaudeAtlas-no-such-repository'))
      running = await debug(oldExe, env)
    }
    const answer = await running.evaluate(`new Promise(resolve => {
      const off = window.api.onUpdateStatus(s => { if (s.state !== 'checking' && s.state !== 'idle') { off(); resolve(s) } });
      void window.api.checkForUpdates();
    })`)
    console.log(`Live update check${live ? ' without the feed' : ''}: ${JSON.stringify(answer)}`)
    assert.notEqual(answer.state, 'error', answer.message)
    console.log(`${version} runs on the old data. Installed: ${win ? await windowsState(installRoot) : stage}`)
    running.socket.close()
    running.app.kill()
    await stopRelaunched(oldExe)

    if (win) {
      try {
        await install(previous, installRoot)
      } catch (error) {
        console.error(`Windows rollback state: ${await windowsState(installRoot).catch(String)}`)
        throw error
      }
      assert.equal(installedVersion(installRoot), previousVersion)
      await stopWindows(oldExe)
    } else {
      await copyFile(previous, stage + '.rollback')
      await chmod(stage + '.rollback', 0o755)
      await rename(stage + '.rollback', stage)
      assert.equal(await hash(stage), await hash(previous))
    }
    await assertLegacy(dataRoot)
    console.log('The previous package and legacy data remained recoverable.')
  } catch (error) {
    if (running) console.error(running.output())
    throw error
  } finally {
    running?.socket.close()
    running?.app.kill()
    xvfb?.kill()
    server.closeAllConnections()
    server.close()
  }
}

if (args.includes('--check')) console.log('Upgrade smoke-test script parsed.')
else main().catch((error) => { console.error(error); process.exitCode = 1 })
