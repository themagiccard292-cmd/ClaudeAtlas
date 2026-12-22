// Tests for the provider, chat and local-model engine (electron/vector). Run after `npm run build:electron`:  npm run test:vector
// Every provider protocol is checked against a local stand-in server: what we send, and how we read what comes back.
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { createHash } = require('node:crypto')
const dir = join(__dirname, '../dist-electron/vector')
const { VectorWorkspace } = require(join(dir, 'workspace.js'))
const { VectorStore } = require(join(dir, 'store.js'))
const { generate } = require(join(dir, 'generate.js'))
const { discoverModels } = require(join(dir, 'discover.js'))
const { endpoint, scrub } = require(join(dir, 'http.js'))
const { addCost } = require(join(dir, 'prices.js'))
const { ggufMetadata, inspectGguf, fitReport, autoContext, quantOf, GB } = require(join(dir, 'gguf.js'))
const { hubFiles, repoOf, downloadFile } = require(join(dir, 'hub.js'))
const { explain } = require(join(dir, 'llama.js'))
const { amdLinux } = require(join(dir, 'hardware.js'))

const KEY = 'sk-test-1234567890abcdef'
const vault = { problem: async () => undefined, seal: async (t) => Buffer.from([...Buffer.from(t)].map((b) => b ^ 0x5a)), open: async (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString() }
let server, base, tmp, seen = [], reply
const sse = (...events) => events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')
const stream = (body, type = 'text/event-stream') => (res) => { res.writeHead(200, { 'content-type': type }); for (let i = 0; i < body.length; i += 7) res.write(body.slice(i, i + 7)); res.end() }
const json = (body, status = 200, headers = {}) => (res) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)) }

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'vector-test-'))
  server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks).toString()
    const r = { method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : undefined }
    seen.push(r)
    reply(res, r)
  }).listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => { server.closeAllConnections(); server.close(); rmSync(tmp, { recursive: true, force: true }) })

const profile = (kind) => ({ id: 'p', name: 'Test', kind, baseUrl: base, models: [], keys: [] })
const tool = { name: 'click', description: 'Click', inputSchema: { type: 'object', properties: { x: { type: 'number' } }, required: ['x'], additionalProperties: false } }
const jpeg = Buffer.from('jpeg').toString('base64')
/** One tool loop: the model asks for a click, we answer with a screenshot, and the next request must carry it all back. */
async function loop(kind, first, second, model = { id: 'm', name: 'M', images: true, tools: true }) {
  const p = profile(kind), opts = { instructions: 'Be brief.', tools: [tool], signal: AbortSignal.timeout(5000) }
  seen = []
  reply = first
  let streamed = ''
  const a = await generate(p, model, KEY, [{ role: 'user', text: 'go' }], { ...opts, onDelta: (d) => { streamed += d } })
  assert.equal(streamed, a.text)
  assert.equal(a.stop, 'tools')
  assert.equal(a.calls.length, 1)
  assert.equal(a.calls[0].name, 'click')
  assert.deepEqual({ ...a.calls[0].arguments }, { x: 5 })
  reply = second
  const b = await generate(p, model, KEY, [{ role: 'user', text: 'go' }, { role: 'assistant', text: a.text, calls: a.calls, raw: a.raw }, { role: 'tool', id: a.calls[0].id, name: 'click', text: 'clicked', image: jpeg }], opts)
  assert.equal(b.stop, 'end')
  assert.equal(b.text, 'done')
  return { a, b, first: seen[0], second: seen[1] }
}

test('Claude: tools, thinking blocks and screenshots survive the round trip', async () => {
  const { a, first, second } = await loop('anthropic', stream(sse(
    { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 90, cache_creation_input_tokens: 5, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SIG' } }, { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Clicking.' } },
    { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tu1', name: 'click', input: {} } }, { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"x"' } }, { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: ':5}' } },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } }, { type: 'message_stop' })),
  stream(sse({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'done' } }, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } }, { type: 'message_stop' })))
  assert.equal(first.url, '/messages')
  assert.equal(first.headers['x-api-key'], KEY)
  assert.ok(first.body.max_tokens > 0)
  assert.equal('temperature' in first.body, false)
  assert.deepEqual([a.usage.input, a.usage.cached, a.usage.output], [105, 90, 20])
  assert.deepEqual(second.body.messages[1].content.map((c) => c.type), ['thinking', 'text', 'tool_use'])
  assert.equal(second.body.messages[1].content[0].signature, 'SIG')
  assert.deepEqual(second.body.messages[1].content[2].input, { x: 5 })
  assert.equal(second.body.messages[2].content[0].tool_use_id, 'tu1')
  assert.equal(second.body.messages[2].content[0].content[1].source.data, jpeg)
})

