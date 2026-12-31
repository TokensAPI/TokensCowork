import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { root } from '../../pipeline/paths.mjs'
import { restoredModelChoice } from './model-preferences.mjs'
import { routeModelRequests, syncLoginKey } from './model-endpoint.mjs'
import overlays from './overlays.mjs'

function assembleModelManager() {
  const read = name => readFileSync(join(root, name), 'utf8')
  const manager = name => read('plugins/tokens_DshModelManager_code/' + name)
  const overlay = overlays.find(item => item.id === 'plugins.model-endpoint')
  return overlay.apply({
    host: manager('dsh/index.js'), client: manager('dsh/client.js'),
    bootstrap: manager('cordis.patch.yml'),
    adapter: read('deepseek-harness/' + overlay.files.adapter),
    login: read('plugins/tokens_DshLogin_code/dsh/index.js'),
  })
}

test('model and login overlays produce identical output for LF, CRLF and mixed checkouts', () => {
  const read = (plugin, name) => readFileSync(join(root, 'plugins', plugin, 'dsh', name), 'utf8')
  const host = read('tokens_DshModelManager_code', 'index.js')
  const client = read('tokens_DshModelManager_code', 'client.js')
  const login = read('tokens_DshLogin_code', 'index.js')
  const lf = text => text.replaceAll('\r\n', '\n')
  const crlf = text => lf(text).replaceAll('\n', '\r\n')
  const expected = routeModelRequests({ host: lf(host), client: lf(client) })
  for (const input of [{ host, client }, { host: crlf(host), client: crlf(client) },
    { host: lf(host), client: crlf(client) }]) {
    assert.deepEqual(routeModelRequests(input), expected)
  }
  assert.equal(syncLoginKey(crlf(login)), syncLoginKey(lf(login)))
  assert.equal(syncLoginKey(login), syncLoginKey(lf(login)))
})

test('same-name model refresh replaces stale reasoning choices and keeps unchanged groups', () => {
  const read = file => readFileSync(join(root, 'plugins/tokens_DshModelManager_code/dsh', file), 'utf8')
  const { client } = routeModelRequests({ host: read('index.js'), client: read('client.js') })
  const source = client.slice(client.indexOf('    function sameDisplayCatalog('), client.indexOf('    // directory.select is wrapped below'))
  const same = new Function(source + '\nreturn sameDisplayCatalog')()
  const catalog = reasoning => [{ id: 'tokensapi', models: [{ id: 'auto', name: 'auto', reasoning }] }]
  const low = { defaultEffort: 'low', efforts: [{ id: 'low', name: 'Low' }] }
  assert.ok(same(catalog(low), catalog(structuredClone(low))))
  for (const next of [undefined, { ...low, defaultEffort: 'high' }, { ...low, efforts: [{ id: 'max', name: 'Max' }] }]) {
    assert.equal(same(catalog(low), catalog(next)), false)
    assert.equal(same(catalog(next), catalog(low)), false)
  }
})

async function loadManager(t, storedKeys) {
  const dir = mkdtempSync(join(tmpdir(), 'tc-endpoint-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const plugin = join(root, 'plugins/tokens_DshModelManager_code/dsh')
  const { host, client } = assembleModelManager()
  assert.match(client, /endpointChanged/)
  assert.ok(client.includes('endpointKey: keyChanged ? endpointKey.trim() : undefined'))
  assert.ok(client.includes('清空并恢复默认'))
  assert.doesNotThrow(() => new Function(client))
  for (const name of ['modelCapabilities.js', 'spawnHidden.js', 'vision-schema.json']) copyFileSync(join(plugin, name), join(dir, name))
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'index.js'), host + '\nexport { managerRuntime, restoreManagerSettings, replaceOfflineFallbackModel }')
  const { __modelManager: api, managerRuntime, restoreManagerSettings, TOKENSAPI, replaceOfflineFallbackModel } = await import(pathToFileURL(join(dir, 'index.js')))
  const keys = storedKeys ?? new Map([[TOKENSAPI.credentialRef, 'fixture'],
    [TOKENSAPI.verificationRef, api.managedCredentialFingerprint('fixture')]])
  const ctx = { credentials: {
    set: async (ref, value) => keys.set(ref, value),
    unset: async ref => keys.delete(ref),
    describe: async ref => ({ configured: keys.has(ref) }),
    resolve: async ref => keys.has(ref) ? { value: keys.get(ref) } : undefined,
  } }
  return { ctx, keys, api, TOKENSAPI, state: managerRuntime(ctx), restoreManagerSettings, replaceOfflineFallbackModel }
}

