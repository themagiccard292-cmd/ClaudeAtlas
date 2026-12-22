const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { backupProfile } = require('../dist-electron/profileBackup.js')

test('every file the engine keeps in the data folder is part of the copy', () => {
  const src = ['server', 'config'].map((f) => readFileSync(join(__dirname, `../backend/app/${f}.py`), 'utf8')).join('\n')
  const kept = readFileSync(join(__dirname, '../electron/profileBackup.ts'), 'utf8')
  const files = [...src.matchAll(/(?:paths\.root|root) \/ "([\w.]+)"/g)].map((m) => m[1]).filter((f) => !['shots', 'runtime', 'workspace', 'models', 'logs'].includes(f))
  assert.ok(files.length >= 7, files.join())
  for (const f of files) assert.ok(kept.includes(`'${f}'`), f)
})

const fresh = () => mkdtempSync(join(require('node:os').tmpdir(), 'dza-backup-'))

test('an update copies the data once, before anything changes it, and keeps the last two copies', async () => {
  const root = fresh()
  try {
    mkdirSync(join(root, 'chats')); mkdirSync(join(root, 'shots')); mkdirSync(join(root, 'vector', 'models'), { recursive: true })
    writeFileSync(join(root, 'settings.json'), '{"a":1}'); writeFileSync(join(root, 'chats', 'x.json'), 'chat'); writeFileSync(join(root, 'shots', 'big.jpg'), 'no')
    writeFileSync(join(root, 'vector', 'workspace.sqlite'), 'db'); writeFileSync(join(root, 'vector', 'models', 'm.gguf'), 'huge')
    const made = await backupProfile(root, '5.0.0')
    assert.equal(readFileSync(join(made, 'settings.json'), 'utf8'), '{"a":1}')
    assert.equal(readFileSync(join(made, 'chats', 'x.json'), 'utf8'), 'chat')
    assert.equal(readFileSync(join(made, 'vector', 'workspace.sqlite'), 'utf8'), 'db')
    assert.ok(!existsSync(join(made, 'shots')) && !existsSync(join(made, 'vector', 'models')))
    writeFileSync(join(root, 'settings.json'), '{"a":2}')
    assert.equal(await backupProfile(root, '5.0.0'), null)
    for (const v of ['5.0.1', '5.0.2', '5.0.3']) { await new Promise((r) => setTimeout(r, 1100)); await backupProfile(root, v) }
    assert.deepEqual(readdirSync(join(root, 'backups')).filter((n) => n.includes('before')).map((n) => n.split('before ')[1]), ['5.0.2', '5.0.3'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a new installation has nothing to copy, and a failed copy is tried again', async () => {
  const root = fresh()
  try {
    assert.equal(await backupProfile(root, '5.0.0'), null)
    assert.equal(readFileSync(join(root, 'backups', 'version.txt'), 'utf8'), '5.0.0')
    writeFileSync(join(root, 'settings.json'), '{}')
    mkdirSync(join(root, 'backups', 'version.txt.d'))
    rmSync(join(root, 'backups'), { recursive: true }); writeFileSync(join(root, 'backups'), 'in the way')
    await assert.rejects(backupProfile(root, '5.0.1'))
    rmSync(join(root, 'backups'))
    assert.ok(await backupProfile(root, '5.0.1'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})
