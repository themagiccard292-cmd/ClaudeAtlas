// CI only, called by smoke_store.ps1: looks into the running Store app through its debugging port. Arguments: port, folder for pictures.
const assert = require('node:assert/strict')
const { writeFile } = require('node:fs/promises')
const { join } = require('node:path')
const [port, out] = process.argv.slice(2)
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function until(label, check, timeout = 90_000) {
  for (const end = Date.now() + timeout; Date.now() < end; await delay(500)) {
    const v = await check().catch(() => false)
    if (v) return v
  }
  throw new Error(`Timed out waiting for ${label}.`)
}

async function main() {
  const page = await until('the window', async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((p) => p.type === 'page' && p.url.includes('index.html') && !p.url.includes('#/')))
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no })
  const waiting = new Map()
  let id = 0
  ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); waiting.delete(d.id) }
  const call = (method, params) => new Promise((ok) => { waiting.set(++id, ok); ws.send(JSON.stringify({ id, method, params })) })
  const run = async (expression) => {
    const r = (await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }
  const shot = async (name) => {
    const { data } = (await call('Page.captureScreenshot', { format: 'jpeg', quality: 60 })).result
    await writeFile(join(out, `${name}.jpg`), Buffer.from(data, 'base64'))
    console.log(`picture ${name} ${data}`) // also in the log, for when the run's files can't be downloaded
  }
  const click = (text) => run(`(() => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)}); if (!b) return false; b.click(); return true })()`)

  await until('the page', () => run('!!window.api'))
  assert.equal(await run('window.api.store'), true, 'the app must know it came from the Store')
  const info = await run('window.api.appInfo()')
  console.log('data folder:', info.dataDir)
  assert.match(info.dataDir, /\\Packages\\/)
  await until('the engine', async () => (await run('window.api.backendInfo()'))?.status === 'ready').catch(async (e) => { await shot('failed'); console.log(await run('window.api.backendInfo().then(JSON.stringify)')); throw e })
  await delay(4000)
  await shot('1-start')
  assert.ok(await until('the first screen', () => click('Continue without signing in')))
  await delay(1500)
  await click('Got it') // "What's new"
  assert.ok(await click('OS Agent')) // the chats of the old version are listed there
  await delay(1000)
  await shot('2-main')
  assert.ok(await run(`document.body.innerText.includes('Upgrade fixture')`), 'the old chat must be listed')
  await run(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ctrlKey: true, bubbles: true }))`)
  await delay(1000)
  await shot('3-settings')
  assert.ok(await run(`document.body.innerText.includes('Open Windows startup settings')`), 'startup belongs to Windows here')
  assert.ok(await click('About'))
  await delay(1000)
  await shot('4-about')
  const text = await run('document.body.innerText')
  assert.ok(text.includes('Updates come from the Microsoft Store.') && text.includes('Report AI content'))
  console.log(text.match(/UI Automation:.*/)?.[0])
  assert.match(text, /UI Automation: available · speech recognition: available/)
  ws.close()
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