test('catalogue refresh resizes the same model independently of output and restores the 256K fallback', async t => {
  const { bootstrap } = assembleModelManager()
  assert.doesNotMatch(bootstrap, /agent-default-model|llm-pi-ai|deepseek-v4\.1-flash/)
  assert.match(bootstrap, /- id: tokens-model-manager/)
  assert.doesNotMatch(bootstrap, /(?:defaultMaxTokens|maxTokens|contextWindow):/)
  const { api, ctx, state } = await loadManager(t)
  state.declareOutputLimits = true
  const id = 'deepseek-v4.1-flash'
  let route = { defaultContextWindow: 1000000, defaultMaxTokens: 32768, models: [{ id, maxTokens: 32768 }] }
  state.settings = {
    get: ns => ns === 'llm-pi-ai' ? { providers: { tokensapi: route } } : undefined,
    update: async (ns, patch) => {
      if (ns === 'llm-pi-ai') route = { ...route, ...patch.providers.tokensapi }
    },
  }
  let metadata = { context_length: 1048576 }
  const request = async url => String(url).endsWith('/models') ? Response.json({ data: [
    { id, ...metadata }, { id: 'auto' }, { id: 'future-chat', max_output_tokens: 98304 },
    { id: 'small-model', max_tokens: 8192 }, { id: 'deepseek-v4-flash' },
  ] }) : new Response('', { status: 503 })
  const refresh = () => api.modelManagerStatus(ctx, request, { forceModels: true })
  const model = name => route.models.find(m => m.id === name)
  await refresh()
  assert.equal(route.defaultMaxTokens, 128000)
  const windowFor = name => model(name).contextWindow ?? route.defaultContextWindow
  assert.equal(route.defaultContextWindow, 262144)
  assert.equal(windowFor('auto'), 262144)
  assert.equal(windowFor('future-chat'), 262144)
  assert.equal(model(id).contextWindow, 1048576)
  assert.ok(!('maxTokens' in model(id)))
  assert.ok(!('maxTokens' in model('auto')))
  assert.equal(model('future-chat').maxTokens, 98304)
  assert.equal(model('small-model').maxTokens, 8192)
  assert.equal(model('deepseek-v4-flash').maxTokens, undefined)
  assert.equal(model('deepseek-v4-flash').contextWindow, undefined)
  metadata = { context_length: 65536 }
  await refresh()
  assert.equal(windowFor(id), 65536)
  assert.equal(model(id).maxTokens, undefined)
  metadata = { max_output_tokens: 65536, max_tokens: 32768 }
  await refresh()
  assert.equal(model(id).maxTokens, 65536)
  assert.equal(model(id).contextWindow, undefined)
  assert.equal(windowFor(id), 262144)
  metadata = { context_length: 262144 }
  await refresh()
  assert.ok(!('maxTokens' in model(id)))
  assert.equal(model(id).contextWindow, 262144)
  await api.setManagedModels(ctx, { baseURL: 'https://example.invalid/v1' }, request)
  assert.equal(windowFor('deepseek-v4-flash'), 262144)
  assert.ok(!('maxTokens' in model('deepseek-v4-flash')))
})

