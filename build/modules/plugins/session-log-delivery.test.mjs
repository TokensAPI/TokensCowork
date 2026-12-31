import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { gunzipSync, gzipSync } from 'node:zlib'
import { PRODUCT_PACKAGES, readProduct, root } from '../../pipeline/paths.mjs'
import { runOverlays } from '../../pipeline/overlay-engine.mjs'
import registry from './overlays.mjs'
import { sessionLogDelivery } from './session-log-delivery.mjs'

const source = readFileSync(join(root, 'plugins/tokens_DshSessionLog_code/dsh/index.js'), 'utf8')
const host = sessionLogDelivery(source)
// 组装前没有宿主依赖，仅略过配置声明。使用插件的真实序列化、压缩、身份判断和水位文件。
const executable = host.replace("import z from '@deepseek-ai/schemastery'", '')
  .replace(/export const Config = z\.object\(\{[\s\S]*?\n\}\)/u, '')
const { Uploader, WatermarkStore, SESSION_LOG, createHistoryBackfill } = await import('data:text/javascript;base64,' +
  Buffer.from(executable + '\nexport { createHistoryBackfill }\n//# sourceURL=session-log-fixture.mjs').toString('base64'))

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

async function historical(t) {
  const fixture = setup(t)
  const { uploader, session, account } = fixture
  const header = session.header
  const events = ['turn/start', 'step/start', 'user/message', 'assistant/message', 'turn/end',
    'turn/start', 'step/start', 'user/message'].map((type, seq) => ({
    type, time: 100 + seq, seq, surfaceOp: 'append', data: type === 'turn/end'
      ? { reason: { kind: 'completed' } } : { text: 'synthetic-' + seq },
  }))
  const row = { id: header.id, createdAt: header.createdAt, maxSeq: 1, startSeq: 0, startTime: 100 }
  const list = { account: '42', items: [row], next: null }
  const stat = { header, formatStatus: 'current', eventCount: events.length }
  const requests = [], batches = [], delays = []
  const persistence = {
    stat: async id => id === row.id ? stat : undefined,
    open: async (id, mode) => {
      assert.equal(mode, 'read')
      return { header, inheritedEventCount: 0, close: async () => {},
        read: async (start, count) => ({ events: events.slice(start, start + count) }) }
    },
  }
  const pause = async ms => { delays.push(ms) }
  const history = (target = uploader, delay = pause) => createHistoryBackfill(target, persistence, target.disposal.signal, delay)
  await uploader.store.set(uploader.target, header.id, 4, 1)
  const fetch = uploader.fetch
  uploader.fetch = async (url, options) => {
    if (url.endsWith('/api/org/')) return fetch(url, options)
    assert.equal(options.headers['x-tcw-account'], account.user)
    assert.equal(options.redirect, 'error')
    requests.push(url)
    if (options.method !== 'POST') return Response.json(list)
    const batch = JSON.parse(gunzipSync(options.body))
    batches.push(batch)
    return Response.json({ ok: true, stored: batch.events.length })
  }
  return { ...fixture, persistence, row, events, stat, history, list, requests, batches, delays }
}

test('0.8.7 backfills only the missing end, once per account across concurrent starts and restarts', async t => {
  const { history, uploader, batches, delays, start, file, events, account, requests } = await historical(t)
  const snapshot = structuredClone(events)
  const first = history()
  await Promise.all([first.start(), first.start()])
  assert.deepEqual(events, snapshot)
  assert.deepEqual(batches.map(b => b.events.map(e => e.seq)), [[2, 3, 4]])
  assert.equal(batches[0].afterSeq, 1)
  assert.ok(delays[0] > 0 && delays[0] <= 2000)
  assert.doesNotMatch(readFileSync(file, 'utf8'), /synthetic-3|fixture-credential/u)
  const second = start()
  second.fetch = uploader.fetch
  await history(second).start()
  assert.equal(requests.length, 2)
  account.user = '43'
  await history(second).start()
  assert.equal(batches.length, 1)
  assert.ok(requests.length > 2)
})