test('OpenAI: Responses API, encrypted reasoning is sent back', async () => {
  const items = [{ type: 'reasoning', id: 'r1', encrypted_content: 'ENC', summary: [] }, { type: 'function_call', id: 'f1', call_id: 'c1', name: 'click', arguments: '{"x":5}' }]
  const { a, first, second } = await loop('openai', stream(sse(...items.map((item, i) => ({ type: 'response.output_item.done', output_index: i, item })),
    { type: 'response.completed', response: { usage: { input_tokens: 50, output_tokens: 7, input_tokens_details: { cached_tokens: 30 } } } })),
  stream(sse({ type: 'response.output_text.delta', delta: 'done' }, { type: 'response.completed', response: { usage: {} } })))
  assert.equal(first.url, '/responses')
  assert.equal(first.body.store, false)
  assert.equal(first.headers.authorization, `Bearer ${KEY}`)
  assert.equal(a.usage.cached, 30)
  assert.deepEqual(second.body.input.slice(1, 3), items)
  assert.equal(second.body.input[3].call_id, 'c1')
  assert.match(second.body.input[3].output[1].image_url, /^data:image\/jpeg;base64,/)
})

test('Gemini: thought signatures are sent back', async () => {
  const part = { functionCall: { name: 'click', args: { x: 5 }, id: 'g1' }, thoughtSignature: 'TS' }
  const { a, first, second } = await loop('gemini', stream(sse({ candidates: [{ content: { parts: [{ text: 'hidden', thought: true }, part] } }] }, { candidates: [{ content: { parts: [{ text: '' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 3, thoughtsTokenCount: 4 } })),
    stream(sse({ candidates: [{ content: { parts: [{ text: 'done' }] }, finishReason: 'STOP' }] })))
  assert.match(first.url, /^\/models\/m:streamGenerateContent\?alt=sse$/)
  assert.equal(first.headers['x-goog-api-key'], KEY)
  assert.equal(a.text, '')
  assert.equal(a.usage.output, 7)
  assert.ok(second.body.contents[1].parts.some((p) => p.thoughtSignature === 'TS'))
  assert.equal(second.body.contents[2].parts[0].functionResponse.id, 'g1')
  assert.equal(second.body.contents[2].parts[1].inlineData.data, jpeg)
})

for (const kind of ['xai', 'openrouter', 'meta', 'compatible', 'llama']) test(`${kind}: chat completions with streamed tool calls`, async () => {
  const d = (delta, finish_reason = null) => ({ choices: [{ delta, finish_reason }] })
  const { a, second } = await loop(kind, stream(sse(d({ content: 'ok' }), d({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'click', arguments: '{"x"' } }] }), d({ tool_calls: [{ index: 0, function: { arguments: ':5}' } }] }), d({}, 'tool_calls'), { choices: [], usage: { prompt_tokens: 11, completion_tokens: 4, cost: 0.002 } }, '[DONE]')),
    stream(sse(d({ content: 'done' }, 'stop'), '[DONE]')))
  assert.equal(a.usage.cost, 0.002)
  assert.equal(second.url, '/chat/completions')
  assert.deepEqual(second.body.messages.map((m) => m.role), ['system', 'user', 'assistant', 'tool', 'user'])
  assert.equal(second.body.messages[2].tool_calls[0].function.arguments, '{"x":5}')
  assert.equal(second.body.messages[4].content[1].type, 'image_url')
})

test('Ollama: native chat, measured speed', async () => {
  const nd = (...e) => stream(e.map((x) => JSON.stringify(x)).join('\n') + '\n', 'application/x-ndjson')
  const { a, first, second } = await loop('ollama', nd({ message: { content: '', tool_calls: [{ function: { name: 'click', arguments: { x: 5 } } }] } }, { done: true, prompt_eval_count: 8, eval_count: 10, eval_duration: 2e9, prompt_eval_duration: 5e8 }),
    nd({ message: { content: 'done' } }, { done: true, done_reason: 'stop' }), { id: 'm', name: 'M', images: true, tools: true, context: 4096 })
  assert.equal(first.body.options.num_ctx, 4096)
  assert.equal(a.usage.tokensPerSecond, 5)
  assert.equal(a.usage.promptSeconds, 0.5)
  assert.deepEqual(second.body.messages.at(-1).images, [jpeg])
})

test('a cut-off answer never hands out half a tool call', async () => {
  reply = stream(sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'click', arguments: '{"x":' } }] } }] }, { choices: [{ delta: {}, finish_reason: 'length' }] }, '[DONE]'))
  const r = await generate(profile('xai'), { id: 'm', name: 'M', images: false }, KEY, [{ role: 'user', text: 'x' }], { signal: AbortSignal.timeout(5000), tools: [tool] })
  assert.equal(r.stop, 'length')
  assert.deepEqual(r.calls, [])
})
test('arguments that are not JSON are reported back to the model, not thrown', async () => {
  reply = stream(sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'click', arguments: 'nope' } }] }, finish_reason: 'tool_calls' }] }, '[DONE]'))
  const r = await generate(profile('xai'), { id: 'm', name: 'M', images: false }, KEY, [{ role: 'user', text: 'x' }], { signal: AbortSignal.timeout(5000), tools: [tool] })
  assert.match(r.calls[0].invalid, /JSON/)
})
test('a dropped connection is an error, not a short answer', async () => {
  reply = stream(sse({ choices: [{ delta: { content: 'half' } }] }))
  await assert.rejects(generate(profile('xai'), { id: 'm', name: 'M' }, KEY, [{ role: 'user', text: 'x' }], { signal: AbortSignal.timeout(5000) }), /dropped/)
})

