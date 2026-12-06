// Unit test for the agent-browser address policy (run by the backend test-suite after `npm run build:electron`).
const assert = require('assert')
const { isPrivateHost, urlAllowed } = require('../dist-electron/urlPolicy.js')

const blocked = ['http://localhost/', 'http://127.0.0.1:8080/', 'http://10.1.2.3/', 'http://172.16.0.1/', 'http://172.31.255.255/', 'http://192.168.1.1/', 'http://169.254.0.9/', 'http://100.64.0.1/', 'http://0.0.0.0/',
  'http://[::1]/', 'http://[fd00::1]/', 'http://[fe80::1]/', 'http://[::ffff:10.0.0.1]/', 'http://router/', 'http://nas.local/', 'http://printer.lan/', 'http://service.internal/', 'http://app.localhost/',
  'http://2130706433/', 'http://0x7f.0.0.1/', 'ftp://example.com/', 'file:///tmp/x', 'chrome://settings', 'javascript:alert(1)', 'data:text/html,hi', 'about:blank', 'not a url', '']
const allowed = ['https://example.com/', 'http://news.example.org/path?q=1', 'https://8.8.8.8/', 'https://[2001:4860:4860::8888]/', 'http://172.32.0.1/', 'http://192.169.0.1/', 'https://sub.domain.example.co.uk:8443/x']
for (const u of blocked) assert.strictEqual(urlAllowed(u), false, 'must be blocked: ' + u)
for (const u of allowed) assert.strictEqual(urlAllowed(u), true, 'must be allowed: ' + u)
assert.strictEqual(urlAllowed('http://127.0.0.1/', true), true, 'tests may opt in to private hosts')
assert.strictEqual(isPrivateHost('EXAMPLE.COM'), false)
console.log(`url policy ok: ${blocked.length} blocked, ${allowed.length} allowed`)
