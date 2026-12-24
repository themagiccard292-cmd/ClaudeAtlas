const test = require('node:test')
const assert = require('node:assert/strict')
const { exeFromCommand, linuxBrowser, openChatSite } = require('../dist-electron/chatSites.js')

test('Windows: the default browser is used when it can show a plain window', () => {
  assert.equal(exeFromCommand('    (Default)    REG_SZ    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --single-argument %1'), 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
  assert.equal(exeFromCommand('    (Standard)    REG_SZ    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --single-argument %1'), 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe')
  assert.equal(exeFromCommand('    (Default)    REG_SZ    "C:\\Program Files\\Mozilla Firefox\\firefox.exe" -osint -url "%1"'), null)
  assert.equal(exeFromCommand(''), null)
})

test('Linux: the default browser is found by its desktop name', () => {
  const has = (p) => p === '/usr/bin/google-chrome'
  assert.equal(linuxBrowser('google-chrome.desktop\n', ['/bin', '/usr/bin'], has), '/usr/bin/google-chrome')
  assert.equal(linuxBrowser('firefox.desktop\n', ['/usr/bin'], () => true), null)
  assert.equal(linuxBrowser('', ['/usr/bin'], () => true), null)
})

test('only the two known addresses can be opened', async () => {
  await assert.rejects(openChatSite('https://evil.example', async () => assert.fail('must not open')))
  await assert.rejects(openChatSite('constructor', async () => assert.fail('must not open')))
})
