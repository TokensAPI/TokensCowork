import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { gunzipSync } from 'node:zlib'
import { PRODUCT_PACKAGES, readProduct, root } from '../../pipeline/paths.mjs'
import { runOverlays } from '../../pipeline/overlay-engine.mjs'
import registry from './overlays.mjs'
import { sessionLogDelivery } from './session-log-delivery.mjs'

const source = readFileSync(join(root, 'plugins/tokens_DshSessionLog_code/dsh/index.js'), 'utf8')
const host = sessionLogDelivery(source)
// 组装前没有宿主依赖，仅略过配置声明。使用插件的真实序列化、压缩、身份判断和水位文件。
const executable = host.replace("import z from '@deepseek-ai/schemastery'", '')
  .replace(/export const Config = z\.object\(\{[\s\S]*?\n\}\)/u, '')
const { Uploader, WatermarkStore, SESSION_LOG } = await import('data:text/javascript;base64,' +
  Buffer.from(executable + '\n//# sourceURL=session-log-fixture.mjs').toString('base64'))

test('the product imports the pinned plugin before applying its delivery changes', async t => {
  const stage = mkdtempSync(join(tmpdir(), 'tcw-log-stage-'))
  t.after(() => rmSync(stage, { recursive: true, force: true }))
  const product = readProduct()
  product.plugins = product.plugins.filter(plugin => plugin.id === 'tokens-session-log')
  const overlays = registry.filter(item => ['plugins.import', 'plugins.session-log-delivery'].includes(item.id))
  await runOverlays('prepare', { stage, product, overlays })
  const staged = join(stage, PRODUCT_PACKAGES, 'tokens-session-log/dsh/index.js')
  assert.equal(readFileSync(staged, 'utf8').replaceAll('\r\n', '\n'), host)
})

function setup(t, codes = [], maxBytes = 8192) {
  const dir = mkdtempSync(join(tmpdir(), 'tcw-log-'))
  const file = join(dir, 'watermark.json')
  const calls = [], events = [], instances = []
  const session = {
    id: 'session-synthetic', header: { id: 'session-synthetic', version: 4, createdAt: 1 },
    get seq() { return events.length },
    snapshotEvents: (start, end) => events.slice(start, end),
  }
  const account = { user: '42', org: 200 }
  const config = { enabled: true, maxBytes, timeoutMs: 5000 }
  function start() {
    const uploader = new Uploader({
      endpoint: 'https://example.invalid/v1/session-logs', site: 'https://example.invalid', config,
      store: new WatermarkStore(file, assert.fail), logger: { warn() {} },
      credentials: () => ({ resolve: async ref => ref === SESSION_LOG.userIdRef ? account.user : 'fixture-credential' }),
      fetch: async (url, options) => {
        if (url.endsWith('/api/org/')) {
          account.checks = (account.checks ?? 0) + 1
          return Response.json({ success: true, data: { id: 1 } }, { status: await account.org })
        }
        calls.push(JSON.parse(gunzipSync(options.body)))
        const status = await (codes.shift() ?? 200)
        if (status === 0) throw new Error('offline')
        return new Response('', { status })
      },
    })
    instances.push(uploader)
    return uploader
  }
  const uploader = start()
  t.after(async () => {
    for (const instance of instances) { instance.dispose(); await instance.store.writing }
    rmSync(dir, { recursive: true, force: true })
  })
  function emit(type, text = '') {
    const event = { seq: session.seq, type, surfaceOp: 'append', time: session.seq + 1, data: { text } }
    events.push(event)
    return uploader.onEvent(session, event)
  }
  return { file, account, session, uploader, calls, config, start, emit }
}

async function until(check) {
  for (let i = 0; i < 300; i++) {
    if (await check()) return
    await wait(10)
  }
  assert.fail('delivery did not settle')
}

test('turn/end delivers the final answer even while step/start is in flight', async t => {
  assert.equal(host, sessionLogDelivery(source.replace(/\r?\n/gu, '\r\n')))
  const gate = Promise.withResolvers()
  const { emit, calls, file } = setup(t, [gate.promise])
  emit('user/message')
  const running = emit('step/start')
  await until(() => calls.length === 1)
  emit('assistant/message', 'private answer')
  emit('step/end')
  await emit('turn/end')
  assert.equal(calls.length, 1)
  gate.resolve(200)
  await running
  assert.deepEqual(calls.map(c => [c.afterSeq, c.throughSeq]), [[-1, 1], [1, 4]])
  assert.equal(calls[1].events[0].data.text, 'private answer')
  assert.deepEqual(JSON.parse(readFileSync(file)).pending, {})
})