test('errors say what happened and never contain the key', async () => {
  for (const [status, re] of [[401, /rejected the API key/], [402, /no credit/], [404, /doesn’t know/], [429, /limit/], [400, /refused/]]) {
    reply = json({ error: { message: `Incorrect API key provided: ${KEY} and sk-other-ABCDEFGHIJKLMNOP` } }, status)
    const e = await generate(profile('openai'), { id: 'm', name: 'M' }, KEY, [{ role: 'user', text: 'x' }], { signal: AbortSignal.timeout(5000) }).catch((x) => x)
    assert.match(e.message, re)
    assert.match(e.message, /Incorrect API key provided/)
    assert.doesNotMatch(e.message, /sk-/)
  }
  assert.doesNotMatch(scrub('Bearer abc.def x AIzaSyA1234567890'), /abc|AIzaSy/)
})
test('a busy server is tried again', async () => {
  let n = 0
  reply = (res) => (++n < 2 ? json({}, 503)(res) : stream(sse({ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] }, '[DONE]'))(res))
  const r = await generate(profile('xai'), { id: 'm', name: 'M' }, KEY, [{ role: 'user', text: 'x' }], { signal: AbortSignal.timeout(5000) })
  assert.equal(r.text, 'hi')
})

test('addresses: https, or http on this computer and home network only', () => {
  assert.equal(endpoint('compatible', 'http://192.168.1.5:8000/v1/'), 'http://192.168.1.5:8000/v1')
  for (const bad of ['http://example.com/v1', 'ftp://x', 'https://u:p@example.com', 'https://example.com/?key=1', 'nonsense']) assert.throws(() => endpoint('compatible', bad))
  assert.equal(endpoint('openai', 'https://evil.example'), 'https://api.openai.com/v1')
})

test('costs: list price, cached tokens, long prompts, own price, unknown model', () => {
  const cost = (kind, model, usage) => { addCost(kind, { name: '', images: false, ...model }, usage); return usage.cost }
  assert.equal(cost('anthropic', { id: 'claude-haiku-4-5-20251001' }, { input: 1e6, output: 1e6 }), 6)
  assert.ok(Math.abs(cost('openai', { id: 'gpt-4o' }, { input: 1000, output: 0, cached: 1000 }) - 0.00125) < 1e-9)
  assert.ok(Math.abs(cost('openai', { id: 'gpt-5.5' }, { input: 300000, output: 0 }) - 3) < 1e-9)
  assert.equal(cost('compatible', { id: 'x', inputPrice: 1e-6, outputPrice: 2e-6 }, { input: 1e6, output: 1e6 }), 3)
  assert.equal(cost('openai', { id: 'brand-new' }, { input: 5, output: 5 }), undefined)
})