test('fallback models take independent capacity fields from the selected interface', async t => {
  const { api, ctx, state, replaceOfflineFallbackModel } = await loadManager(t)
  const models = await api.parseFallbackModels(Response.json({ data: [
    { id: 'deepseek-flash', limit: { context: 200000, output: 8192 } },
    { id: 'deepseek-v4-pro' }, { id: 'future', inputTokenLimit: 500000, outputTokenLimit: 96000 },
  ] }))
  state.activeChannel = 'official'
  state.fallbackModel = 'deepseek-v4-pro'
  let route
  state.settings = { update: async (_, patch) => { [route] = Object.values(patch.providers) } }
  for (const endpoint of ['https://api.deepseek.com/v1', 'https://other.invalid/v1']) {
    state.fallbackBaseURL = endpoint
    assert.deepEqual(await replaceOfflineFallbackModel(ctx, models), [])
    assert.equal(route.defaultContextWindow, 262144)
    assert.equal(route.models.find(m => m.id === 'future').contextWindow, 500000)
    assert.equal(route.models[0].contextWindow, undefined)
    await replaceOfflineFallbackModel(ctx, [{ id: state.fallbackModel, contextWindow: 131072 }])
    assert.equal(route.models[0].contextWindow, 131072)
    const entry = id => api.fallbackRouteModel(models.find(m => m.id === id), endpoint, true)
    assert.equal(entry('deepseek-flash').contextWindow, 200000)
    assert.equal(entry('deepseek-flash').maxTokens, 8192)
    assert.equal(entry('deepseek-v4-pro').contextWindow, undefined)
    assert.equal(entry('deepseek-v4-pro').maxTokens, undefined)
    assert.equal(entry('future').contextWindow, 500000)
    assert.equal(entry('future').maxTokens, 96000)
  }
})

test('output limits follow official discovery fields and reject invalid capacities', async t => {
  const { api } = await loadManager(t)
  for (const fields of [
    { maxOutputTokens: 40000 }, { max_output_tokens: 40000 }, { maxTokens: 40000 }, { max_tokens: 40000 },
    { limit: { output: 40000 } }, { top_provider: { max_completion_tokens: 40000 } },
    { max_completion_tokens: 40000 }, { outputTokenLimit: 40000 },
  ]) assert.equal(api.managedModelMaxTokens(fields), 40000)
  for (const max_tokens of [0, -1, 0.5, null, '40000', Infinity, 16000001]) {
    assert.equal(api.managedModelMaxTokens({ max_tokens, context_length: 1048576 }), undefined)
  }
})

test('changing the model endpoint replaces the catalog without changing login', async t => {
  const { ctx, api, state, TOKENSAPI } = await loadManager(t)
  let route
  state.settings = { update: async (ns, patch) => {
    if (ns === 'llm-pi-ai') route = patch.providers.tokensapi
  } }
  const urls = []
  const baseURL = 'https://dev.tokensapi.ai/v1'
  const request = async url => {
    urls.push(String(url))
    return new Response(JSON.stringify({ data: [{ id: 'auto' }] }))
  }
  state.evidenceCache = new Map([['attachment', 'previous endpoint']])
  const result = await api.setManagedModels(ctx, { baseURL: baseURL + '/', mainModel: 'old', visionModel: 'old' }, request)
  assert.deepEqual(urls, [baseURL + '/models'])
  assert.equal(state.evidenceCache.size, 0)
  assert.equal(result.mainModel, 'auto')
  assert.equal(result.visionModel, 'auto')
  assert.equal(route.baseURL, baseURL)
  assert.deepEqual(route.models[0].input, ['text', 'image'])
  const vision = await api.runManagedVision(ctx, ['-e',
    'console.log(process.env.TOKENSAPI_BASE_URL, process.env.TOKENSAPI_VISION_MODEL)'])
  assert.equal(vision.code, 0)
  assert.equal(vision.stdout.trim(), baseURL + ' auto')
  await api.probeManagedProtocol(ctx, 'auto', 'openai-completions', async (url, options) => {
    assert.equal(String(url), baseURL + '/chat/completions')
    assert.equal(JSON.parse(options.body).model, 'auto')
    return new Response('data: [DONE]')
  })
  const refreshUrls = []
  await api.modelManagerStatus(ctx, async url => {
    refreshUrls.push(String(url))
    if (String(url).endsWith('/model-policy')) return new Response('', { status: 503 })
    return request(url)
  }, { forceModels: true })
  assert.ok(refreshUrls.includes(baseURL + '/models'))
  assert.ok(!refreshUrls.includes(TOKENSAPI.baseURL + '/models'))
  const denied = async () => new Response('', { status: 401 })
  await assert.rejects(api.setManagedModels(ctx, { baseURL: 'https://other.invalid/v1' }, denied))
  assert.equal(state.baseURL, baseURL)
  assert.equal(state.mainModel, 'auto')
  const refreshed = await api.modelManagerStatus(ctx, denied, { forceModels: true })
  assert.equal(refreshed.authenticated, true)
  assert.equal(refreshed.baseURL, baseURL)
  const catalogs = []
  const verified = await api.setManagedCredential(ctx, 'fixture', async url => {
    if (String(url).endsWith('/model-policy')) return new Response('', { status: 503 })
    catalogs.push(url)
    const id = url === baseURL + '/models' ? 'auto' : 'login-only'
    return Response.json({ data: [{ id }] })
  })
  assert.deepEqual(catalogs, [TOKENSAPI.baseURL + '/models', baseURL + '/models'])
  assert.equal(verified.mainModel, 'auto')
  assert.ok(!verified.models.some(model => model.id === 'login-only'))
  assert.equal(route.baseURL, baseURL)
  await api.validateManagedCredential('fixture', request)
  assert.equal(urls.at(-1), 'https://tokensapi.ai/v1/models')
})

