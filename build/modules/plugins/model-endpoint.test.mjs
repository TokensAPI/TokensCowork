import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { root } from '../../pipeline/paths.mjs'
import { routeModelRequests } from './model-endpoint.mjs'

test('changing the model endpoint replaces the catalog without changing login', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tc-endpoint-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const plugin = join(root, 'plugins/tokens_DshModelManager_code/dsh')
  const read = file => readFileSync(join(plugin, file), 'utf8').replaceAll('\r\n', '\n')
  const { host, client } = routeModelRequests({ host: read('index.js'), client: read('client.js') })
  assert.match(client, /endpointChanged/)
  for (const name of ['modelCapabilities.js', 'spawnHidden.js', 'vision-schema.json']) copyFileSync(join(plugin, name), join(dir, name))
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'index.js'), host + '\nexport { managerRuntime }')
  const { __modelManager: api, managerRuntime, TOKENSAPI } = await import(pathToFileURL(join(dir, 'index.js')))
  const ctx = { credentials: {
    set: async () => {},
    describe: async ref => ({ configured: ref !== 'DEEPSEEK_API_KEY' }),
    resolve: async ref => ({ value: ref === TOKENSAPI.credentialRef ? 'fixture' : api.managedCredentialFingerprint('fixture') }),
  } }
  const state = managerRuntime(ctx)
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