test('finding models: other kinds are left out, abilities and prices are read', async () => {
  reply = json({ data: [{ id: 'gpt-5.5' }, { id: 'text-embedding-3-large' }, { id: 'whisper-1' }, { id: 'gpt-realtime' }, { id: 'gpt-image-2' }] })
  let m = await discoverModels(profile('openai'), KEY)
  assert.deepEqual(m.map((x) => [x.id, x.images, x.tools, x.inputPrice]), [['gpt-5.5', true, true, 5e-6]])
  reply = json({ data: [{ id: 'a/b', name: 'B', context_length: 1000, architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] }, supported_parameters: ['tools'], pricing: { prompt: '0.000001', completion: '0.000002' } }] })
  m = await discoverModels(profile('openrouter'), KEY)
  assert.deepEqual([m[0].images, m[0].tools, m[0].context, m[0].outputPrice], [true, true, 1000, 2e-6])
  reply = json({ models: [{ id: 'grok-4', input_modalities: ['text', 'image'], prompt_text_token_price: 30000, completion_text_token_price: 150000 }] })
  m = await discoverModels(profile('xai'), KEY)
  assert.equal(m[0].inputPrice, 3e-6)
  assert.equal(seen.at(-1).url, '/language-models')
})

// ---------------------------------------------------------------- workspace
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 20)) } throw new Error('timed out') }
const hi = (text = 'hello') => stream(sse({ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } }, '[DONE]'))
async function setup(name, context) {
  const ws = new VectorWorkspace(join(tmp, name), vault)
  const p = ws.saveProfile({ name: 'Mine', kind: 'compatible', baseUrl: base })
  await ws.addKey(p.id, '', KEY)
  ws.saveModel(p.id, { id: 'm1', name: 'M1', images: false, tools: true, context, inputPrice: 1e-6, outputPrice: 1e-6 })
  return { ws, id: p.id, ref: { providerId: p.id, modelId: 'm1' } }
}
const say = (ref, text, extra = {}) => ({ text, attachments: [], model: ref, instructions: '', contextTurns: 50, ...extra })

