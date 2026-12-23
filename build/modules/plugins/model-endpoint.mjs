import { applyPreferences } from './model-preferences.mjs'
import { bindModelActivation } from './session-activation.mjs'
import { replaceOnce, requireText } from '../../pipeline/anchors.mjs'

// 插入固定版本模型插件的宿主模块。只调整模型请求，不改变账号凭据的验证地址。
function endpointRef(baseURL) {
  return 'TOKENS_MODEL_' + createHash('sha256').update(baseURL).digest('hex').toUpperCase()
}

async function modelCredential(ctx, baseURL) {
  const ref = endpointRef(baseURL)
  const key = resolvedCredentialValue(await ctx.credentials.resolve(ref))
  if (key) return { ref, key }
  return { ref: TOKENSAPI.credentialRef, key: resolvedCredentialValue(await ctx.credentials.resolve(TOKENSAPI.credentialRef)) }
}

async function switchModelEndpoint(ctx, value, baseURL, request) {
  const runtime = managerRuntime(ctx)
  const status = await modelManagerStatus(ctx, request, { refreshModels: false })
  if (!status.authenticated) throw new ManagedCredentialError('unauthenticated', '请先登录 TokensAPI')
  const prior = await modelCredential(ctx, baseURL)
  // 省略字段保留该地址的选择，显式清空才恢复跟随账号。
  const reset = value.endpointKey === ''
  const replacement = reset || !Object.hasOwn(value, 'endpointKey') ? '' : normalizeManagedCredential(value.endpointKey)
  const apiKey = reset ? resolvedCredentialValue(await ctx.credentials.resolve(TOKENSAPI.credentialRef)) : replacement || prior.key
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
  const sameEndpoint = previous.baseURL === baseURL
  const next = { baseURL, mainModel, visionModel,
    protocolByModel: sameEndpoint ? previous.protocolByModel : {},
    visionModeByModel: sameEndpoint ? previous.visionModeByModel : {} }
  // 先验证目录，再写入凭据服务。设置和路由只包含引用。
  const custom = prior.ref !== TOKENSAPI.credentialRef
  const rotate = reset ? custom : !!replacement && (!custom || replacement !== prior.key)
  if (rotate && reset) await ctx.credentials.unset(prior.ref)
  else if (rotate) await ctx.credentials.set(endpointRef(baseURL), replacement)
  Object.assign(runtime, next, { models, modelsFetchedAt: Date.now() })
  try {
    if (previous.baseURL !== baseURL) await closeClaudeProxy(ctx)
    await synchronizeMainModel(ctx, mainModel, models)
    await runtime.settings?.update?.(TOKENSAPI.settingsNamespace, next)
  } catch (error) {
    Object.assign(runtime, previous)
    if (rotate) {
      if (prior.ref === TOKENSAPI.credentialRef) await ctx.credentials.unset(endpointRef(baseURL))
      else await ctx.credentials.set(prior.ref, prior.key)
    }
    if (previous.baseURL !== baseURL) await closeClaudeProxy(ctx)
    await synchronizeMainModel(ctx, previous.mainModel, previous.models)
    throw error
  }
  runtime.evidenceCache?.clear()
  runtime.modelNotice = null
  return modelManagerStatus(ctx, request, { refreshModels: false })
}

