import type { ProviderKind, VectorModel, VectorUsage } from './types'

/**
 * List prices in US dollars per million tokens, for providers whose model list does not include prices.
 * OpenAI: developers.openai.com pricing page, 2026-12-22. Claude: Anthropic's model table, 2026-12-10 (where it gives no
 * cache price, cached input counts as 0.1x and cache writes as 1.25x). Costs are always shown as estimates.
 * A model that is not listed here simply shows no cost: we never guess. A price typed in by the user always wins.
 * [input, output, cached input, cache write, long-prompt threshold, long input ×, long output ×]
 */
type Row = [number, number, number, number, number?, number?, number?]
const LONG: [number, number, number] = [272_000, 2, 1.5]
const TABLE: Partial<Record<ProviderKind, Record<string, Row>>> = {
  anthropic: {
    'claude-fable-5-2': [8, 40, 0.2, 10], 'claude-fable-5-1': [10, 50, 1, 12.5], 'claude-fable-5': [10, 50, 1, 12.5],
    'claude-opus-5-6': [4, 20, 0.2, 5], 'claude-opus-5-5': [4, 20, 0.2, 5], 'claude-opus-5': [5, 25, 0.5, 6.25],
    'claude-opus-4-8': [5, 25, 0.5, 6.25], 'claude-opus-4-7': [5, 25, 0.5, 6.25], 'claude-opus-4-6': [5, 25, 0.5, 6.25],
    'claude-sonnet-5-6': [2, 10, 0.1, 2.5], 'claude-sonnet-5-5': [2, 10, 0.1, 2.5], 'claude-sonnet-5': [2, 10, 0.2, 2.5], 'claude-sonnet-4-6': [3, 15, 0.3, 3.75],
    'claude-haiku-5-5': [0.1, 0.5, 0.01, 0.125, 100_000, 5, 5], 'claude-haiku-4-5': [1, 5, 0.1, 1.25],
  },
  openai: {
    'gpt-6.3-astra': [8, 40, 0.4, 10, ...LONG], 'gpt-6.2-astra': [8, 40, 0.4, 10, ...LONG], 'gpt-6-astra': [10, 50, 1, 12.5, ...LONG],
    'gpt-6.2-sol': [2, 10, 0.1, 2.5, ...LONG], 'gpt-6.1-sol': [2, 10, 0.1, 2.5, ...LONG], 'gpt-6-sol': [2, 10, 0.2, 2.5, ...LONG],
    'gpt-6.1-terra': [1, 5, 0.05, 1.25, ...LONG], 'gpt-6-luna': [0.1, 0.5, 0.01, 0.125, ...LONG],
    'gpt-5.6-sol': [5, 30, 0.5, 6.25, ...LONG], 'gpt-5.6-terra': [2, 12, 0.2, 2.5, ...LONG], 'gpt-5.6-luna': [0.2, 1.2, 0.02, 0.25, ...LONG],
    'gpt-5.5': [5, 30, 0.5, 5, ...LONG], 'gpt-5.4': [2.5, 15, 0.25, 2.5, ...LONG], 'gpt-5.4-mini': [0.75, 4.5, 0.075, 0.75], 'gpt-5.4-nano': [0.2, 1.25, 0.02, 0.2],
    'gpt-5.2': [1.75, 14, 0.175, 1.75], 'gpt-5.1': [1.25, 10, 0.125, 1.25],
    'gpt-4.1': [2, 8, 0.5, 2], 'gpt-4.1-mini': [0.4, 1.6, 0.1, 0.4], 'gpt-4o': [2.5, 10, 1.25, 2.5], 'gpt-4o-mini': [0.15, 0.6, 0.075, 0.15],
  },
}

/** "claude-haiku-4-5-20251001" and "gpt-4o-2024-08-06" are dated copies of the model they are named after. */
function row(kind: ProviderKind, id: string): Row | undefined {
  const table = TABLE[kind]
  return table?.[id] ?? table?.[id.replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, '')]
}

export function listPrice(kind: ProviderKind, id: string): { input: number; output: number } | undefined {
  const r = row(kind, id)
  return r && { input: r[0] / 1e6, output: r[1] / 1e6 }
}

/** Fills in `usage.cost` when the provider did not report one and the price is known. `usage.input` includes cached tokens. */
export function addCost(kind: ProviderKind, model: VectorModel, usage: VectorUsage): void {
  if (usage.cost !== undefined || usage.input === undefined || usage.output === undefined) return
  const cached = Math.min(usage.cached ?? 0, usage.input)
  const written = Math.min(usage.cacheWrite ?? 0, usage.input - cached)
  const fresh = usage.input - cached - written
  const known = row(kind, model.id)
  if (model.inputPrice !== undefined && model.outputPrice !== undefined && !(known && model.inputPrice === known[0] / 1e6 && model.outputPrice === known[1] / 1e6)) {
    usage.cost = usage.input * model.inputPrice + usage.output * model.outputPrice // no separate cache price known: count everything at the full rate
  } else if (known) {
    const long = known[4] !== undefined && usage.input > known[4]
    const [inX, outX] = long ? [known[5] ?? 1, known[6] ?? 1] : [1, 1]
    usage.cost = ((fresh * known[0] + cached * known[2] + written * known[3]) * inX + usage.output * known[1] * outX) / 1e6
  } else return
  usage.estimated = true
}