test('endpoint credentials are isolated across catalogs, chat, probes, vision and login', async t => {
  const { ctx, api, state, keys, TOKENSAPI } = await loadManager(t)
  const dev = 'https://dev.tokensapi.ai/v1'
  const other = dev + '/alternate'
  let route
  let rejectWrite = false
  const settings = []
  state.settings = { update: async (ns, patch) => {
    if (ns === 'llm-pi-ai') route = patch.providers.tokensapi
    else if (rejectWrite) throw Error('write failed')
    settings.push(patch)
  } }
  const seen = []
  const request = async (url, options) => {
    seen.push([String(url), options.headers.authorization])
    if (String(url).endsWith('/model-policy')) return new Response('', { status: 503 })
    return Response.json({ data: [{ id: 'auto' }] })
  }
  async function select(baseURL, endpointKey, expected) {
    const result = await api.setManagedModels(ctx, endpointKey === undefined ? { baseURL } : { baseURL, endpointKey }, request)
    assert.equal(result.authenticated, true)
    assert.equal(result.endpointKeyConfigured, expected !== 'fixture')
    assert.equal(keys.get(route.apiKeyEnv), expected)
    assert.equal(route.baseURL, result.baseURL)
    assert.deepEqual(seen.at(-1), [result.baseURL + '/models', 'Bearer ' + expected])
    assert.equal(keys.get(TOKENSAPI.credentialRef), 'fixture')
    assert.equal(keys.get(TOKENSAPI.verificationRef), api.managedCredentialFingerprint('fixture'))
    assert.doesNotMatch(JSON.stringify([result, settings]), /dev-secret|other-secret/)
  }
  await select(dev + '/', 'dev-secret', 'dev-secret')
  const vision = await api.runManagedVision(ctx, ['-e',
    'process.exit(process.env.TOKENSAPI_API_KEY === "dev-secret" ? 0 : 1)'])
  assert.equal(vision.code, 0)
  await api.probeManagedProtocol(ctx, 'auto', 'openai-completions', async (url, options) => {
    assert.equal(options.headers.authorization, 'Bearer dev-secret')
    return new Response('data: [DONE]')
  })
  await api.modelManagerStatus(ctx, request, { forceModels: true })
  assert.equal(seen.find(([url]) => url.endsWith('/model-policy'))[1], 'Bearer fixture')
  assert.deepEqual(seen.at(-1), [dev + '/models', 'Bearer dev-secret'])
  const saved = new Map(keys)
  await assert.rejects(api.setManagedModels(ctx, { baseURL: dev, endpointKey: 'bad' },
    async () => new Response('', { status: 401 })))
  assert.deepEqual(keys, saved)
  rejectWrite = true
  for (const baseURL of [dev, other]) {
    await assert.rejects(api.setManagedModels(ctx, { baseURL, endpointKey: 'unsaved' }, request), /write failed/)
    assert.deepEqual(keys, saved)
    assert.equal(route.baseURL, dev)
  }
  rejectWrite = false
  await select(other, 'other-secret', 'other-secret')
  await select(dev, undefined, 'dev-secret')
  await select(TOKENSAPI.baseURL, '', 'fixture')
  await select(TOKENSAPI.baseURL, 'local-override', 'local-override')
  assert.equal((await api.modelManagerStatus(ctx, async () => new Response('', { status: 401 }),
    { forceModels: true })).authenticated, true)
  await select(TOKENSAPI.baseURL, '', 'fixture')
  await select(other, undefined, 'other-secret')
  await select(dev, 'dev-secret-2', 'dev-secret-2')
  await select(TOKENSAPI.baseURL, '', 'fixture')
  await select(dev, undefined, 'dev-secret-2')
  rejectWrite = true
  await assert.rejects(api.setManagedModels(ctx, { baseURL: dev, endpointKey: '' }, request), /write failed/)
  assert.equal(keys.get(route.apiKeyEnv), 'dev-secret-2')
  rejectWrite = false
  await select(dev, '', 'fixture')
  await select(other, undefined, 'other-secret')
  await select(dev, undefined, 'fixture')
})