// 仅在启动时账号会话验证成功后同步，复用登录插件的归属检查，不自动创建新 Key。
// Windows 子模块检出可能混用 CRLF 和 LF，仅在组装副本中统一多行锚点的换行。
export function syncLoginKey(login) {
  login = login.replaceAll('\r\n', '\n')
  const beforeUser = '  if (self.body?.success === true) {\n    runtime.user = {'
  login = replaceOnce(login, beforeUser, `  if (self.body?.success === true) {
    try {
      await ensureApiKey(ctx, { ...settings, autoCreateApiKey: false }, { accessToken, userId })
    } catch {
      console.warn('[tokens-login] account key sync unavailable, keeping stored credentials')
    }
    if (resolvedValue(await ctx.credentials.resolve(TOKENS_LOGIN.accessTokenRef)) !== accessToken) {
      return runtime.user !== null
    }
    runtime.user = {`)
  const ensure = 'async function ensureApiKey(ctx, settings, auth, force = false) {'
  login = replaceOnce(login, ensure, ensure + '\n  const previous = resolvedValue(await ctx.credentials.resolve(TOKENS_LOGIN.apiKeyRef))')
  const validate = '  const fullKey = await fetchFullKey(settings, auth, target.id)\n  await validateApiKey(settings.site, fullKey)'
  login = replaceOnce(login, validate, `${validate}
  const current = await storedSession(ctx)
  if (current.accessToken !== auth.accessToken || current.userId !== auth.userId ||
      resolvedValue(await ctx.credentials.resolve(TOKENS_LOGIN.apiKeyRef)) !== previous) return`)
  login = replaceOnce(login, '  const [token, id, key] = await Promise.all([\n    ctx.credentials.resolve(TOKENS_LOGIN.accessTokenRef),\n    ctx.credentials.resolve(TOKENS_LOGIN.userIdRef),\n    ctx.credentials.resolve(TOKENS_LOGIN.apiKeyRef),',
    '  const [token, id] = await Promise.all([\n    ctx.credentials.resolve(TOKENS_LOGIN.accessTokenRef),\n    ctx.credentials.resolve(TOKENS_LOGIN.userIdRef),')
  return replaceOnce(login, '    apiKeyMasked: maskApiKey(resolvedValue(key)),',
    '    apiKeyMasked: maskApiKey(resolvedValue(await ctx.credentials.resolve(TOKENS_LOGIN.apiKeyRef))),')
}

