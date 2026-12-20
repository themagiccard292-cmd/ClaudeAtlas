import { PROVIDER_OPTIONS, type ProviderKind, type ProviderProfile, type VectorAttachment, type VectorModel, type VectorUsage } from './vectorTypes'

export interface PromptMessage {
  role: 'user' | 'assistant'
  text: string
  attachments: VectorAttachment[]
}

export class VectorError extends Error {}

export function endpoint(kind: Exclude<ProviderKind, 'llama'>, value: string): string {
  if (kind !== 'compatible' && kind !== 'ollama') return PROVIDER_OPTIONS[kind].baseUrl
  let url: URL
  try { url = new URL(value.trim() || PROVIDER_OPTIONS[kind].baseUrl) }
  catch { throw new VectorError('Enter a valid API base URL.') }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.search || url.hash || (kind === 'ollama' && !loopback)) {
    throw new VectorError(kind === 'ollama' ? 'Enter the address of Ollama on this computer.' : 'Use HTTPS or a loopback HTTP address, without credentials or query parameters.')
  }
  return url.href.replace(/\/+$/, '')
}

export async function providerRequest(url: string, init: RequestInit): Promise<Response> {
  let response: Response
  try {
    response = await fetch(url, { ...init, redirect: 'error' })
  } catch (error) {
    if (init.signal?.aborted) throw error
    throw new VectorError('Could not connect to the provider. Check the endpoint and network connection.')
  }
  if (response.ok) return response
  await response.body?.cancel().catch(() => undefined)
  switch (response.status) {
    case 401: throw new VectorError('The provider rejected the API key.')
    case 403: throw new VectorError('This account or key does not have access to the requested resource.')
    case 404: throw new VectorError('The provider could not find this endpoint or model.')
    case 429: throw new VectorError('The provider reached a rate or account quota limit.')
    default: throw new VectorError(`The provider returned HTTP ${response.status}.`)
  }
}

async function* lines(response: Response): AsyncGenerator<string> {
  const reader = response.body?.getReader()
  if (!reader) throw new VectorError('The provider returned no response stream.')
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        yield buffer.slice(0, newline).replace(/\r$/, '')
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')
      }
      if (buffer.length > 8_000_000) throw new VectorError('The provider sent an oversized response event.')
      if (done) break
    }
    if (buffer) yield buffer
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

function json(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch { /* report a stable error without raw provider content */ }
  throw new VectorError('The provider returned an invalid response.')
}

export async function* readEvents(response: Response, ndjson = false): AsyncGenerator<Record<string, unknown>> {
  let data: string[] = []
  let bytes = 0
  for await (const line of lines(response)) {
    if (ndjson) {
      if (line.trim()) yield json(line)
    } else if (line.startsWith('data:')) {
      const chunk = line.slice(5).replace(/^ /, '')
      bytes += chunk.length
      if (bytes > 8_000_000) throw new VectorError('The provider sent an oversized response event.')
      data.push(chunk)
    } else if (!line && data.length) {
      const value = data.join('\n')
      if (value === '[DONE]') { yield { type: 'vector.stream_end' }; return }
      yield json(value)
      data = []
      bytes = 0
    }
  }
  if (data.length) yield data[0] === '[DONE]' ? { type: 'vector.stream_end' } : json(data.join('\n'))
}