test('startup follows the signed-in account while preserving custom keys until explicit reset', async t => {
  const { ctx, api, state, keys, TOKENSAPI } = await loadManager(t)
  const login = readFileSync(join(root, 'plugins/tokens_DshLogin_code/dsh/index.js'), 'utf8').replaceAll('\r\n', '\n')
  const dir = mkdtempSync(join(tmpdir(), 'tc-login-sync-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'login.mjs'), syncLoginKey(login))
  const { __login, TOKENS_LOGIN: account } = await import(pathToFileURL(join(dir, 'login.mjs')))
  keys.set(account.accessTokenRef, 'session')
  keys.set(account.userIdRef, '42')
  const baseURL = TOKENSAPI.baseURL
  let route
  state.settings = { update: async (ns, patch) => {
    if (ns === 'llm-pi-ai') route = patch.providers.tokensapi
  } }
  const catalog = async () => Response.json({ data: [{ id: 'auto' }] })
  await api.setManagedModels(ctx, { baseURL, endpointKey: 'manual' }, catalog)
  const customRef = route.apiKeyEnv
  const restart = await loadManager(t, keys)
  restart.state.settings = state.settings
  let offline = false
  let listed = false
  const calls = []
  t.mock.method(globalThis, 'fetch', async url => {
    const path = String(url).slice(account.site.length)
    calls.push(path)
    if (path === '/api/user/self') return Response.json({ success: true, data: { id: 42 } })
    if (offline) throw Error('offline')
    if (path.startsWith('/api/token/?')) return Response.json({ success: true, data: { items: [
      { id: 7, status: 1, name: account.tokenName, key: listed ? __login.maskLikeConsole('fixture-login-key') : 'different' },
    ] } })
    if (path === '/api/token/7/key') return Response.json({ success: true, data: { key: 'fixture-login-key' } })
    if (path === '/v1/models') return catalog()
    throw Error('unexpected request')
  })
  const boot = () => __login.loginStatus(ctx, { user: null }, account)
  const result = await boot()
  assert.equal(result.signedIn, true)
  assert.equal(result.authenticated, true)
  assert.equal(keys.get(account.apiKeyRef), 'sk-fixture-login-key')
  assert.equal(keys.get(customRef), 'manual')
  assert.equal(result.apiKeyMasked, __login.maskApiKey(keys.get(account.apiKeyRef)))
  listed = true
  calls.length = 0
  await boot()
  assert.equal(calls.length, 2)
  offline = true
  assert.equal((await boot()).signedIn, true)
  assert.equal(keys.get(customRef), 'manual')
  assert.equal(keys.get(account.apiKeyRef), 'sk-fixture-login-key')
  let authorization
  await restart.api.modelManagerStatus(restart.ctx, async (url, options) => {
    if (String(url).endsWith('/model-policy')) return new Response('', { status: 503 })
    authorization = options.headers.authorization
    return catalog()
  }, { forceModels: true })
  assert.equal(authorization, 'Bearer manual')
  await restart.api.setManagedModels(restart.ctx, { baseURL, endpointKey: '' }, catalog)
  assert.equal(keys.has(customRef), false)
  assert.equal(route.apiKeyEnv, account.apiKeyRef)
  assert.equal(keys.get(route.apiKeyEnv), 'sk-fixture-login-key')
})

test('a concurrent catalog refresh cannot reject the login when an endpoint switch fails', async t => {
  const { ctx, api, state, TOKENSAPI } = await loadManager(t)
  const started = Promise.withResolvers()
  const response = Promise.withResolvers()
  const switching = api.setManagedModels(ctx, {
    baseURL: 'https://other.invalid/v1', endpointKey: 'bad',
  }, async () => {
    started.resolve()
    return response.promise
  })
  await started.promise
  const catalogs = []
  const reading = api.modelManagerStatus(ctx, async (url, options) => {
    if (String(url).endsWith('/model-policy')) return new Response('', { status: 503 })
    catalogs.push([String(url), options.headers.authorization])
    return Response.json({ data: [{ id: 'auto' }] })
  }, { forceModels: true })
  await new Promise(resolve => setImmediate(resolve))
  response.resolve(new Response('', { status: 401 }))
  await assert.rejects(switching, { code: 'invalid_key' })
  assert.equal((await reading).authenticated, true)
  assert.deepEqual(catalogs, [[TOKENSAPI.baseURL + '/models', 'Bearer fixture']])
  assert.equal(state.baseURL, TOKENSAPI.baseURL)
  assert.equal((await api.modelManagerStatus(ctx, undefined, { refreshModels: false })).authenticated, true)
})

test('preferences follow the market, keep manual picks, refresh order and effort, and recover when hidden', async t => {
  const { ctx, api, state, TOKENSAPI } = await loadManager(t)
  const base = 'deepseek-v4.1-flash'
  let route, saved = {}
  state.settings = { update: async (ns, patch) => {
    if (ns === 'llm-pi-ai') route = patch.providers.tokensapi
    else saved = { ...saved, ...patch }
  }, get: ns => ns === 'llm-pi-ai' && route ? { providers: { tokensapi: route } } : undefined }
  let rules = []
  let preferences = { defaultModel: 'auto', models: [
    { id: 'auto', priority: 50, defaultEffort: 'high' }, { id: base, priority: 90, defaultEffort: 'low' },
  ] }
  const request = async url => String(url).endsWith('/model-policy')
    ? Response.json({ schemaVersion: 1, rules, preferences })
    : Response.json({ data: [base, 'auto', TOKENSAPI.visionModel].map(id => ({ id })) })
  const refresh = () => api.modelManagerStatus(ctx, request, { forceModels: true })
  assert.equal((await refresh()).mainModel, 'auto')
  assert.equal(saved.modelChoice, 'policy')
  assert.deepEqual(route.models.map(m => m.id), [base, 'auto', TOKENSAPI.visionModel])
  assert.equal(route.models[1].defaultReasoning, 'high')
  preferences.models[0].priority = 100
  preferences.models[0].defaultEffort = 'max'
  await refresh()
  assert.equal(route.models[0].id, 'auto')
  assert.equal(route.models[0].defaultReasoning, 'max')
  preferences.defaultModel = base
  assert.equal((await refresh()).mainModel, base)
  await api.selectMainModel(ctx, { provider: TOKENSAPI.providerId, model: 'auto' }, request)
  assert.equal(saved.modelChoice, 'manual')
  preferences.defaultModel = TOKENSAPI.visionModel
  assert.equal((await refresh()).mainModel, 'auto')
  rules = [{ pattern: 'auto', visible: false }]
  assert.equal((await refresh()).mainModel, TOKENSAPI.visionModel)
  assert.equal(saved.modelChoice, 'policy')
  preferences = { defaultModel: 'missing', models: [] }
  assert.equal((await refresh()).mainModel, base)
  assert.equal(route.models.some(m => m.defaultReasoning), false)
  preferences = { defaultModel: 'auto', models: [{ id: base, priority: -1, defaultEffort: 'bad' }] }
  rules = []
  assert.equal((await refresh()).mainModel, base)
  preferences = { defaultModel: 'auto', models: [] }
  await api.setManagedModels(ctx, { mainModel: base, visionModel: TOKENSAPI.visionModel, modelChoice: 'manual' }, request)
  assert.equal((await refresh()).mainModel, base)
  await api.setManagedModels(ctx, { mainModel: 'auto', visionModel: TOKENSAPI.visionModel, modelChoice: 'policy' }, request)
  assert.equal(saved.modelChoice, 'policy')
  assert.equal((await refresh()).mainModel, 'auto')
})

test('only empty legacy profiles follow automatically, explicit picks including Flash survive restart', () => {
  assert.equal(restoredModelChoice({}, ''), 'policy')
  assert.equal(restoredModelChoice({ modelChoice: 'manual' }, ''), 'policy')
  for (const id of ['deepseek-v4.1-flash', 'other']) {
    assert.equal(restoredModelChoice({}, id), 'manual')
    assert.equal(restoredModelChoice({ modelChoice: 'manual' }, id), 'manual')
    assert.equal(restoredModelChoice({ modelChoice: 'policy' }, id), 'policy')
  }
})

test('cold start uses the ranked catalogue without a fixed model and persists the actual route', async t => {
  const { ctx, api, state, TOKENSAPI } = await loadManager(t)
  const flash = 'deepseek-v4.1-flash'
  assert.equal(state.mainModel, '')
  const selected = []
  state.agentDefaultModel = { saveSelection: async ({ model }) => selected.push(model) }
  let preferences
  const request = async url => String(url).endsWith('/model-policy')
    ? Response.json({ schemaVersion: 1, rules: [], preferences })
    : Response.json({ data: ['auto', flash, TOKENSAPI.visionModel].map((id, i) => ({ id, created: 100 - i })) })
  const refresh = () => api.modelManagerStatus(ctx, request, { forceModels: true })
  assert.equal((await refresh()).mainModel, 'auto')
  assert.equal(selected.at(-1), 'auto')
  preferences = { defaultModel: null, models: [{ id: flash, priority: 1, defaultEffort: null }] }
  assert.equal((await refresh()).mainModel, flash)
  preferences.models = [{ id: 'auto', priority: 1, defaultEffort: null }]
  preferences.defaultModel = 'unavailable'
  assert.equal((await refresh()).mainModel, 'auto')
  preferences.defaultModel = flash
  assert.equal((await refresh()).mainModel, flash)
  await api.selectMainModel(ctx, { provider: TOKENSAPI.providerId, model: flash }, request)
  preferences.defaultModel = 'auto'
  assert.equal((await refresh()).mainModel, flash)
  assert.equal(state.modelChoice, 'manual')
})

test('restarting a profile preserves the saved choice until following is explicitly restored', async t => {
  const flash = 'deepseek-v4.1-flash'
  const preferences = { defaultModel: flash, models: [] }
  const saved = {}
  async function restart() {
    const { state, ctx, api, TOKENSAPI, restoreManagerSettings } = await loadManager(t)
    restoreManagerSettings(state, saved)
    state.settings = { update: async (ns, patch) => {
      if (ns === TOKENSAPI.settingsNamespace) Object.assign(saved, patch)
    } }
    const request = async url => String(url).endsWith('/model-policy')
      ? Response.json({ schemaVersion: 1, rules: [], preferences })
      : Response.json({ data: [flash, 'auto', TOKENSAPI.visionModel].map(id => ({ id })) })
    const status = await api.modelManagerStatus(ctx, request, { forceModels: true })
    return {
      status,
      choose: model => api.selectMainModel(ctx, { provider: TOKENSAPI.providerId, model }, request),
      follow: () => api.setManagedModels(ctx, { mainModel: status.policyModel, visionModel: TOKENSAPI.visionModel, modelChoice: 'policy' }, request),
    }
  }
  const fresh = await restart()
  assert.equal(fresh.status.mainModel, flash)
  preferences.defaultModel = 'auto'
  const automatic = await restart()
  assert.equal(automatic.status.mainModel, 'auto')
  await automatic.choose(flash)
  const manual = await restart()
  assert.equal(manual.status.mainModel, flash)
  assert.equal(manual.status.modelChoice, 'manual')
  await manual.follow()
  assert.equal((await restart()).status.mainModel, 'auto')
})