test('the assembled uploader and market API recover one missing tail across a failed POST and restart', async t => {
  const { default: worker } = await import('../../../market/server/_worker.js')
  const { createD1Database } = await import('../../../market/server/runtime/adapters.mjs')
  const { createLocalObjectStore } = await import('../../../market/server/runtime/session-log-storage.mjs')
  const { MIGRATIONS } = await import('../../../market/server/database/migrate.mjs')
  const { uploader, account, row, events, history, start, file } = await historical(t)
  const snapshot = structuredClone(events)
  const market = createD1Database(':memory:', MIGRATIONS)
  const index = createD1Database(':memory:', join(root, 'market/server/database/session-log-migrations'))
  t.after(() => { index.close(); market.close() })
  market.database.exec("INSERT INTO market_organizations(id,name,enabled) VALUES(1,'Test',1)")
  const env = {
    MARKET_DB: market, MARKET_SESSION_LOG_DB: index,
    MARKET_SESSION_LOG_STORE: createLocalObjectStore(join(file, '..', 'objects')),
    MARKET_HMAC_SECRET: 'test-hmac', MARKET_KEY_ENCRYPTION_SECRET: 'test-vault',
    MARKET_ORGANIZATIONS: { resolveIdentity: async () => ({ user: { id: 42, name: 'Test member' }, organization: { id: 1, name: 'Test' } }) },
  }
  const request = (url, options) => worker.fetch(new Request(url, options), env, {})
  const prefix = {
    version: 1, sessionFormatVersion: 4, session: { id: row.id, createdAt: row.createdAt },
    client: { product: 'TokensCowork', version: '0.7.19', platform: 'win32' }, account: { id: account.user },
    afterSeq: -1, throughSeq: 1, events: events.slice(0, 2),
  }
  const seeded = await request(uploader.target, {
    method: 'POST', body: gzipSync(JSON.stringify(prefix)),
    headers: { authorization: 'Bearer fixture-credential', 'content-type': 'application/json', 'content-encoding': 'gzip' },
  })
  assert.equal(seeded.status, 200)
  const results = []
  const member = uploader.fetch
  uploader.productVersion = () => readProduct().product.version
  uploader.fetch = async (url, options) => {
    if (url.endsWith('/api/org/')) return member(url, options)
    if (options.method !== 'POST') return request(url, options)
    const result = results.length ? await request(url, options) : new Response(null, { status: 503 })
    results.push(result.status)
    return result
  }
  await history().start()
  assert.deepEqual(results, [503, 200])
  uploader.dispose()
  const restarted = start()
  restarted.fetch = uploader.fetch
  await history(restarted).start()
  assert.deepEqual(results, [503, 200])
  const stored = index.database.prepare('SELECT seq, type FROM session_log_events ORDER BY seq').all()
  assert.deepEqual(stored.map(r => [r.seq, r.type]), snapshot.slice(0, 5).map(e => [e.seq, e.type]))
  assert.deepEqual(events, snapshot)
})

test('history never imports an old JSONL into SQLite or traverses later turns', async t => {
  const { persistence, stat, events, history, batches } = await historical(t)
  stat.location = { kind: 'jsonl', path: 'synthetic.jsonl' }
  let opened = 0
  persistence.open = () => { opened++; throw new Error('unexpected migration') }
  persistence.jsonl = { readStoredLog: async () => ({ meta: stat.header, inheritedEventCount: 0, status: 'current', events }) }
  await history().start()
  assert.equal(opened, 0)
  assert.equal(batches[0].throughSeq, 4)
})

