import { replaceOnce, requireText } from '../../pipeline/anchors.mjs'

// 插入固定版本模型插件的宿主模块。只调整模型请求，不改变账号凭据的验证地址。
async function switchModelEndpoint(ctx, value, baseURL, request) {
  const runtime = managerRuntime(ctx)
  const status = await modelManagerStatus(ctx, request, { refreshModels: false })
  if (!status.authenticated) throw new ManagedCredentialError('unauthenticated', '请先登录 TokensAPI')
  const apiKey = resolvedCredentialValue(await ctx.credentials.resolve(TOKENSAPI.credentialRef))
  const models = await validateManagedCredential(apiKey, request, request.signal, catalogFilter(runtime), baseURL)
  // 保留目标目录仍提供的选择。旧协议、图片偏好不能直接套到另一个服务。
  const filter = catalogFilter(runtime)
  const mainModel = replacementModel(models, value.mainModel, undefined, filter)
  const visionModel = replacementModel(models, value.visionModel,
    model => managedModelRouteCapability(model).visionMode === 'native', filter)
  if (!mainModel || !visionModel) throw new ManagedCredentialError('invalid_model', '目标接口缺少可用的对话或视觉模型')
  const previous = {
    baseURL: runtime.baseURL, models: runtime.models, modelsFetchedAt: runtime.modelsFetchedAt,
    protocolByModel: runtime.protocolByModel, visionModeByModel: runtime.visionModeByModel,
    mainModel: runtime.mainModel, visionModel: runtime.visionModel,
  }
  const next = { baseURL, mainModel, visionModel, protocolByModel: {}, visionModeByModel: {} }
  Object.assign(runtime, next, { models, modelsFetchedAt: Date.now() })
  try {
    await synchronizeMainModel(ctx, mainModel, models)
    await runtime.settings?.update?.(TOKENSAPI.settingsNamespace, next)
  } catch (error) {
    Object.assign(runtime, previous)
    await synchronizeMainModel(ctx, previous.mainModel, previous.models)
    throw error
  }
  runtime.evidenceCache?.clear()
  runtime.modelNotice = null
  return modelManagerStatus(ctx, request, { refreshModels: false })
}

export function routeModelRequests({ host, client }) {
  for (const anchor of ['TOKENSAPI_BASE_URL: managerRuntime(ctx).baseURL',
    'isClaudeRoute ? await ensureClaudeProxy(ctx) : runtime.baseURL',
    'anthropicUpstreamRoot(runtime.baseURL)', 'managedProtocolProbeTarget(baseURL ?? runtime.baseURL']) {
    requireText(host, anchor)
  }
  const change = (from, to) => { host = replaceOnce(host, from, to) }
  change('Validate sign-in against the immutable official TokensAPI endpoint.',
    'Sign-in uses the official endpoint. Catalogue reads use the selected model endpoint.')
  change('signal, filter = {}) {\n  // A function filter', 'signal, filter = {}, baseURL = TOKENSAPI.baseURL) {\n  // A function filter')
  change('${TOKENSAPI.baseURL}/models', '${baseURL}/models')
  change('  if (!runtime.catalogRefresh) {', '  if (runtime.endpointSwitch) return runtime.endpointSwitch\n  if (!runtime.catalogRefresh) {')
  const catalog = `  const models = await validateManagedCredential(apiKey, request, undefined, () =>
    policy.then(() => catalogFilter(runtime)),
  )`
  change(catalog + '\n  runtime.modelsFetchedAt = Date.now()', `  const models = await validateManagedCredential(
    apiKey, request, undefined, () => policy.then(() => catalogFilter(runtime)), runtime.baseURL,
  )
  runtime.modelsFetchedAt = Date.now()`)
  // 登录站点仅验证 Key。使用自定义模型接口时不得用登录站点的模型替换现有目录。
  const persistKey = `  await ctx.credentials.set(TOKENSAPI.credentialRef, apiKey)
  await ctx.credentials.set(TOKENSAPI.verificationRef, managedCredentialFingerprint(apiKey))
  runtime.rejectedFingerprint = undefined
  return modelManagerStatus(ctx, request)`
  change(persistKey, '  return persistManagedKey(ctx, runtime, apiKey, request)\n}\n\nasync function persistManagedKey(ctx, runtime, apiKey, request) {\n' + persistKey)
  change(catalog + '\n  const previousModels = runtime.models', catalog + `
  if (runtime.baseURL !== TOKENSAPI.baseURL) {
    runtime.modelsFetchedAt = 0
    runtime.evidenceCache?.clear()
    return persistManagedKey(ctx, runtime, apiKey, request)
  }
  const previousModels = runtime.models`)
  change("if (error?.code === 'invalid_key') {\n        runtime.rejectedFingerprint",
    "if (error?.code === 'invalid_key' && runtime.baseURL === TOKENSAPI.baseURL) {\n        runtime.rejectedFingerprint")
  const entry = 'async function setManagedModels(ctx, value, request = globalThis.fetch) {'
  change(entry, `${switchModelEndpoint.toString()}

${entry}
  const manager = managerRuntime(ctx)
  await manager.settingsReady
  if (manager.endpointSwitch) throw new ManagedCredentialError('busy', '正在切换模型接口')
  if (Object.hasOwn(value ?? {}, 'baseURL')) {
    const endpoint = normalizeManagedBaseURL(value.baseURL)
    if (endpoint !== manager.baseURL) {
      // 等待旧目录写入结束，避免网络慢的旧响应覆盖新模型。
      manager.endpointSwitch = Promise.resolve(manager.catalogRefresh).catch(() => {})
        .then(() => switchModelEndpoint(ctx, value, endpoint, request))
      try { return await manager.endpointSwitch } finally { manager.endpointSwitch = null }
    }
  }`)
  client = replaceOnce(client, '        var saveModelsDisabled =',
    "        var endpointChanged = baseURL.trim() !== (state?.baseURL || '')\n        var saveModelsDisabled =")
  client = replaceOnce(client, "          !protocol ||\n          draftVisionMode === 'unknown' ||\n          !state?.modelsAvailable ||",
    "          (!endpointChanged && (!protocol || draftVisionMode === 'unknown' || !state?.modelsAvailable)) ||")
  client = replaceOnce(client, `            !mainModel ||
            !protocol ||
            !visionModel ||
            draftVisionMode === 'unknown' ||
            busy ||
            !state?.modelsAvailable`, `            busy ||
            (!endpointChanged && (!mainModel || !protocol || !visionModel || draftVisionMode === 'unknown' || !state?.modelsAvailable))`)
  return { host, client }
}