export function routeModelRequests({ host, client }) {
  host = host.replaceAll('\r\n', '\n')
  client = client.replaceAll('\r\n', '\n')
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
  // 新地址的错误只交给发起切换的请求。并发刷新在回退后重新读取原目录，
  // 避免把目标接口的 401 记在仍然有效的登录凭据上。
  change('  if (!runtime.catalogRefresh) {', `  if (runtime.endpointSwitch) {
    return runtime.endpointSwitch.catch(() => refreshManagedCatalog(ctx, request))
  }
  if (!runtime.catalogRefresh) {`)
  change("    if (!watched.has(ref)) return", `    if (!watched.has(ref)) return
    runtime.modelsFetchedAt = 0
    runtime.evidenceCache?.clear()`)
  const catalog = `  const models = await validateManagedCredential(apiKey, request, undefined, () =>
    policy.then(() => catalogFilter(runtime)),
  )`
  // 刷新目录的那处调用（文件里的第一处）：后面紧跟的代码随插件版本变化（思考规则版本先 await policy
  // 再记时间），所以只按调用本身定位；第二处（后接 previousModels）下面另有锚点。
  const refresh = host.indexOf(catalog)
  if (refresh < 0 || refresh === host.indexOf(catalog + '\n  const previousModels')) {
    throw new Error(`上游内容：找不到刷新目录的调用："${catalog.split('\n')[0]}"`)
  }
  host = host.slice(0, refresh) + `  const models = await validateManagedCredential(
    apiKey, request, undefined, () => policy.then(() => catalogFilter(runtime)), runtime.baseURL,
  )` + host.slice(refresh + catalog.length)
  // 登录站点仅验证 Key。使用自定义模型接口时不得用登录站点的模型替换现有目录。
  const persistKey = `  await ctx.credentials.set(TOKENSAPI.credentialRef, apiKey)
  await ctx.credentials.set(TOKENSAPI.verificationRef, managedCredentialFingerprint(apiKey))
  runtime.rejectedFingerprint = undefined
  return modelManagerStatus(ctx, request)`
  change(persistKey, '  return persistManagedKey(ctx, runtime, apiKey, request)\n}\n\nasync function persistManagedKey(ctx, runtime, apiKey, request) {\n' + persistKey)
  change(catalog + '\n  const previousModels = runtime.models', catalog + `
  if (runtime.baseURL !== TOKENSAPI.baseURL || (await modelCredential(ctx, runtime.baseURL)).ref !== TOKENSAPI.credentialRef) {
    runtime.modelsFetchedAt = 0
    runtime.evidenceCache?.clear()
    return persistManagedKey(ctx, runtime, apiKey, request)
  }
  const previousModels = runtime.models`)
  change("if (error?.code === 'invalid_key') {\n        runtime.rejectedFingerprint",
    "if (error?.code === 'invalid_key' && runtime.baseURL === TOKENSAPI.baseURL && (await modelCredential(ctx, runtime.baseURL)).ref === TOKENSAPI.credentialRef) {\n        runtime.rejectedFingerprint")
  const entry = 'async function setManagedModels(ctx, value, request = globalThis.fetch) {'
  change('  const credential = await ctx.credentials.resolve(TOKENSAPI.credentialRef)\n  const apiKey = resolvedCredentialValue(credential).trim()',
    '  baseURL ??= runtime.baseURL\n  const { key: apiKey } = await modelCredential(ctx, baseURL)')
  change('    TOKENSAPI_API_KEY: apiKey,\n    TOKENSAPI_BASE_URL: managerRuntime(ctx).baseURL,',
    '    TOKENSAPI_API_KEY: (await modelCredential(ctx, endpoint)).key,\n    TOKENSAPI_BASE_URL: endpoint,')
  change("  return run(process.execPath, args, signal, {\n    TOKENS_MODEL_MANAGER:",
    "  const endpoint = managerRuntime(ctx).baseURL\n  return run(process.execPath, args, signal, {\n    TOKENS_MODEL_MANAGER:")
  change('apiKeyEnv: TOKENSAPI.credentialRef,', 'apiKeyEnv: (await modelCredential(ctx, runtime.baseURL)).ref,')
  change('    void handleClaudeProxyRequest(runtime, req, res, request)', '    void handleClaudeProxyRequest(proxyRoute, req, res, request)')
  change('  const server = createServer((req, res) => {\n    void handleClaudeProxyRequest',
    '  const proxyRoute = { baseURL: runtime.baseURL }\n  const server = createServer((req, res) => {\n    void handleClaudeProxyRequest')
  // 模型策略仍向市场请求，不能携带独立接口的凭据。两行之间可能隔着别的语句（思考规则版本插了
  // reasoningRulesBefore），所以分两步改：先改读 Key 的那行，再改紧随其后的第一个 policy 行。
  change('  const apiKey = resolvedCredentialValue(await ctx.credentials.resolve(TOKENSAPI.credentialRef))\n',
    `  const loginKey = resolvedCredentialValue(await ctx.credentials.resolve(TOKENSAPI.credentialRef))
  const { key: apiKey } = await modelCredential(ctx, runtime.baseURL)\n`)
  const policyLine = '  const policy = refreshModelPolicy(runtime, apiKey, request)'
  const keyLine = host.indexOf('  const { key: apiKey } = await modelCredential(ctx, runtime.baseURL)\n')
  const policyAt = host.indexOf(policyLine, keyLine)
  if (policyAt < 0 || policyAt - keyLine > 300) throw new Error(`上游内容：读 Key 后找不到 "${policyLine.trim()}"`)
  host = host.slice(0, policyAt) + '  const policy = refreshModelPolicy(runtime, loginKey, request)' + host.slice(policyAt + policyLine.length)
  change('    baseURL: runtime.baseURL,\n    official: {',
    `    baseURL: runtime.baseURL,
    endpointKeyConfigured: (await ctx.credentials.describe(endpointRef(runtime.baseURL))).configured === true,
    official: {`)
  change(entry, `${endpointRef.toString()}

${modelCredential.toString()}

${switchModelEndpoint.toString()}

${entry}
  const manager = managerRuntime(ctx)
  await manager.settingsReady
  if (manager.endpointSwitch) throw new ManagedCredentialError('busy', '正在切换模型接口')
  if (Object.hasOwn(value ?? {}, 'baseURL')) {
    const endpoint = normalizeManagedBaseURL(value.baseURL)
    if (endpoint !== manager.baseURL || Object.hasOwn(value, 'endpointKey')) {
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
  const ui = (from, to) => { client = replaceOnce(client, from, to) }
  ui("        saveModels: '保存接口和模型',", `        endpointKey: '自定义 Key',
        endpointHint: '默认向该地址发送当前账号的登录 Key。已保存的自定义 Key 会优先使用。',
        endpointStored: '已保存自定义 Key，启动时会保留。',
        endpointReset: '清空并恢复默认',
        endpointDefault: '保存后将向该地址发送当前账号的登录 Key。',
        endpointEdited: '保存后仅此地址使用新 Key，不影响登录。',
        loginKey: '登录 Key',
        saveModels: '保存接口和模型',`)
  ui("        saveModels: 'Save endpoint and models',", `        endpointKey: 'Custom key',
        endpointHint: 'Your login key will be sent to this address unless a custom key is saved.',
        endpointStored: 'Custom key saved. It will be kept on restart.',
        endpointReset: 'Clear and use default',
        endpointDefault: 'Saving will send your current login key to this address.',
        endpointEdited: 'Saving changes the key for this address only.',
        loginKey: 'Login key',
        saveModels: 'Save endpoint and models',`)
  ui("        var basePair = react.useState('')", `        var endpointDraft = react.useState(null)
        var basePair = react.useState('')`)
  ui('        var routingDirty =', `        var hasCustomKey = state?.endpointKeyConfigured && state.baseURL === baseURL
        var editedKey = endpointDraft[0]?.url === baseURL
        var endpointKey = editedKey ? endpointDraft[0].key : ''
        var keyChanged = editedKey && (!!endpointKey.trim() || hasCustomKey)
        var routingDirty =
          keyChanged ||`)
  ui("var endpointChanged = baseURL.trim()", "var endpointChanged = keyChanged || baseURL.trim()")
  ui('              baseURL: baseURL,', '              baseURL: baseURL,\n              endpointKey: keyChanged ? endpointKey.trim() : undefined,')
  ui('          var updateValue = setValue || basePair[1]', `          var updateValue = setValue || ((url) => {
            endpointDraft[1](null)
            basePair[1](url)
          })`)
  ui('                  endpointRow(),', `                  endpointRow(),
                  state && baseURL.trim() ? h('div', {
                    style: { display: 'grid', gridTemplateColumns: '120px 1fr', gap: 12, padding: '8px 0' },
                  }, t.endpointKey, h('div', null,
                    h('input', {
                      type: 'password', autoComplete: 'new-password', spellCheck: false,
                      disabled: busy, value: endpointKey, 'aria-label': t.endpointKey,
                      placeholder: hasCustomKey && !editedKey ? t.maskedKey : '',
                      onChange: (event) => endpointDraft[1]({ url: baseURL, key: event.target.value }),
                      style: { width: '100%', boxSizing: 'border-box', minHeight: 44, padding: '9px 12px',
                        borderRadius: 10, border: '1px solid var(--dsw-alias-border-l2, #ddd)',
                        background: 'var(--dsw-alias-background-layer-1, transparent)', color: 'inherit' },
                    }),
                    h('small', null, keyChanged ? (endpointKey.trim() ? t.endpointEdited : t.endpointDefault)
                      : hasCustomKey ? t.endpointStored : t.endpointHint),
                    hasCustomKey && (!editedKey || endpointKey.trim()) ? h('button', {
                      type: 'button', disabled: busy, style: { marginLeft: 8 },
                      onClick: () => endpointDraft[1]({ url: baseURL, key: '' }),
                    }, t.endpointReset) : null,
                  )) : null,`)
  // 已登录时只显示模型 Key 编辑器，避免误写账号凭据。保留未认证时的手动登录入口。
  const loginForm = "          !officialPanel\n            ? h(\n                'form',\n                {\n                  onSubmit: save,"
  ui(loginForm, loginForm.replace('!officialPanel', '!officialPanel && state && !state.authenticated'))
  ui("                  h('strong', null, t.key),", "                  h('strong', null, t.loginKey),")
  const saved = '              var selection = activeSelectionFromStatus(body)\n' +
    '              return Promise.resolve(synchronizeMainSelection(selection.model, selection.provider))\n' +
    '                .then(() => notePair[1](t.modelsSaved))'
  ui(saved, '              endpointDraft[1](null)\n' + saved)
  // 同一模型的能力会随线路或后台配置变化。目录复用也要比较默认档和每档的显示信息。
  ui('models.every((model, i) => model?.id === otherModels[i]?.id && model?.name === otherModels[i]?.name)',
    `models.every((model, i) => model?.id === otherModels[i]?.id && model?.name === otherModels[i]?.name &&
            JSON.stringify(model?.reasoning) === JSON.stringify(otherModels[i]?.reasoning))`)
  return applyPreferences(host, bindModelActivation(client))
}
