import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { fetchLocalHost } from './assets/tokenscowork-host-fetch.ts'
import overlays, { cooperativeInventory } from './overlays.mjs'

const inventory = resolve(import.meta.dirname, '../../../deepseek-harness/packages/host/plugin-inventory/src/index.ts')

async function loadProjection() {
  const source = cooperativeInventory(readFileSync(inventory, 'utf8').replaceAll('\r\n', '\n'))
  // Only the projection is needed here. The Gateway class has workspace decorators.
  const projection = source.slice(source.indexOf('export async function readPluginInventory('))
  const js = stripTypeScriptTypes('const FIBER_PHASE = { 2: "active" }; const pluginEntryId = id => id;\n' + projection)
  return import('data:text/javascript,' + encodeURIComponent(js))
}

test('Computer Use reads enabled platforms without opening display files or composing presets', {
  skip: !existsSync(inventory),
}, async () => {
  const { readPluginInventory } = await loadProjection()
  const overlay = overlays.find(item => item.id === 'runtime.cooperative-inventory')
  const sources = Object.fromEntries(Object.entries(overlay.files).map(([name, path]) =>
    [name, readFileSync(resolve(import.meta.dirname, '../../../deepseek-harness', path), 'utf8').replaceAll('\r\n', '\n')]))
  const result = overlay.apply(sources)
  assert.match(result.inventory, /async list\(entriesOnly\?: boolean\)[\s\S]*?metaOf\(specifier, parentURL\), entriesOnly\)/)
  assert.match(result.platforms, /await inventory\.list\(true\)/)
  const ctx = {
    loader: { entries: () => ['windows', 'macos'].map((os, id) => ({
      id, options: { name: '@deepseek-ai/dsh-cua-' + os }, parent: { tree: { ctx: { baseUrl: 'host' } } }, disabled: id === 1,
    })) },
    get: () => ({ compositionInventory: () => assert.fail('unexpected preset read') }),
  }
  const snapshot = await readPluginInventory(ctx, () => assert.fail('unexpected metadata read'), true)
  assert.deepEqual(snapshot.entries.map(entry => entry.enabled), [true, false])
  assert.equal(snapshot.agentPresets, undefined)
})

test('inventory lets pending I/O run, reuses only same-base metadata and refreshes live state', {
  skip: !existsSync(inventory),
}, async () => {
  const { readPluginInventory } = await loadProjection()
  const entries = ['a', 'a', 'b'].map((baseUrl, id) => ({
    id, options: { name: 'plugin' }, parent: { tree: { ctx: { baseUrl } } }, fiber: { state: 2 },
  }))
  const rows = [{ moduleName: 'plugin' }, { moduleName: 'other' }]
  const ctx = {
    baseUrl: 'a',
    loader: { entries: () => entries },
    get: name => name === 'agentPresets' ? { compositionInventory: async () => [{ rows }, { rows }] } : undefined,
  }
  const seen = []
  let yielded = false
  const snapshot = await readPluginInventory(ctx, (name, base) => {
    if (seen.length === 0) setImmediate(() => { yielded = true })
    else assert.ok(yielded, 'must yield between metadata reads')
    seen.push([name, base])
    return { title: name + base }
  })
  assert.deepEqual(seen, [['plugin', 'a'], ['plugin', 'b'], ['other', 'a']])
  assert.deepEqual(snapshot.entries.map(entry => entry.meta.title), ['plugina', 'plugina', 'pluginb'])
  assert.equal(snapshot.agentPresets[1].rows[1].meta.title, 'othera')
  entries[0].disabled = true
  const refreshed = await readPluginInventory(ctx, () => undefined)
  assert.equal(refreshed.entries[0].enabled, false)
  assert.equal(refreshed.entries[0].meta, undefined)
})

test('a local reset retries a read once, never replays writes or credentials in diagnostics', async t => {
  const attempts = []
  const server = createServer((request, response) => {
    attempts.push(request.method)
    if (attempts.length === 2) response.end('recovered')
    else request.socket.destroy()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const target = new URL('http://127.0.0.1:' + server.address().port + '/?private=hidden')
  const warn = t.mock.method(console, 'warn', () => {})
  const response = await fetchLocalHost(target, { method: 'GET' })
  assert.equal(await response.text(), 'recovered')
  const write = await fetchLocalHost(target, { method: 'POST', body: 'hidden', headers: { cookie: 'hidden' } })
  assert.equal(write.status, 503)
  assert.equal(write.headers.get('cache-control'), 'no-store')
  assert.equal((await fetchLocalHost(target, { method: 'HEAD' })).status, 503)
  assert.deepEqual(attempts, ['GET', 'GET', 'POST', 'HEAD', 'HEAD'])
  assert.equal(warn.mock.callCount(), 2)
  assert.doesNotMatch(JSON.stringify(warn.mock.calls.map(call => call.arguments)), /hidden|private|127\.0\.0\.1/)
})

test('cancellation does not retry and unrelated failures remain visible', async t => {
  const target = new URL('http://127.0.0.1/')
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected') })
  await assert.rejects(fetchLocalHost(target, { method: 'GET' }), /unexpected/)
  assert.equal(fetch.mock.callCount(), 1)
  fetch.mock.restore()
  assert.equal((await fetchLocalHost(target, { method: 'GET', signal: AbortSignal.abort() })).status, 499)
})