test('chat: streams, saves, counts usage, edits, renames, searches, survives a restart', async () => {
  let { ws, ref } = await setup('chat')
  reply = hi()
  const events = []
  const c = ws.start(say(ref, 'First question'), (e) => events.push(e))
  assert.equal(c.title, 'First question')
  await until(() => events.some((e) => e.finished))
  let chat = ws.store.chat(c.id)
  assert.deepEqual(chat.messages.map((m) => [m.role, m.text, m.status]), [['user', 'First question', 'complete'], ['assistant', 'hello', 'complete']])
  assert.equal(events.filter((e) => e.delta).map((e) => e.delta).join(''), 'hello')
  assert.ok(chat.messages[1].usage.estimated)
  assert.equal(seen.at(-1).headers.authorization, `Bearer ${KEY}`)
  reply = hi('second')
  ws.start(say(ref, 'Edited question', { chatId: c.id, replaceFrom: chat.messages[0].id }), (e) => events.push(e))
  await until(() => !ws.busy)
  chat = ws.store.chat(c.id)
  assert.deepEqual(chat.messages.map((m) => m.text), ['Edited question', 'second'])
  assert.equal(chat.revisions[0].messages[1].text, 'hello')
  ws.renameChat(c.id, '  Bikes ')
  assert.equal(ws.store.chatList('second')[0].title, 'Bikes')
  assert.equal(ws.store.chatList('zzz').length, 0)
  const [u] = ws.store.usage()
  assert.deepEqual([u.requests, u.input, u.output, u.unpriced], [2, 6, 4, 0])
  ws.close()
  ws = new VectorWorkspace(join(tmp, 'chat'), vault)
  assert.equal(ws.store.chat(c.id).messages.length, 2)
  assert.equal(await ws.credential(ws.profile(ref.providerId)), KEY)
  ws.close()
  assert.equal(readFileSync(join(tmp, 'chat', 'workspace.sqlite')).includes(KEY), false)
})
test('chat: Stop keeps what was written; quitting marks the answer as interrupted', async () => {
  const { ws, ref } = await setup('stop')
  reply = (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(sse({ choices: [{ delta: { content: 'partial' } }] })) }
  let got = ''
  const c = ws.start(say(ref, 'x'), (e) => { got += e.delta ?? '' })
  await until(() => got === 'partial')
  assert.ok(ws.busy)
  assert.throws(() => ws.start(say(ref, 'y', { chatId: c.id }), () => {}), /finish/)
  ws.stop(c.id)
  assert.deepEqual([ws.busy, ws.store.chat(c.id).messages[1].status, ws.store.chat(c.id).messages[1].text], [false, 'stopped', 'partial'])
  ws.start(say(ref, 'z', { chatId: c.id }), () => {})
  ws.close()
  const s = new VectorStore(join(tmp, 'stop'))
  assert.equal(s.chat(c.id).messages.at(-1).status, 'interrupted')
  s.close()
})
test('chat: old messages are left out when the model is full, and the answer says so', async () => {
  const { ws, ref } = await setup('fit', 2000)
  reply = hi('w'.repeat(3000))
  let c = ws.start(say(ref, 'one'), () => {})
  for (const t of ['two', 'three']) { await until(() => !ws.busy); c = ws.start(say(ref, t, { chatId: c.id }), () => {}) }
  await until(() => !ws.busy)
  assert.ok(ws.store.chat(c.id).messages.at(-1).dropped > 0)
  assert.equal(seen.at(-1).body.messages[0].role, 'user')
  assert.throws(() => ws.start(say(ref, 'long '.repeat(4000)), () => {}), /too long for M1/)
  ws.close()
})
test('chat: a picture for a model that can’t see is refused before anything is sent', async () => {
  const { ws, ref } = await setup('img')
  const png = { name: 'a.png', type: 'image/png', data: Buffer.from('x').toString('base64') }
  const n = seen.length
  assert.throws(() => ws.start(say(ref, 'look', { attachments: [png] }), () => {}), /can’t see pictures/)
  assert.throws(() => ws.start(say(ref, 'look', { attachments: [{ ...png, type: 'application/zip' }] }), () => {}), /isn’t a kind of file/)
  assert.equal(seen.length, n)
  reply = hi()
  ws.start(say(ref, 'read', { attachments: [{ name: 'n.txt', type: 'text/plain', data: Buffer.from('the note').toString('base64') }] }), () => {})
  await until(() => !ws.busy)
  assert.match(seen.at(-1).body.messages[0].content, /Attached file: n\.txt\]\nthe note/)
  ws.close()
})
test('keys: several per provider, tied to their address, session-only keys never touch the disk', async () => {
  const { ws, id } = await setup('keys')
  await ws.addKey(id, 'Work', 'sk-second-key-000')
  assert.equal(ws.profile(id).keys.length, 2)
  assert.equal(await ws.credential(ws.profile(id)), 'sk-second-key-000')
  ws.selectKey(id, ws.profile(id).keys[0].id)
  assert.equal(await ws.credential(ws.profile(id)), KEY)
  await ws.addKey(id, 'Temp', 'sk-session-only-9', true)
  assert.equal(await ws.credential(ws.profile(id)), 'sk-session-only-9')
  ws.saveProfile({ id, name: 'Mine', kind: 'compatible', baseUrl: 'https://other.example/v1' })
  assert.equal(await ws.credential(ws.profile(id)), undefined) // a changed address never receives the old keys
  await assert.rejects(ws.addKey(id, '', 'has space'), /doesn’t look like/)
  assert.doesNotMatch(JSON.stringify(ws.profiles()), /sk-/)
  ws.close()
  assert.equal(readFileSync(join(tmp, 'keys', 'workspace.sqlite')).includes('sk-session'), false)
  const locked = new VectorWorkspace(join(tmp, 'locked'), { ...vault, problem: async () => 'No keyring' })
  const p = locked.saveProfile({ name: '', kind: 'openai', baseUrl: '' })
  await assert.rejects(locked.addKey(p.id, '', KEY), /No keyring/)
  locked.close()
})
test('finding models again keeps the ones edited by hand', async () => {
  const { ws, id } = await setup('disc')
  reply = json({ data: [{ id: 'm1', name: 'Overwrite?' }, { id: 'm2' }] })
  assert.equal((await ws.discover(id)).found, 2)
  assert.deepEqual(ws.profile(id).models.map((m) => m.name), ['M1', 'm2'])
  assert.throws(() => ws.setDefault('agents', { providerId: id, modelId: 'm2' }), /can’t use tools/)
  ws.setDefault('agents', { providerId: id, modelId: 'm1' })
  assert.equal(ws.defaults().agents.modelId, 'm1')
  ws.deleteModel(id, 'm1')
  assert.equal(ws.defaults().agents, undefined)
  ws.close()
})
test('one agent step: tools go out, calls come back, pictures are described to models that can’t see', async () => {
  const { ws, ref } = await setup('step')
  reply = stream(sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'click', arguments: '{"x":1}' } }] }, finish_reason: 'tool_calls' }] }, '[DONE]'))
  const r = await ws.step({ ref, instructions: 'i', tools: [tool], turns: [{ role: 'user', text: 'go' }, { role: 'assistant', text: '', calls: [{ id: 'c0', name: 'click', arguments: { x: 0 } }] }, { role: 'tool', id: 'c0', name: 'click', text: 'ok', image: jpeg }] }, AbortSignal.timeout(5000))
  assert.equal(r.calls[0].arguments.x, 1)
  assert.match(seen.at(-1).body.messages.at(-1).content, /can’t see pictures/)
  assert.equal(ws.busy, false)
  ws.close()
})
test('an agent made on another computer finds the same model here', async () => {
  const [a, b] = ['pc-a', 'pc-b'].map((d) => new VectorWorkspace(join(tmp, d), vault))
  try {
    const add = (ws, tools, name = 'Mine') => { const p = ws.saveProfile({ name, kind: 'compatible', baseUrl: `http://127.0.0.1:9/${name}/v1` }); ws.store.saveProfile({ ...p, models: [{ id: 'big', name: 'Big', images: false, tools }] }); return p.id }
    const ref = { providerId: add(a, true), modelId: 'big', name: 'Big' }
    assert.equal(a.describe(ref).name, 'Big')
    assert.throws(() => b.describe(ref), /“Big” isn’t on this computer/)
    const off = add(b, false)
    assert.throws(() => b.describe(ref), /Can use tools/)
    b.deleteProfile(off); const mine = add(b, true)
    assert.notEqual(mine, ref.providerId)
    assert.equal(b.describe(ref).provider, 'Mine')
    add(b, true, 'Second')
    assert.throws(() => b.describe(ref), /more than one place/)
    assert.equal(b.describe({ ...ref, providerId: mine }).provider, 'Mine')
  } finally { a.close(); b.close() }
})