function object(value: unknown): Record<string, unknown> {
  return (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
}
function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(object) : []
}
function number(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

function headers(kind: ProviderKind, key?: string): Record<string, string> {
  if (kind === 'anthropic') return { 'x-api-key': key ?? '', 'anthropic-version': '2023-06-01' }
  if (kind === 'gemini') return { 'x-goog-api-key': key ?? '' }
  return key ? { Authorization: `Bearer ${key}` } : {}
}

export async function discoverModels(profile: ProviderProfile, key?: string): Promise<VectorModel[]> {
  const signal = AbortSignal.timeout(30_000)
  const models = new Map<string, VectorModel>()
  let cursor = ''
  for (let page = 0; page < 12; page++) {
    const path = profile.kind === 'ollama' ? '/api/tags' : '/models'
    const response = await providerRequest(profile.baseUrl + path + cursor, { headers: headers(profile.kind, key), signal })
    const value = object(await response.json())
    const list = records(profile.kind === 'ollama' || profile.kind === 'gemini' ? value.models : value.data)
    for (const item of list) {
      if (profile.kind === 'gemini' && !(Array.isArray(item.supportedGenerationMethods) && item.supportedGenerationMethods.includes('generateContent'))) continue
      const id = String(item.id ?? item.model ?? item.name ?? '').replace(/^models\//, '')
      if (!id || id.length > 255) continue
      const modality = object(item.architecture).input_modalities
      const prices = object(item.pricing)
      models.set(id, {
        id, name: String(item.displayName ?? item.display_name ?? item.name ?? id).slice(0, 128),
        images: profile.kind === 'anthropic' || (Array.isArray(modality) && modality.includes('image')),
        context: number(item.context_length ?? item.inputTokenLimit),
        inputPrice: number(prices.prompt), outputPrice: number(prices.completion),
      })
    }
    const next = profile.kind === 'gemini' ? value.nextPageToken : profile.kind === 'anthropic' && value.has_more ? value.last_id : undefined
    if (typeof next !== 'string' || !next) break
    const query = new URLSearchParams({ [profile.kind === 'gemini' ? 'pageToken' : 'after_id']: next })
    if (cursor === `?${query}`) break
    cursor = `?${query}`
  }
  return [...models.values()]
}

function withFiles(message: PromptMessage): { text: string; images: VectorAttachment[] } {
  let text = message.text
  const images = []
  for (const file of message.attachments) {
    if (file.type.startsWith('image/')) images.push(file)
    else text += `\n\n[Attachment: ${file.name}]\n${Buffer.from(file.data, 'base64').toString('utf8')}`
  }
  return { text, images }
}

export async function generate(
  profile: ProviderProfile, model: VectorModel, key: string | undefined, messages: PromptMessage[],
  instructions: string, signal: AbortSignal, onDelta: (text: string) => void,
  options: { temperature?: number; maxOutput?: number } = {},
): Promise<VectorUsage> {
  const ndjson = profile.kind === 'ollama'
  const maxTokens = Math.min(options.maxOutput ?? 4096, Math.max(1, Math.floor((model.context ?? 16384) / 4)))
  const temperature = options.temperature
  let path: string
  let body: unknown
  switch (profile.kind) {
    case 'openai':
      path = '/responses'
      body = { model: model.id, stream: true, store: false, instructions: instructions || undefined, max_output_tokens: maxTokens, temperature,
        input: messages.map((m) => {
          const { text, images } = withFiles(m)
          return { role: m.role, content: images.length ? [
            { type: 'input_text', text },
            ...images.map((f) => ({ type: 'input_image', image_url: `data:${f.type};base64,${f.data}`, detail: 'auto' })),
          ] : text }
        }) }
      break
    case 'anthropic':
      path = '/messages'
      body = { model: model.id, stream: true, max_tokens: maxTokens, system: instructions || undefined, temperature,
        messages: messages.map((m) => {
          const { text, images } = withFiles(m)
          return { role: m.role, content: [...(text ? [{ type: 'text', text }] : []),
            ...images.map((f) => ({ type: 'image', source: { type: 'base64', media_type: f.type, data: f.data } }))] }
        }) }
      break
    case 'gemini':
      path = `/models/${encodeURIComponent(model.id)}:streamGenerateContent?alt=sse`
      body = { systemInstruction: instructions ? { parts: [{ text: instructions }] } : undefined,
        generationConfig: { maxOutputTokens: maxTokens, temperature }, contents: messages.map((m) => {
          const { text, images } = withFiles(m)
          return { role: m.role === 'assistant' ? 'model' : 'user',
            parts: [...(text ? [{ text }] : []), ...images.map((f) => ({ inlineData: { mimeType: f.type, data: f.data } }))] }
        }) }
      break
    default: {
      path = ndjson ? '/api/chat' : '/chat/completions'
      const turns = messages.map((m) => {
        const { text, images } = withFiles(m)
        if (ndjson) return { role: m.role, content: text, images: images.length ? images.map((f) => f.data) : undefined }
        return { role: m.role, content: images.length ? [{ type: 'text', text },
          ...images.map((f) => ({ type: 'image_url', image_url: { url: `data:${f.type};base64,${f.data}` } }))] : text }
      })
      body = { model: model.id, stream: true, messages: [...(instructions ? [{ role: 'system', content: instructions }] : []), ...turns],
        ...(ndjson ? { options: { num_predict: maxTokens, num_ctx: model.context, temperature } } :
          { max_tokens: options.maxOutput === undefined && profile.kind !== 'llama' ? undefined : maxTokens, temperature }),
        ...(profile.kind === 'xai' || profile.kind === 'llama' ? { stream_options: { include_usage: true } } : {}) }
    }
  }
  const response = await providerRequest(profile.baseUrl + path, {
    method: 'POST', body: JSON.stringify(body), signal,
    headers: { ...headers(profile.kind, key), 'Content-Type': 'application/json', Accept: ndjson ? 'application/x-ndjson' : 'text/event-stream' },
  })
  if (!response.headers.get('content-type')?.includes(ndjson ? 'json' : 'text/event-stream')) {
    await response.body?.cancel().catch(() => undefined)
    throw new VectorError('The endpoint did not return the expected response stream.')
  }
  const usage: VectorUsage = {}
  let produced = false
  let finished = false
  for await (const event of readEvents(response, ndjson)) {
    if (event.error || event.type === 'error' || event.type === 'response.failed') throw new VectorError('The provider reported a generation error. Check access and model settings.')
    let delta: unknown
    let raw: Record<string, unknown> = {}
    if (profile.kind === 'openai') {
      if (event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') delta = event.delta
      raw = object(object(event.response).usage)
      finished ||= event.type === 'response.completed' || event.type === 'response.incomplete'
    } else if (profile.kind === 'anthropic') {
      const d = object(event.delta)
      if (d.type === 'text_delta') delta = d.text
      raw = object(event.usage ?? object(event.message).usage)
      finished ||= event.type === 'message_stop'
    } else if (profile.kind === 'gemini') {
      delta = records(object(records(event.candidates)[0]?.content).parts).filter((part) => !part.thought).map((part) => part.text ?? '').join('')
      raw = object(event.usageMetadata)
      finished ||= typeof records(event.candidates)[0]?.finishReason === 'string'
    } else if (ndjson) {
      delta = object(event.message).content
      raw = { prompt_tokens: event.prompt_eval_count, completion_tokens: event.eval_count }
      finished ||= event.done === true
      const elapsed = number(event.eval_duration)
      const count = number(event.eval_count)
      const prompt = number(event.prompt_eval_duration)
      if (elapsed && count !== undefined) usage.tokensPerSecond = count / (elapsed / 1e9)
      if (prompt !== undefined) usage.promptSeconds = prompt / 1e9
    } else {
      delta = object(records(event.choices)[0]?.delta).content
      raw = object(event.usage)
      finished ||= event.type === 'vector.stream_end' || typeof records(event.choices)[0]?.finish_reason === 'string'
      const timing = object(event.timings)
      const speed = number(timing.predicted_per_second)
      const prompt = number(timing.prompt_ms)
      if (speed !== undefined) usage.tokensPerSecond = speed
      if (prompt !== undefined) usage.promptSeconds = prompt / 1000
    }
    usage.input = number(raw.input_tokens ?? raw.prompt_tokens ?? raw.promptTokenCount) ?? usage.input
    usage.output = number(raw.output_tokens ?? raw.completion_tokens ?? raw.candidatesTokenCount) ?? usage.output
    usage.cost = number(raw.cost) ?? usage.cost
    if (typeof delta === 'string' && delta) {
      produced = true
      onDelta(delta)
    }
  }
  if (!produced) throw new VectorError('The provider returned no answer. Check that this model supports text generation.')
  if (!finished) throw new VectorError('The response stream ended early. Your partial answer has been saved.')
  if (usage.cost === undefined && model.inputPrice !== undefined && model.outputPrice !== undefined &&
      usage.input !== undefined && usage.output !== undefined) {
    usage.cost = usage.input * model.inputPrice + usage.output * model.outputPrice
    usage.estimated = true
  }
  return usage
}
