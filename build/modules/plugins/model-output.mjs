import { replaceOnce } from '../../pipeline/anchors.mjs'

// DSH settings.update merges nested objects. Omitting defaultMaxTokens would
// leave a previously saved 32K route in effect. Read the pinned adapter's
// fallback during assembly and write it on the existing route, never per model.
export function modelOutputLimits(host, bootstrap, adapter) {
  const match = /^export const DEFAULT_MAX_TOKENS = ([\d_]+)\s*$/m.exec(adapter)
  const fallback = Number(match?.[1].replaceAll('_', ''))
  if (!Number.isSafeInteger(fallback) || fallback < 1) throw new Error('llm-pi-ai: cannot determine DEFAULT_MAX_TOKENS')
  const change = (from, to) => { host = replaceOnce(host, from, to, 'model output limits') }
  const start = host.indexOf('/**\n * Output cap for a TokensAPI model whose catalogue entry carries no limit.')
  const end = host.indexOf('export const TOKENSAPI_DEFAULT_MAX_TOKENS = 32_768')
  if (start < 0 || end < start) throw new Error('model-manager: output default changed')
  change(host.slice(start, end) + 'export const TOKENSAPI_DEFAULT_MAX_TOKENS = 32_768',
    '// Fallback from the bundled DSH llm-pi-ai adapter.\nexport const TOKENSAPI_DEFAULT_MAX_TOKENS = ' + fallback)

  // Follow the DSH discovery order. Input/context capacity never sizes output.
  change('[model?.maxTokens, model?.max_tokens, model?.max_output_tokens]',
    `[model?.maxOutputTokens, model?.max_output_tokens, model?.maxTokens, model?.max_tokens,
    model?.limit?.output, model?.top_provider?.max_completion_tokens, model?.max_completion_tokens,
    model?.outputTokenLimit]`)
  change("  return KNOWN_MODEL_CAPACITIES[normalizeModelId(model?.id, '')]?.maxTokens", '  return undefined')
  for (const id of ['deepseek-v4.1-flash', 'deepseek-v4-flash-vision-exp']) {
    change(`'${id}': Object.freeze({ contextWindow: 262144, maxTokens: 32768 })`,
      `'${id}': Object.freeze({ contextWindow: 262144 })`)
  }
  // Only the original V4 Flash had a verified lower output cap on TokensAPI.
  // Never transfer that fallback to another endpoint with a matching model ID.
  change(`    // An unsized model states the route's cap where the Host wants one per
    // model (see hostDeclaresOutputLimits).
    const maxTokens =
      managedModelMaxTokens(model) ?? (runtime.declareOutputLimits === true ? TOKENSAPI_DEFAULT_MAX_TOKENS : undefined)`,
    `    const maxTokens = managedModelMaxTokens(model) ??
      (runtime.baseURL === TOKENSAPI.baseURL ? KNOWN_MODEL_CAPACITIES[model.id]?.maxTokens : undefined)`)

  bootstrap = replaceOnce(bootstrap.replaceAll('\r\n', '\n'),
    '        # DSH 0.2.2+ sizes unlisted models at 128K output; TokensAPI caps at 32K.\n        defaultMaxTokens: 32768\n', '')
  bootstrap = replaceOnce(bootstrap, '            maxTokens: 32768\n', '')
  return { host, bootstrap }
}