test('a file from the 4.1 beta opens unchanged', () => {
  const { DatabaseSync } = require('node:sqlite')
  const at = join(tmp, 'beta')
  mkdirSync(at)
  const db = new DatabaseSync(join(at, 'workspace.sqlite'))
  db.exec(`CREATE TABLE profiles (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE credentials (id TEXT PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE, scope TEXT NOT NULL, label TEXT NOT NULL, secret BLOB NOT NULL);
    CREATE TABLE preferences (key TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE conversations (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE messages (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, position INTEGER NOT NULL, text TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(chat_id, position));
    CREATE TABLE revisions (id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, saved_at INTEGER NOT NULL, data TEXT NOT NULL); PRAGMA user_version=1;
    INSERT INTO profiles VALUES ('p1','{"id":"p1","name":"OpenAI","kind":"openai","baseUrl":"https://api.openai.com/v1","models":[{"id":"gpt-5.5","name":"gpt-5.5","images":true,"desktopTools":true}]}');
    INSERT INTO conversations VALUES ('c1',5,'{"id":"c1","title":"Old","updated":5,"instructions":"","contextTurns":20}');
    INSERT INTO messages VALUES ('m1','c1',0,'hey','{"id":"m1","role":"user","text":"hey","attachments":[],"status":"complete"}');
    INSERT INTO preferences VALUES ('managed-gguf','[{"id":"g1","name":"tiny","path":"/x/tiny.gguf","bytes":5,"context":2048,"backend":"auto","desktopTools":true}]');`)
  db.close()
  const ws = new VectorWorkspace(at, vault)
  assert.equal(ws.store.chat('c1').messages[0].text, 'hey')
  ws.setDefault('agents', { providerId: 'p1', modelId: 'gpt-5.5' }) // its old "desktopTools" mark still counts
  assert.deepEqual(ws.profiles().map((p) => p.name), ['OpenAI', 'This computer'])
  ws.close()
})

