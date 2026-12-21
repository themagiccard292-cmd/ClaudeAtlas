const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const { VectorStore } = require('../dist-electron/vectorStore')
const { endpoint, readEvents } = require('../dist-electron/vectorProviders')
const { modelSource } = require('../dist-electron/modelDownload')

test('provider endpoint rules preserve native origins and require HTTPS or loopback for custom endpoints', () => {
  assert.equal(endpoint('openai', 'https://example.test/other'), 'https://api.openai.com/v1')
  assert.equal(endpoint('compatible', 'https://example.test/v1/'), 'https://example.test/v1')
  assert.equal(endpoint('compatible', 'http://127.0.0.1:8080/v1'), 'http://127.0.0.1:8080/v1')
  assert.throws(() => endpoint('compatible', 'http://example.test/v1'))
  assert.throws(() => endpoint('compatible', 'https://name:token@example.test/v1'))
  assert.throws(() => endpoint('ollama', 'https://example.test/'))
  assert.equal(endpoint('meta', ''), 'https://api.meta.ai/v1')
})

test('model downloads accept only public Hugging Face GGUF file paths', () => {
  const input = 'https://huggingface.co/ggml-org/tiny-llamas/resolve/main/stories260K.gguf?download=true'
  const source = modelSource(input)
  assert.equal(source.name, 'stories260K.gguf')
  assert.equal(source.url.search, '')
  assert.throws(() => modelSource(input.replace('huggingface.co', 'huggingface.co.example.test')))
  assert.throws(() => modelSource(input.replace('stories260K.gguf', 'config.py')))
})

test('stream parser assembles split UTF-8 events and accepts multi-line SSE payloads', async () => {
  const wire = Buffer.from(': keepalive\r\ndata: {"text":\r\ndata: "éclair"}\r\n\r\ndata: [DONE]\n\n')
  const boundary = wire.indexOf(0xc3) + 1
  const body = new ReadableStream({ start(controller) {
    controller.enqueue(wire.subarray(0, boundary))
    controller.enqueue(wire.subarray(boundary))
    controller.close()
  } })
  const received = []
  for await (const event of readEvents(new Response(body))) received.push(event)
  assert.deepEqual(received, [{ text: 'éclair' }, { type: 'vector.stream_end' }])
})

test('encrypted credential blobs are scoped to the saved provider endpoint', (ctx) => {
  const dir = mkdtempSync(join(tmpdir(), 'vector-credentials-'))
  const db = new VectorStore(dir)
  ctx.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  const profile = { id: 'provider', name: 'Provider', kind: 'compatible', baseUrl: 'https://old.example/v1', models: [] }
  db.saveProfile(profile)
  const ciphertext = Buffer.from([1, 128, 5])
  db.addKey(db.profile(profile.id), 'Work', ciphertext)
  assert.deepEqual(db.key(db.profile(profile.id)), ciphertext)
  db.saveProfile({ ...db.profile(profile.id), baseUrl: 'https://new.example/v1' })
  assert.deepEqual(db.profile(profile.id).keys, [])
  assert.equal(db.key(db.profile(profile.id)), undefined)
})

test('reopening the workspace recovers interrupted chat and preserves earlier revisions', (ctx) => {
  const dir = mkdtempSync(join(tmpdir(), 'vector-conversations-'))
  ctx.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = new VectorStore(dir)
  const chat = { id: 'conversation', title: 'Review notes', updated: Date.now(), instructions: '', contextTurns: 5 }
  db.transaction(() => {
    db.saveChat(chat)
    db.saveMessage(chat.id, 0, { id: 'old', text: 'Original request', role: 'user', status: 'complete', attachments: [] })
  })
  db.transaction(() => {
    db.branch(chat.id, 0, db.messages(chat.id))
    db.saveMessage(chat.id, 0, { id: 'edited', text: 'Find this text', role: 'user', status: 'complete', attachments: [] })
    db.saveMessage(chat.id, 1, { id: 'answer', text: 'First part', role: 'assistant', status: 'generating', attachments: [] })
  })
  db.close()
  const reopened = new VectorStore(dir)
  try {
    const [result] = reopened.chatList('find this')
    assert.equal(result.id, chat.id)
    const value = reopened.chat(chat.id)
    assert.equal(value.messages[1].status, 'interrupted')
    assert.equal(value.messages[1].text, 'First part')
    assert.equal(value.revisions[0].messages[0].text, 'Original request')
  } finally { reopened.close() }
})
