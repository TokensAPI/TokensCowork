import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { root } from '../../pipeline/paths.mjs'
import { routeModelRequests } from './model-endpoint.mjs'

// Run the actual patched activation and subscription paths without mounting the settings UI.
const read = name => readFileSync(join(root, 'plugins/tokens_DshModelManager_code/dsh', name), 'utf8')
const { client } = routeModelRequests({ host: read('index.js'), client: read('client.js') })
function section(start, end) {
  const at = client.indexOf(start)
  const until = client.indexOf(end, at)
  assert.ok(at >= 0 && until > at, start)
  return client.slice(at, until)
}
const install = new Function('scope', 'ctx', 'console', 'managerError', `
  ${section('var managedSelectionGuards =', '/**\n     * Mount the replaced-model toast')}
  var desiredMainModel = 'auto', desiredMainProvider = 'tokensapi', desiredSelectionEnabled = true
  ${section("var lastActivationKey = ''", 'var ensureManagedCatalogProjection =')}
  var ensureManagedCatalogProjection = () => {}
  ${section('var activateDesiredSelection =', 'var Section = ModelManagerSection')}
  ${section('var stopSessionSelectionSync =', '// Mount the settings entry')}
  return { noteComposerSession, activateDesiredSelection }
`)

function fixture() {
  const selected = [], errors = [], reads = []
  const bindings = new Map()
  let notify, dispose
  const sessions = {
    binding: id => bindings.get(id),
    list: { getSnapshot: () => ({}), subscribe(fn) { notify = fn; return () => {} } },
  }
  const modelDirectories = { directoryFor(id) {
    reads.push(id)
    if (!bindings.has(id)) throw Error('no binding')
    return bindings.get(id)
  } }
  const api = install({ sessions, modelDirectories }, { effect: fn => { dispose = fn() } },
    { error: e => errors.push(e) }, name => Error(name))
  const catalog = { groups: [{ id: 'tokensapi', models: [{ id: 'auto' }] }] }
  function open(id, overrides) {
    const dir = { projected: { getSnapshot: () => ({ next: null }) }, load: async () => catalog,
      select: async selection => { selected.push([id, selection.model]) }, ...overrides }
    bindings.set(id, dir)
    api.noteComposerSession(id)
    return dir
  }
  return { ...api, bindings, catalog, selected, errors, reads, open, notify, dispose }
}

test('session list churn after deletion does not re-open a released directory', async () => {
  const f = fixture()
  f.open('a')
  f.bindings.delete('a')
  for (let i = 0; i < 15; i++) f.notify()
  await flush()
  assert.deepEqual(f.reads, [])
  assert.deepEqual(f.errors, [])
  f.open('a')
  await flush()
  assert.deepEqual(f.selected, [['a', 'auto']])
})

test('a late catalog cannot select a previous session or overwrite a newer binding of the same id', async () => {
  const f = fixture()
  const pending = Promise.withResolvers()
  f.open('a', { load: () => pending.promise })
  await flush()
  f.open('b')
  await flush()
  f.open('a', { projected: { getSnapshot: () => ({ next: { model: 'manual' } }) } })
  pending.resolve(f.catalog)
  await flush()
  assert.deepEqual(f.selected, [['b', 'auto']])
  assert.deepEqual(f.errors, [])
})

test('manual choice during load wins and a stale load failure after shutdown is cancelled', async () => {
  const f = fixture()
  const manual = Promise.withResolvers()
  const dir = f.open('a', { load: () => manual.promise })
  await flush()
  dir.projected.getSnapshot = () => ({ next: { model: 'chosen' } })
  manual.resolve(f.catalog)
  await flush()
  const stale = Promise.withResolvers()
  f.open('b', { load: () => stale.promise })
  await flush()
  f.dispose()
  stale.reject(Error('closed'))
  await flush()
  assert.deepEqual(f.selected, [])
  assert.deepEqual(f.errors, [])
})

test('a live session still retries a transient failure and reports a genuine select failure', async () => {
  const f = fixture()
  let attempts = 0
  f.open('a', { load: async () => {
    if (++attempts === 1) throw Error('not ready')
    return f.catalog
  }, select: async () => { throw Error('selection failed') } })
  await flush()
  await assert.rejects(f.activateDesiredSelection(true), /selection failed/)
  await flush()
  assert.equal(attempts, 2)
  assert.equal(f.errors.length, 1)
})