// ---------------------------------------------------------------- local models
function gguf(entries, version = 3) {
  const s = (t) => { const b = Buffer.from(t), n = Buffer.alloc(8); n.writeBigUInt64LE(BigInt(b.length)); return Buffer.concat([n, b]) }
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b }
  const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b }
  return Buffer.concat([Buffer.from('GGUF'), u32(version), u64(0), u64(Object.keys(entries).length), ...Object.entries(entries).flatMap(([k, v]) => [s(k), ...(Array.isArray(v) ? [u32(9), u32(8), u64(v.length), ...v.map(s)] : typeof v === 'string' ? [u32(8), s(v)] : [u32(4), u32(v)])])])
}
test('GGUF files: facts are read even behind a huge vocabulary; damaged and split files are explained', async () => {
  const at = join(tmp, 'gguf')
  mkdirSync(at)
  const facts = { 'general.architecture': 'llama', 'tokenizer.ggml.tokens': Array.from({ length: 200_000 }, (_, i) => `token-number-${i}`), 'llama.context_length': 32768, 'llama.block_count': 32, 'llama.embedding_length': 4096, 'llama.attention.head_count': 32, 'llama.attention.head_count_kv': 8, 'tokenizer.chat_template': '{% if tools %}x{% endif %}' }
  writeFileSync(join(at, 'Good-Q4_K_M.gguf'), gguf(facts))
  const m = await inspectGguf(join(at, 'Good-Q4_K_M.gguf'))
  assert.deepEqual([m.trained, m.layers, m.kvBytesPerToken, m.desktopTools, m.quantization], [32768, 32, 2 * 32 * 8 * 256, true, 'Q4_K_M'])
  assert.equal(ggufMetadata(gguf({ 'general.architecture': 'x' }))['general.architecture'], 'x')
  writeFileSync(join(at, 'cut.gguf'), gguf(facts).subarray(0, 100_000))
  await assert.rejects(inspectGguf(join(at, 'cut.gguf')), /incomplete/)
  writeFileSync(join(at, 'fake.gguf'), 'hello, this is not a model at all')
  await assert.rejects(inspectGguf(join(at, 'fake.gguf')), /isn’t a GGUF/)
  writeFileSync(join(at, 'big-00001-of-00002.gguf'), gguf(facts))
  await assert.rejects(inspectGguf(join(at, 'big-00001-of-00002.gguf')), /part 2 is missing/)
  writeFileSync(join(at, 'big-00002-of-00002.gguf'), gguf({}))
  assert.equal((await inspectGguf(join(at, 'big-00002-of-00002.gguf'))).name, 'big')
})
test('will it fit: graphics card, shared, memory, too big; context follows', () => {
  const mem = { ram: 16 * GB, vram: 8 * GB }
  assert.deepEqual([4, 10, 40].map((n) => fitReport(n * GB, mem).fit), ['gpu', 'split', 'no'])
  assert.deepEqual([4, 13].map((n) => fitReport(n * GB, { ram: 16 * GB, vram: 0 }).fit), ['ram', 'tight'])
  const m = { bytes: 4 * GB, kvBytesPerToken: 131072, trained: 131072 }
  assert.equal(autoContext(m, { ram: 64 * GB, vram: 24 * GB }), 16384)
  assert.equal(autoContext(m, { ram: 8 * GB, vram: 0 }), 8192)
  assert.equal(quantOf('Qwen3-8B-UD-Q4_K_XL'), 'UD-Q4_K_XL')
  assert.match(explain('error loading model: unknown model architecture: "foo"', { name: 'A', architecture: 'foo' }), /can’t run yet/)
  assert.match(explain('ggml_vulkan: Device memory allocation failed. ErrorOutOfDeviceMemory', { name: 'A' }), /fit in memory/)
})
test('Hugging Face: one entry per version, split files joined, best fit recommended', () => {
  const f = (path, size) => ({ type: 'file', path, size: 100, lfs: { oid: 'a'.repeat(64), size } })
  const files = hubFiles('o/r', [f('M-Q8_0.gguf', 8 * GB), f('M-Q4_K_M.gguf', 4 * GB), f('big/M-F16-00001-of-00002.gguf', 9 * GB), f('big/M-F16-00002-of-00002.gguf', 9 * GB), f('mmproj-F16.gguf', GB), { type: 'file', path: 'README.md', size: 5 }], { ram: 16 * GB, vram: 0 })
  assert.deepEqual(files.map((x) => [x.name, !!x.recommended, x.files.length]), [['M-Q4_K_M.gguf', true, 2], ['M-Q8_0.gguf', false, 2], ['big/M-F16.gguf', false, 3]])
  assert.equal(repoOf('https://huggingface.co/o/r-GGUF/tree/main'), 'o/r-GGUF')
  assert.equal(repoOf('not a repo'), undefined)
})
test('downloads continue where they stopped and are checked', async () => {
  const data = Buffer.from('0123456789'.repeat(1000)), folder = join(tmp, 'dl')
  const file = { path: 'x/m.gguf', size: data.length, sha256: createHash('sha256').update(data).digest('hex') }
  let cut = true, asked
  const get = async (_u, h) => {
    asked = h.get('range')
    const from = asked ? Number(/(\d+)/.exec(asked)[1]) : 0
    const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(cut ? data.subarray(0, 4000) : data.subarray(from))); c.close() } })
    return new Response(body, { status: asked ? 206 : 200, headers: { etag: '"e"', ...(asked ? { 'content-range': `bytes ${from}-${data.length - 1}/${data.length}` } : {}) } })
  }
  const go = (f = file) => downloadFile('o/r', f, folder, AbortSignal.timeout(5000), () => {}, get)
  await assert.rejects(go(), /continues where it left off/)
  cut = false
  assert.deepEqual(readFileSync(await go()), data)
  assert.equal(asked, 'bytes=4000-')
  await assert.rejects(go({ ...file, path: 'bad.gguf', sha256: 'b'.repeat(64) }), /damaged/)
  assert.equal(existsSync(join(folder, 'bad.gguf')), false)
})
test('AMD counters are read from the driver; missing numbers stay missing', async () => {
  const at = join(tmp, 'drm', 'card1', 'device')
  mkdirSync(at, { recursive: true })
  writeFileSync(join(at, 'vendor'), '0x1002\n'); writeFileSync(join(at, 'mem_info_vram_total'), '8589934592\n'); writeFileSync(join(at, 'gpu_busy_percent'), '37\n')
  assert.deepEqual(await amdLinux(join(tmp, 'drm')), [{ name: 'AMD graphics', total: 8 * GB, used: undefined, usage: 37 }])
})
test('models that need program code, or old pickle formats, are refused', async () => {
  const ws = new VectorWorkspace(join(tmp, 'unsafe'), vault), at = join(tmp, 'hf')
  mkdirSync(at)
  writeFileSync(join(at, 'pytorch_model.bin'), 'x')
  await assert.rejects(ws.local.import(join(at, 'pytorch_model.bin')), /harmful code/)
  writeFileSync(join(at, 'model.safetensors'), 'x'); writeFileSync(join(at, 'tokenizer.json'), '{}'); writeFileSync(join(at, 'config.json'), '{"auto_map":{"AutoModel":"evil.py"}}')
  await assert.rejects(ws.local.import(at), /never does that/)
  ws.close()
})

