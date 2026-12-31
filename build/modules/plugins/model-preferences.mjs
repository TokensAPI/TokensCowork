import { replaceOnce } from '../../pipeline/anchors.mjs'

// Sent separately from reasoningRules, which only translate the selected level to the provider protocol.
export function parsePreferences(value) {
  if (!Array.isArray(value?.models) || value.models.length > 1000) return
  const valid = id => typeof id === 'string' && /^[a-zA-Z0-9_.:/-]{1,256}$/u.test(id)
  if (value.defaultModel !== null && !valid(value.defaultModel)) return
  const seen = new Set()
  const models = []
  for (const row of value.models) {
    if (!valid(row?.id) || seen.has(row.id) || !Number.isInteger(row.priority) || row.priority < 0 || row.priority > 9999 ||
      ![null, 'off', 'low', 'high', 'max'].includes(row.defaultEffort)) return
    seen.add(row.id)
    models.push({ id: row.id, priority: row.priority, defaultEffort: row.defaultEffort })
  }
  return { defaultModel: value.defaultModel, models }
}

// Stable sorting preserves the catalogue's vendor and version order on ties.
export function rankModels(models, preferences) {
  const ranks = new Map(preferences?.models.map(row => [row.id, row.priority]))
  return [...models].sort((a, b) => (ranks.get(b.id) ?? 0) - (ranks.get(a.id) ?? 0))
}

export function restoredModelChoice(saved, model) {
  if (!model) return 'policy'
  return saved.modelChoice === 'policy' ? 'policy' : 'manual'
}

function marketDefault(runtime, models) {
  const id = runtime.preferences?.defaultModel
  const filter = catalogFilter(runtime)
  return replacementModel(models, id, undefined, filter)
}

async function followDefault(ctx, runtime, models) {
  if (runtime.modelChoice === 'manual') return
  const next = marketDefault(runtime, models)
  if (!next || next === runtime.mainModel) return
  runtime.mainModel = next
  runtime.modelChoice = 'policy'
  await runtime.settings?.update?.(TOKENSAPI.settingsNamespace, { mainModel: next, modelChoice: 'policy' })
}

// Apply the same per-model default to the menu and dispatch. Explicit session efforts still win.
export const reasoningDefaults = {
  id: 'plugins.model-default-effort', phase: 'prepare', upstream: ['harness'], kind: 'customization',
  files: {
    catalog: 'packages/llm/llm-pi-ai/src/catalog.ts',
    config: 'packages/llm/llm-pi-ai/src/config.ts',
    adapter: 'packages/llm/llm-pi-ai/src/adapter.ts',
    spec: 'packages/llm/llm-pi-ai/tests/adapter.spec.ts',
  },
  apply({ catalog, config, adapter, spec }) {
    const field = '  reasoningEfforts?: false | PiAiReasoningEfforts'
    catalog = replaceOnce(catalog, field, field + '\n  defaultReasoning?: ModelThinkingLevel')
    config = replaceOnce(config, '  reasoningEfforts: z.union([z.const(false), reasoningEfforts]),',
      '  defaultReasoning: z.union(THINKING_LEVELS),\n  reasoningEfforts: z.union([z.const(false), reasoningEfforts]),')
    config = replaceOnce(config, '  configuredMaxTokens: ReadonlyMap<string, number>',
      '  reasoningDefaults?: ReadonlyMap<string, ModelThinkingLevel>\n  configuredMaxTokens: ReadonlyMap<string, number>')
    config = replaceOnce(config, '      configuredMaxTokens: catalog?.configuredMaxTokens ?? new Map(),',
      `      reasoningDefaults: new Map((source.models ?? []).flatMap(entry =>
        entry.defaultReasoning === undefined ? [] : [[entry.id, entry.defaultReasoning] as const])),
      configuredMaxTokens: catalog?.configuredMaxTokens ?? new Map(),`)
    adapter = replaceOnce(adapter, '    const defaultLevel = profile.reasoning === undefined',
      '    const effort = profile.reasoningDefaults?.get(model) ?? profile.reasoning\n    const defaultLevel = effort === undefined')
    adapter = replaceOnce(adapter, 'describableReasoningLevel(resolvedModel, profile.reasoning)', 'describableReasoningLevel(resolvedModel, effort)')
    adapter = replaceOnce(adapter, 'options.reasoningEffort ?? profile.reasoning,',
      'options.reasoningEffort ?? profile.reasoningDefaults?.get(options.model) ?? profile.reasoning,')
    const test = "  it('sends the off field of a vendor thinking format"
    spec = replaceOnce(spec, test, `  it('applies the selected model default to metadata and requests, preserving an explicit session choice', async () => {
    vi.stubEnv('PI_TEST_KEY', 'test-key')
    const rejected = { status: 401, body: JSON.stringify({ error: { message: 'expected mock failure' } }) }
    const server = await mockServer([rejected, rejected, rejected])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'acme-gateway': {
          apiKeyEnv: 'PI_TEST_KEY', api: 'openai-completions', baseURL: server.url,
          models: [
            { id: 'custom', defaultReasoning: 'high', reasoningEfforts: { off: null, high: 'high' } },
            { id: 'other', reasoningEfforts: { off: null, high: 'high' } },
          ],
        },
      },
    })
    const request = { provider: 'acme-gateway', messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] }] }
    expect((await ctx.llm.resolveModelInfo(request.provider, 'custom')).reasoning?.defaultEffort).toBe('high')
    expect((await ctx.llm.resolveModelInfo(request.provider, 'other')).reasoning?.defaultEffort).toBe('off')
    await assemble(ctx, { ...request, model: 'custom' })
    await assemble(ctx, { ...request, model: 'custom', reasoningEffort: brandString<ReasoningEffortId>('off') })
    await assemble(ctx, { ...request, model: 'other' })
    expect(server.requests[0]).toHaveProperty('reasoning_effort', 'high')
    expect(server.requests[1]).not.toHaveProperty('reasoning_effort')
    expect(server.requests[2]).not.toHaveProperty('reasoning_effort')
  })

` + test)
    return { catalog, config, adapter, spec }
  },
  why: '按模型应用后台默认推理档位，菜单与未指定档位的请求保持一致，已选档位优先。',
  retireWhen: '上游可逐模型配置默认档位且菜单和请求同时生效时移除。',
}

