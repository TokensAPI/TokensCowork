import { replaceOnce, requireOnce } from '../../pipeline/anchors.mjs'

// Read both defaults from pinned sources so bootstrap and refresh agree.
function capacityConstant(source, key) {
  const prefix = 'export const ' + key + ' = '
  requireOnce(source, prefix, 'model capacities')
  const number = source.split(prefix)[1].split('\n')[0].trim()
  const value = Number(number.replaceAll('_', ''))
  if (!/^\d+(?:_\d+)*$/.test(number) || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error('model capacities: invalid ' + key)
  }
  return number
}

export function modelOutputLimits(host, bootstrap, adapter) {
  const fallbackWindow = capacityConstant(host, 'TOKENSAPI_DEFAULT_CONTEXT_WINDOW')
  const change = (from, to) => { host = replaceOnce(host, from, to, 'model capacities') }
  const replaceBlock = (start, end, replacement) => {
    requireOnce(host, start)
    requireOnce(host, end)
    const left = host.indexOf(start)
    const right = host.indexOf(end)
    if (right <= left) throw new Error('model-manager: capacity block changed')
    change(host.slice(left, right), replacement)
  }
  replaceBlock('/**\n * Output cap for a TokensAPI model', '/**\n * Reasoning levels: every model',
    `// Keep the conservative window for unsized models and use DSH's output default.
export const TOKENSAPI_DEFAULT_MAX_TOKENS = ${capacityConstant(adapter, 'DEFAULT_MAX_TOKENS')}
export const TOKENSAPI_DEFAULT_CONTEXT_WINDOW = ${fallbackWindow}

`)

  // Preserve the discovery order in llm-pi-ai/src/discovery.ts. Context and
  // output are independent. An absent field must not be filled from the other.
  change('[model?.contextWindow, model?.context_window, model?.context_length]',
    `[model?.contextWindow, model?.context_window, model?.context_length,
    model?.max_input_tokens, model?.limit?.context, model?.inputTokenLimit]`)
  change('[model?.maxTokens, model?.max_tokens, model?.max_output_tokens]',
    `[model?.maxOutputTokens, model?.max_output_tokens, model?.maxTokens, model?.max_tokens,
    model?.limit?.output, model?.top_provider?.max_completion_tokens, model?.max_completion_tokens,
    model?.outputTokenLimit]`)
  for (const field of ['contextWindow', 'maxTokens']) {
    change(`  return KNOWN_MODEL_CAPACITIES[normalizeModelId(model?.id, '')]?.${field}\n`, '')
  }
  change(`    // An unsized model states the route's cap where the Host wants one per
    // model (see hostDeclaresOutputLimits).
    const maxTokens =
      managedModelMaxTokens(model) ?? (runtime.declareOutputLimits === true ? TOKENSAPI_DEFAULT_MAX_TOKENS : undefined)`,
    '    const maxTokens = managedModelMaxTokens(model)')

  // The optional second endpoint is also an llm-pi-ai route. Only reasoning
  // mappings depend on the provider name, never the two capacity fields.
  change('          baseURL: runtime.fallbackBaseURL,\n          models: models.map((model) =>',
    '          baseURL: runtime.fallbackBaseURL,\n          defaultContextWindow: TOKENSAPI_DEFAULT_CONTEXT_WINDOW,\n          models: models.map((model) =>')
  // The first successful catalogue read can resize a still-selected model.
  change('  if (!current || (!isExcludedModelId(current, filter) && models.some((model) => model?.id === current))) return []',
    `  if (!current) return []
  if (!isExcludedModelId(current, filter) && models.some((model) => model?.id === current)) {
    if (runtime.activeChannel === 'official') await synchronizeFallbackModel(ctx)
    return []
  }`)
  replaceBlock('/**\n * What the official DeepSeek API serves', 'const OFFICIAL_DEEPSEEK_MODELS =',
    '// Reasoning mappings for the optional DeepSeek endpoint.\n')
  for (const id of ['deepseek-flash', 'deepseek-v4-pro']) {
    const row = `  '${id}': Object.freeze({\n`
    change(row + '    contextWindow: 1_000_000,\n    maxTokens: 384_000,\n', row)
  }
  change('      model: { id, name: normalizeModelId(entry?.name, id) },',
    `      model: { id, name: normalizeModelId(entry?.name, id),
        contextWindow: managedModelContextWindow(entry), maxTokens: managedModelMaxTokens(entry) },`)
  change(`    ...(known === undefined
      ? {}
      : {
          contextWindow: known.contextWindow,
          ...(declareOutputLimit ? { maxTokens: known.maxTokens } : {}),
        }),`,
    `    ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
    ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),`)

  bootstrap = replaceOnce(bootstrap.replaceAll('\r\n', '\n'),
    `        # A model TokensAPI does not size (no context_length, no known capacity)
        # gets 262144, never a larger model's window (T0133).
        defaultContextWindow: 262144
        # DSH 0.2.2+ sizes unlisted models at 128K output; TokensAPI caps at 32K.
        defaultMaxTokens: 32768
`, `        defaultContextWindow: ${Number(fallbackWindow.replaceAll('_', ''))}
`)
  bootstrap = replaceOnce(bootstrap, '            contextWindow: 262144\n            maxTokens: 32768\n', '')
  return { host, bootstrap }
}