test('delivery drains all batches without a further model request', async t => {
  const { emit, calls } = setup(t, [], 1400)
  for (let i = 0; i < 8; i++) emit('assistant/message', 'a'.repeat(600))
  await emit('turn/end')
  assert.ok(calls.length > 1)
  assert.deepEqual(calls.flatMap(c => c.events.map(e => e.seq)), [0, 1, 2, 3, 4, 5, 6, 7, 8])
})

for (const code of [0, 429, 503, 401, 403]) {
  test('rechecks and retries without user input after ' + code, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { emit, calls, uploader } = setup(t, [code, 200])
    await emit('step/start')
    emit('assistant/message')
    await emit('turn/end')
    t.mock.timers.tick(1999)
    assert.equal(calls.length, 1)
    t.mock.timers.tick(1)
    await until(async () => (await uploader.store.get(uploader.target, 'session-synthetic', 4)) === 2)
    await until(async () => Object.keys((await uploader.store.load()).pending).length === 0)
    assert.deepEqual(calls.map(c => [c.afterSeq, c.throughSeq]), [[-1, 0], [-1, 2]])
  })
}

test('resume only a recorded pending batch of the same account, with no stored content', async t => {
  const { emit, calls, session, file, uploader, start, account } = setup(t, [200, 503])
  await emit('step/start')
  emit('assistant/message', 'private answer')
  await emit('turn/end')
  uploader.dispose()
  assert.doesNotMatch(readFileSync(file, 'utf8'), /private answer|fixture-credential/u)
  const restarted = start()
  account.user = '81'
  await restarted.delivery.resume(session)
  assert.equal(calls.length, 2)
  account.user = '42'
  await restarted.delivery.resume(session)
  await restarted.delivery.resume(session)
  assert.equal(calls.length, 3)
  assert.deepEqual(calls[2], calls[1])
})

test('no retry after logout, opt-out, account change, membership loss or disposal', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const reason of ['logout', 'disabled', 'switched', 'not-member', 'disposed']) {
    const { emit, uploader, account, config, calls } = setup(t, [503])
    await emit('turn/end')
    if (reason === 'disabled') config.enabled = false
    if (reason === 'logout') account.user = ''
    if (reason === 'switched') account.user = '43'
    if (reason === 'disposed') uploader.dispose()
    if (reason === 'not-member') account.org = 403
    t.mock.timers.tick(2000)
    await wait(40)
    assert.equal(calls.length, 1, reason)
    uploader.dispose()
  }
})

test('a non-member never uploads or saves a pending marker', async t => {
  const { emit, calls, account, uploader } = setup(t)
  account.org = 403
  await emit('turn/end')
  assert.equal(calls.length, 0)
  assert.equal((await uploader.store.load()).pending, undefined)
})

test('a switch while membership is being checked prevents the pending POST', async t => {
  const { emit, account, calls } = setup(t)
  const gate = Promise.withResolvers()
  account.org = gate.promise
  const run = emit('turn/end')
  await until(() => account.checks === 1)
  account.user = 'another-account'
  gate.resolve(200)
  await run
  assert.equal(calls.length, 0)
})

test('temporary membership errors are retried without bypassing the check', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { emit, account, calls } = setup(t)
  account.org = 503
  await emit('turn/end')
  assert.equal(calls.length, 0)
  account.org = 200
  t.mock.timers.tick(2000)
  await until(() => calls.length === 1)
  assert.equal(account.checks, 2)
})

test('persistent failure stops after five retries, then resumes from the saved position', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { emit, calls, session, uploader, start } = setup(t, Array(6).fill(503))
  await emit('turn/end')
  for (const delay of [2000, 5000, 15000, 30000, 60000]) {
    const before = calls.length
    t.mock.timers.tick(delay)
    await until(() => calls.length === before + 1)
  }
  t.mock.timers.tick(180000)
  await wait(30)
  assert.equal(calls.length, 6)
  uploader.dispose()
  await start().delivery.resume(session)
  assert.equal(calls.length, 7)
  assert.deepEqual(calls.at(-1), calls[0])
})