export function applyPreferences(host, client) {
  const change = (from, to) => { host = replaceOnce(host, from, to) }
  const ui = (from, to) => { client = replaceOnce(client, from, to) }
  // A new profile has no route until the first usable catalogue arrives.
  change("  mainModel: 'deepseek-v4.1-flash',", "  mainModel: '',")
  const sync = 'async function synchronizeMainModel(ctx, mainModel, models) {'
  change(sync, sync + '\n  if (!mainModel) return')
  const helpers = [parsePreferences, rankModels, restoredModelChoice, marketDefault, followDefault].map(fn => fn.toString()).join('\n\n')
  change('function parseModelPolicy(payload) {', helpers + '\n\nfunction parseModelPolicy(payload) {')
  change('    const reasoningRules = parseReasoningRules(payload)', `    if (payload?.schemaVersion === 1) {
      const preferences = parsePreferences(payload.preferences)
      if (preferences) runtime.preferences = preferences
    }
    const reasoningRules = parseReasoningRules(payload)`)
  change("  'mainModel',\n  'protocolByModel',", "  'mainModel',\n  'modelChoice',\n  'protocolByModel',")
  change('    mainModel: z.string().volatile(),', '    mainModel: z.string().volatile(),\n    modelChoice: z.string().volatile(),')
  change('      mainModel: TOKENSAPI.mainModel,\n      protocolByModel:', "      mainModel: TOKENSAPI.mainModel,\n      modelChoice: 'policy',\n      protocolByModel:")
  change('    mainModel: runtime.mainModel,\n    protocolByModel:', '    mainModel: runtime.mainModel,\n    modelChoice: runtime.modelChoice,\n    protocolByModel:')
  change('    mainModel: runtime.mainModel,\n    api,', '    mainModel: runtime.mainModel,\n    modelChoice: runtime.modelChoice,\n    api,')
  // Old profiles stored only a value. Preserve existing choices until the user opts back in.
  const restored = '        runtime.mainModel = hostDefaultTokensModel(scope.settings) || runtime.mainModel || TOKENSAPI.mainModel'
  change(restored, restored + `
        runtime.modelChoice = restoredModelChoice(saved, runtime.mainModel)`)
  change('  runtime.mainModel = normalizeModelId(saved.mainModel, TOKENSAPI.mainModel)',
    "  runtime.mainModel = normalizeModelId(saved.mainModel, TOKENSAPI.mainModel)\n  runtime.modelChoice = restoredModelChoice(saved, runtime.mainModel)")
  change('    model: runtime.mainModel,\n    protocolByModel:', '    model: runtime.mainModel,\n    modelChoice: runtime.modelChoice,\n    protocolByModel:')
  change('  runtime.mainModel = previous.model', '  runtime.mainModel = previous.model\n  runtime.modelChoice = previous.modelChoice')
  change('    const to = replacementModel(models, TOKENSAPI.mainModel, undefined, filter)', '    const to = marketDefault(runtime, models)')
  change('      patch.mainModel = change.to', "      patch.mainModel = change.to\n      runtime.modelChoice = patch.modelChoice = 'policy'")
  change("['contextWindow', 'maxTokens', 'reasoningEfforts', 'compat']", "['contextWindow', 'maxTokens', 'reasoningEfforts', 'defaultReasoning', 'compat']")
  change('  const visible = []\n  for (const model of models) {', `  const visible = []
  const efforts = new Map(runtime.preferences?.models.map(row => [row.id, row.defaultEffort]))
  for (const model of models) {`)
  change('      ...(reasoning === undefined ? {} : { reasoningEfforts: reasoning.reasoningEfforts }),',
    `      ...(reasoning === undefined ? {} : { reasoningEfforts: reasoning.reasoningEfforts }),
      ...(reasoning && efforts.get(model.id) ? { defaultReasoning: efforts.get(model.id) } : {}),`)
  // Route comparison in the upstream plugin normally ignores display order.
  change('  const byId = new Map(storedModels.map((entry) => [entry?.id, entry]))',
    `  if (desired.models.some((model, i) => storedModels[i]?.id !== model.id)) return false
  const byId = new Map(storedModels.map((entry) => [entry?.id, entry]))`)
  change('  const reasoningRulesBefore = reasoningRulesInForce(runtime)', '  const preferencesBefore = runtime.appliedPreferences\n  const reasoningRulesBefore = reasoningRulesInForce(runtime)')
  change('  const models = await validateManagedCredential(\n    apiKey, request, undefined, () => policy.then(() => catalogFilter(runtime)), runtime.baseURL,',
    '  const fresh = await validateManagedCredential(\n    apiKey, request, undefined, () => policy.then(() => catalogFilter(runtime)), runtime.baseURL,')
  change('  await policy\n  runtime.modelsFetchedAt', `  await policy
  const models = rankModels(fresh, runtime.preferences)
  runtime.modelsFetchedAt`)
  change('  if (runtime.models.length > 0 && JSON.stringify(runtime.models) === JSON.stringify(models)) {',
    '  if (JSON.stringify(preferencesBefore) === JSON.stringify(runtime.preferences) && runtime.models.length > 0 && JSON.stringify(runtime.models) === JSON.stringify(models)) {')
  change('  await replaceOfflineManagedModels(ctx, runtime.models)\n  await synchronizeMainModel(ctx, runtime.mainModel, runtime.models)',
    `  await replaceOfflineManagedModels(ctx, runtime.models)
  await followDefault(ctx, runtime, runtime.models)
  await synchronizeMainModel(ctx, runtime.mainModel, runtime.models)
  runtime.appliedPreferences = runtime.preferences`)
  change('  const models = await validateManagedCredential(apiKey, request, undefined, () =>\n    policy.then(() => catalogFilter(runtime)),\n  )',
    `  const fresh = await validateManagedCredential(apiKey, request, undefined, () =>
    policy.then(() => catalogFilter(runtime)),
  )
  const models = rankModels(fresh, runtime.preferences)`)
  change('  const previousSelection = { mainModel: runtime.mainModel, visionModel: runtime.visionModel }',
    '  const previousSelection = { mainModel: runtime.mainModel, modelChoice: runtime.modelChoice, visionModel: runtime.visionModel }')
  change('    runtime.mainModel = previousSelection.mainModel', '    runtime.mainModel = previousSelection.mainModel\n    runtime.modelChoice = previousSelection.modelChoice')
  change('    await replaceOfflineManagedModels(ctx, models)', '    await replaceOfflineManagedModels(ctx, models)\n    await followDefault(ctx, runtime, models)')

  change('  const models = await validateManagedCredential(apiKey, request, request.signal, catalogFilter(runtime), baseURL)',
    '  const models = rankModels(await validateManagedCredential(apiKey, request, request.signal, catalogFilter(runtime), baseURL), runtime.preferences)')
  change('  const mainModel = replacementModel(models, value.mainModel, undefined, filter)', `  const manual = (value.modelChoice ?? runtime.modelChoice) === 'manual' &&
    !!firstUsableModel(models, m => m.id === value.mainModel, filter)
  const mainModel = manual ? value.mainModel : marketDefault(runtime, models)`)
  change('    baseURL: runtime.baseURL, models: runtime.models, modelsFetchedAt: runtime.modelsFetchedAt,',
    '    modelChoice: runtime.modelChoice, baseURL: runtime.baseURL, models: runtime.models, modelsFetchedAt: runtime.modelsFetchedAt,')
  change('  const next = { baseURL, mainModel, visionModel,', "  const next = { baseURL, mainModel, visionModel, modelChoice: manual ? 'manual' : 'policy',")
  change("  const mainModel = normalizeModelId(value?.mainModel, '')", `  const mainModel = normalizeModelId(value?.mainModel, '')
  const choice = value.modelChoice === 'policy' && mainModel === marketDefault(runtime, runtime.models)
    ? 'policy' : value.modelChoice === 'manual' || mainModel !== runtime.mainModel ? 'manual' : runtime.modelChoice`)
  change('        baseURL,\n        mainModel,\n        protocolByModel:', '        baseURL,\n        mainModel,\n        modelChoice: choice,\n        protocolByModel:')
  change('  runtime.mainModel = mainModel\n  runtime.visionModel = visionModel', '  runtime.mainModel = mainModel\n  runtime.modelChoice = choice\n  runtime.visionModel = visionModel')
  change('    queueMainRoutePersist(ctx, model, runtime.models)', "    runtime.modelChoice = 'manual'\n    queueMainRoutePersist(ctx, model, runtime.models)")
  for (const indent of ['      ', '        ']) {
    const key = indent + 'mainModel: model,\n' + indent + 'protocolByModel: runtime.protocolByModel,'
    change(key, indent + "modelChoice: 'manual',\n" + key)
  }
  change('  runtime.mainModel = model\n  return modelManagerStatus(ctx, request)', "  runtime.mainModel = model\n  runtime.modelChoice = 'manual'\n  return modelManagerStatus(ctx, request)")
  change('    mainProvider: runtime.mainProvider,\n    activeMainModel:', '    policyModel: marketDefault(runtime, runtime.models),\n    mainProvider: runtime.mainProvider,\n    activeMainModel:')
  // The shared profile default is saved separately by agentDefaultModel. Explicit admin order wins over pinning.
  change('return pinModelFirst(models, runtime.mainModel).map', 'return (runtime.preferences?.models.some(row => row.priority) ? models : pinModelFirst(models, runtime.mainModel)).map')
  change('models: pinModelFirst(conversationModels, mainModel),', 'models: runtime.preferences?.models.some(row => row.priority) ? conversationModels : pinModelFirst(conversationModels, mainModel),')
  ui("        var pickerPair = react.useState('')", "        var choicePair = react.useState('')\n        var pickerPair = react.useState('')")
  ui('        var routingDirty =\n          keyChanged ||', "        var routingDirty =\n          (!!choicePair[0] && choicePair[0] !== state?.modelChoice) ||\n          keyChanged ||")
  ui('              endpointKey: keyChanged ? endpointKey.trim() : undefined,', '              modelChoice: choicePair[0] || undefined,\n              endpointKey: keyChanged ? endpointKey.trim() : undefined,')
  ui('              endpointDraft[1](null)', "              choicePair[1]('')\n              endpointDraft[1](null)")
  ui('                      mainPair[1](value)', "                      choicePair[1]('manual')\n                      mainPair[1](value)")
  ui('                  protocolRow(),', `                  state.policyModel ? h('label', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                    h('input', { type: 'checkbox', disabled: busy || endpointChanged,
                      checked: (choicePair[0] || state.modelChoice) === 'policy',
                      onChange: event => {
                        choicePair[1](event.target.checked ? 'policy' : 'manual')
                        if (!event.target.checked) return
                        mainPair[1](state.policyModel)
                        protocolPair[1](selectedModelProtocol(state, state.policyModel))
                        visionHandlingPair[1](selectedModelVisionSource(state, state.policyModel) === 'override'
                          ? selectedModelVisionMode(state, state.policyModel) : '')
                      } }),
                    (t.main === '主模型' ? '跟随后台默认模型' : 'Follow the default model') + ' (' + state.policyModel + ')') : null,
                  protocolRow(),`)
  return { host, client }
}