// Real engine, real weights: set VECTOR_GGUF to a small model to run it (CI downloads the engine from GitHub).
test('llama.cpp for real: load, chat, benchmark, API server, unload', { skip: !process.env.VECTOR_GGUF, timeout: 300_000 }, async () => {
  const ws = new VectorWorkspace(process.env.VECTOR_DIR ?? join(tmp, 'real'), vault)
  try {
    const id = await ws.local.import(process.env.VECTOR_GGUF)
    const ref = { providerId: 'llama-local', modelId: id }
    const c = ws.start(say(ref, 'Hello', { maxOutput: 24 }), () => {})
    await until(() => !ws.busy, 240_000)
    const m = ws.store.chat(c.id).messages[1]
    assert.equal(m.error, undefined)
    assert.ok(m.usage.tokensPerSecond > 0)
    const b = await ws.local.benchmark('llama', id)
    assert.ok(b.promptTokens > 50 && b.outputTokens > 0 && b.tokensPerSecond > 0)
    const s = await ws.local.server.set(true, 18435)
    const name = (await ws.local.list()).models[0].name
    assert.equal((await fetch(`${s.url}/models`)).status, 401)
    const h = { authorization: `Bearer ${s.key}`, 'content-type': 'application/json' }
    assert.deepEqual((await (await fetch(`${s.url}/models`, { headers: h })).json()).data.map((x) => x.id), [name])
    ws.local.llama.stop()
    const r = await fetch(`${s.url}/chat/completions`, { method: 'POST', headers: h, body: JSON.stringify({ model: name, max_tokens: 8, messages: [{ role: 'user', content: 'Hi' }] }) })
    assert.equal(r.status, 200)
    assert.ok((await r.json()).choices[0].message)
    const live = await fetch(`${s.url}/chat/completions`, { method: 'POST', headers: h, body: JSON.stringify({ model: name, max_tokens: 8, stream: true, messages: [{ role: 'user', content: 'Hi' }] }) })
    assert.match(await live.text(), /data: \[DONE\]/)
    assert.equal((await fetch(`${s.url}/chat/completions`, { method: 'POST', headers: h, body: '{"model":"nope"}' })).status, 404)
    assert.ok((await ws.local.list()).models[0].loaded)
    await ws.local.load('llama', id, false)
    assert.equal((await ws.local.list()).models[0].loaded, false)
  } finally { ws.close() }
})