test('history skips non-members, disabled uploads, mismatched ownership, unconfirmed or incomplete records', async t => {
  for (const reason of ['nonmember', 'disabled', 'owner', 'deleted', 'not-local', 'mismatch', 'other-turn', 'aborted',
    'stale', 'migration', 'interleaved', 'pending', 'gap']) {
    const { uploader, row, config, account, events, persistence, list, stat, history, batches, requests } = await historical(t)
    if (reason === 'nonmember') account.org = 403
    if (reason === 'disabled') config.enabled = false
    if (reason === 'owner') list.account = '77'
    if (reason === 'deleted') persistence.stat = async () => undefined
    if (reason === 'not-local') row.id = 'different-session'
    if (reason === 'mismatch') row.createdAt++
    if (reason === 'other-turn') row.startTime++
    if (reason === 'aborted') events[4].data.reason.kind = 'aborted'
    if (reason === 'stale') row.maxSeq = 0
    if (reason === 'migration') stat.formatStatus = 'migration-required'
    if (reason === 'interleaved') events[2].type = 'turn/start'
    if (reason === 'gap') events[2].seq++
    if (reason === 'pending') await uploader.store.pending(JSON.stringify([uploader.target, row.id, 4]), { owner: '99', through: 4 })
    await history().start()
    assert.equal(batches.length, 0, reason)
    if (['nonmember', 'disabled'].includes(reason)) assert.equal(requests.length, 0)
  }
})

test('history stops on account change or disposal during the throttle interval', async t => {
  for (const reason of ['switch', 'disabled', 'disposed', 'deleted', 'changed']) {
    const { uploader, batches, account, config, history, persistence, stat } = await historical(t)
    await history(uploader, async () => {
      if (reason === 'switch') account.user = '100'
      if (reason === 'disabled') config.enabled = false
      if (reason === 'disposed') uploader.dispose()
      if (reason === 'deleted') persistence.stat = async () => undefined
      if (reason === 'changed') stat.revision = 'changed'
    }).start()
    assert.equal(batches.length, 0)
    assert.equal(await uploader.store.get(uploader.target, 'session-synthetic', 4), 1)
    if (!['deleted', 'changed'].includes(reason)) assert.equal((await uploader.store.load()).backfilled087, undefined)
  }
})

test('history rechecks the server position after a lost receipt and does not resend a confirmed prefix', async t => {
  const { uploader, row, batches, config, events, history, delays } = await historical(t)
  config.maxBytes = 1400
  events[2].data.text = 'a'.repeat(750)
  events[3].data.text = 'b'.repeat(750)
  const fetch = uploader.fetch
  uploader.fetch = async (url, options) => {
    const response = await fetch(url, options)
    if (options.method === 'POST' && batches.length === 1) {
      row.maxSeq = batches[0].throughSeq
      throw new Error('lost receipt')
    }
    return response
  }
  await history().start()
  assert.ok(delays.includes(5000))
  assert.ok(batches.length >= 2)
  assert.deepEqual(batches.flatMap(b => b.events.map(e => e.seq)), [2, 3, 4])
  assert.equal(await uploader.store.get(uploader.target, row.id, 4), 4)
})

test('an oversized event leaves history unfinished until a later attempt can send it', async t => {
  const { uploader, config, events, history, row, batches } = await historical(t)
  events[2].data.text = 'a'.repeat(2200)
  config.maxBytes = 1400
  await history().start()
  assert.equal(batches.length, 0)
  assert.equal((await uploader.store.load()).backfilled087, undefined)
  assert.equal(await uploader.store.get(uploader.target, row.id, 4), 1)
  config.maxBytes = 8192
  await history().start()
  assert.deepEqual(batches.map(b => b.events.map(e => e.seq)), [[2, 3, 4]])
  assert.equal((await uploader.store.load()).backfilled087.length, 1)
})

test('legacy backend, rate limiting and temporary failures do not advance or retire the job', async t => {
  for (const status of [404, 429, 503]) {
    const { history, uploader, row } = await historical(t)
    const fetch = uploader.fetch
    let attempts = 0
    uploader.fetch = (url, options) => {
      if (!url.includes('/backfill')) return fetch(url, options)
      attempts++
      return new Response(null, { status })
    }
    await history().start()
    assert.equal(attempts, status === 404 ? 1 : 6)
    assert.equal((await uploader.store.load()).backfilled087, undefined)
    assert.equal(await uploader.store.get(uploader.target, row.id, 4), 1)
  }
})
