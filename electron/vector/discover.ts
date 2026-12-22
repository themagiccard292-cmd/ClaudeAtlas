import { headers } from './generate'
import { num, rec, recs, request, VectorError } from './http'
import { listPrice } from './prices'
import type { ProviderKind, ProviderProfile, VectorModel } from './types'

/** Models that can't hold a text conversation (speech, pictures, search indexes…). */
const NOT_CHAT = /(^|[-_/.])(embed(ding|dings)?|whisper|tts|dall-e|image|images|imagen|veo|sora|moderation|realtime|transcribe|audio|rerank(er)?|guard|babbage|davinci|curie|ada|lyria|aqa|live|robotics|video)([-_/.]|\d|$)/i

/** What a model can do when the provider's own list doesn't say. The user can correct it under "Edit model". */
export function guess(kind: ProviderKind, id: string): { images: boolean; tools: boolean } {
  switch (kind) {
    case 'anthropic': return { images: true, tools: true }
    case 'openai': return { images: /^(gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-[5-9]|chatgpt|o[1-9])/.test(id) && !/^o[13]-mini/.test(id), tools: !/^(gpt-3\.5-turbo-instruct|chatgpt)/.test(id) }
    case 'gemini': return { images: /^gemini/.test(id), tools: /^gemini/.test(id) }
    case 'xai': return { images: /vision|grok-[4-9]/.test(id), tools: true }
    case 'meta': return { images: /muse|llama-4/i.test(id), tools: true }
    default: return { images: /vision|[-_]vl\b|llava|pixtral|gemma-?[34]/i.test(id), tools: false }
  }
}

export async function discoverModels(profile: ProviderProfile, key?: string): Promise<VectorModel[]> {
  const { kind } = profile
  const signal = AbortSignal.timeout(30_000)
  const get = async (path: string) => rec(await (await request(profile.baseUrl + path, { headers: headers(kind, key), signal, key, who: profile.name })).json().catch(() => { throw new VectorError(`${profile.name} answered, but not with a list of models. Check the address (it usually ends in /v1).`) }))
  const models = new Map<string, VectorModel>()
  const add = (m: VectorModel) => { if (m.id && m.id.length <= 255) models.set(m.id, m) }

  if (kind === 'ollama') {
    for (const item of recs((await get('/api/tags')).models)) {
      const id = String(item.model ?? item.name ?? '')
      const show = rec(await (await request(`${profile.baseUrl}/api/show`, { method: 'POST', body: JSON.stringify({ model: id }), signal, who: profile.name })).json())
      const can = Array.isArray(show.capabilities) ? show.capabilities : ['completion']
      if (!can.includes('completion')) continue
      const info = rec(show.model_info)
      const trained = num(info[`${String(info['general.architecture'])}.context_length`])
      add({ id, name: id, images: can.includes('vision'), tools: can.includes('tools'), context: trained ? Math.min(trained, 8192) : undefined })
    }
    return [...models.values()]
  }

  if (kind === 'xai') { // the richer list says which models see pictures and what they cost (US cents per 100 million tokens)
    const rich = await get('/language-models').catch(() => undefined)
    for (const item of recs(rich?.models)) {
      const id = String(item.id ?? '')
      const input = num(item.prompt_text_token_price)
      const output = num(item.completion_text_token_price)
      add({ id, name: id, images: Array.isArray(item.input_modalities) && item.input_modalities.includes('image'), tools: true, inputPrice: input && input / 1e10, outputPrice: output && output / 1e10 })
    }
    if (models.size) return [...models.values()]
  }

  let cursor = ''
  for (let page = 0; page < 12; page++) {
    const v = await get('/models' + cursor)
    const list = recs(kind === 'gemini' ? v.models : v.data ?? v.models)
    for (const item of list) {
      if (kind === 'gemini' && !(Array.isArray(item.supportedGenerationMethods) && item.supportedGenerationMethods.includes('generateContent'))) continue
      const id = String(item.id ?? item.name ?? '').replace(/^models\//, '')
      if (kind !== 'anthropic' && kind !== 'openrouter' && NOT_CHAT.test(id)) continue
      const arch = rec(item.architecture)
      const modes = Array.isArray(arch.input_modalities) ? arch.input_modalities : undefined
      if (Array.isArray(arch.output_modalities) && !arch.output_modalities.includes('text')) continue
      const can = Array.isArray(item.supported_parameters) ? item.supported_parameters : undefined
      const g = guess(kind, id)
      const known = listPrice(kind, id)
      const prices = rec(item.pricing)
      add({
        id, name: String(item.displayName ?? item.display_name ?? item.name ?? id).replace(/^models\//, '').slice(0, 128),
        images: modes ? modes.includes('image') : g.images, tools: can ? can.includes('tools') : g.tools,
        context: num(item.context_length ?? item.max_input_tokens ?? item.inputTokenLimit ?? rec(item.meta).n_ctx_train),
        maxOutput: num(item.max_tokens ?? item.outputTokenLimit ?? rec(item.top_provider).max_completion_tokens) || undefined,
        inputPrice: num(prices.prompt) ?? known?.input, outputPrice: num(prices.completion) ?? known?.output,
      })
    }
    const next = kind === 'gemini' ? v.nextPageToken : kind === 'anthropic' && v.has_more ? v.last_id : undefined
    if (typeof next !== 'string' || !next) break
    cursor = '?' + new URLSearchParams(kind === 'gemini' ? { pageToken: next } : { after_id: next, limit: '100' })
  }
  return [...models.values()]
}
