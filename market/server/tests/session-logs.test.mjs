import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateRawSync, gunzipSync, gzipSync, inflateRawSync } from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import worker from '../_worker.js'
import { createAssets, createD1Database } from '../runtime/adapters.mjs'
import { createLocalObjectStore } from '../runtime/session-log-storage.mjs'
import { fingerprint } from '../security/key-fingerprint.js'
import { MIGRATIONS } from '../database/migrate.mjs'
import { purgeExpiredSessionLogs, requestBodyLimit, SESSION_LOG_BODY_LIMIT } from '../services/session-logs.js'
import { sessionLogZip, zipEntryBytes, ZIP_END_BYTES, MAX_ZIP_ENTRIES, ZIP32_MAX_ENTRIES } from '../services/session-log-zip.js'
import { SessionLogExports, EXPORT_PART_BYTES, closeSessionLogExports, cleanupExpiredSessionLogExports, startSessionLogExportCleanup } from '../services/session-log-exports.js'
import { mkdir, utimes, readdir, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

// Made-up sessions shaped like dsh_session_log batches (agent-hub/docs/session-log-upload-contract.md).
// No real user data: every id, path, Key and message here is fiction.
const ORIGIN = 'https://market.test'
const KEY = 'sk-fixture-session-log-key-0001'
const OTHER_KEY = 'sk-fixture-session-log-key-0002'
const SESSION_ID = 'session-11111111-2222-4333-8444-555555555555'
const CHILD_ID = 'session-66666666-7777-4888-9999-000000000000'
const CREATED = Date.UTC(2026, 9, 20, 8, 0, 0)

// onDisk keeps the index in a real file, for tests that read its bytes.
async function fixture(t, extra = {}, { onDisk = false } = {}) {
  const dir = await mkdtemp(resolve(tmpdir(), 'market-session-logs-'))
  const market = createD1Database(':memory:', MIGRATIONS)
  const index = createD1Database(onDisk ? resolve(dir, 'index.sqlite') : ':memory:', resolve(import.meta.dirname, '../database/session-log-migrations'))
  market.database.exec("INSERT INTO market_organizations(id,name,enabled) VALUES(7,'Seven',1)")
  t.after(async () => { await closeSessionLogExports(env); market.close(); index.close(); await rm(dir, { recursive: true, force: true }) })
  const env = {
    MARKET_ADMIN_TOKEN: 'fixture-admin', MARKET_HMAC_SECRET: 'fixture-hmac', MARKET_KEY_ENCRYPTION_SECRET: 'fixture-vault',
    MARKET_DB: market, MARKET_SESSION_LOG_DB: index, MARKET_SESSION_LOG_STORE: createLocalObjectStore(resolve(dir, 'objects')),
    ASSETS: createAssets(resolve(fileURLToPath(new URL('..', import.meta.url)))),
    MARKET_ORGANIZATIONS: {
      resolveAccount: async c => (c.userId === 501 ? { id: 501, displayName: 'Owner' } : null),
      resolveMyOrg: async c => (c.userId === 501 ? { id: 7, name: 'Seven', role: 100 } : null),
    },
    ...extra,
  }
  const upload = (batch, { key = KEY, gzip = true, raw, headers = {} } = {}) => {
    const json = raw ?? Buffer.from(JSON.stringify(batch))
    return worker.fetch(new Request(ORIGIN + '/v1/session-logs', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(gzip ? { 'content-encoding': 'gzip' } : {}),
        ...(key ? { authorization: 'Bearer ' + key } : {}), 'cf-connecting-ip': '203.0.113.9', ...headers },
      body: gzip ? gzipSync(json) : json,
    }), env, {})
  }
  const api = async (path, { method = 'GET', data, cookie } = {}) => {
    const response = await worker.fetch(new Request(ORIGIN + '/api/v1' + path, {
      method,
      headers: { origin: ORIGIN, ...(cookie ? { cookie } : { authorization: 'Bearer fixture-admin' }) },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }), env, {})
    return { status: response.status, json: await response.json() }
  }
  const rows = sql => index.database.prepare(sql).all().map(row => ({ ...row }))
  const objects = () => env.MARKET_SESSION_LOG_STORE.list('session-logs/')
  return { env, dir, market, index, upload, api, rows, objects }
}

const event = (seq, type = 'user/message', data = { content: [{ type: 'text', text: `message ${seq}` }] }) =>
  ({ seq, time: CREATED + seq * 1000, type, data })
function batch(events, { id = SESSION_ID, afterSeq = events[0].seq - 1, session = {}, account = { id: '9001' } } = {}) {
  return {
    version: 1, sessionFormatVersion: 4,
    session: { id, createdAt: CREATED, cwd: 'C:\\fixture\\project', ...session },
    afterSeq, throughSeq: events.at(-1).seq, events,
    client: { product: 'TokensCowork', version: '0.7.8', platform: 'win32' },
    ...(account ? { account } : {}),
  }
}
const selfTest = {
  version: 1, sessionFormatVersion: 4, session: { id: 'session-selftest', createdAt: 1793318400000 }, afterSeq: -1, throughSeq: 0,
  events: [{ seq: 0, time: 1793318400000, type: 'user/message', data: { text: 'hello' } }],
  client: { product: 'TokensCowork', version: 'selftest', platform: 'win32' },
}


test('only log upload and backfill POSTs have the session-log body budget', () => {
  for (const path of ['/v1/session-logs', '/v1/session-logs/backfill', '/v1/session-logs/backfill?after=s']) {
    assert.equal(requestBodyLimit('POST', path), SESSION_LOG_BODY_LIMIT)
    assert.equal(requestBodyLimit('GET', path), 1024 * 1024)
  }
  assert.equal(requestBodyLimit('POST', '/v1/session-logs/backfill/other'), 1024 * 1024)
})

// 旧客户端缺少所属账号断点。用真实索引和对象存储检查配对与追加范围。
function historicalIdentity() {
  return { MARKET_ORGANIZATIONS: { resolveIdentity: async key => ({
    user: { id: key === KEY ? 9001 : 9002, name: 'member' }, organization: { id: 7, name: 'Seven' },
  }) } }
}
function historyRequest(env, { account = '9001', key = KEY, data, after } = {}) {
  return worker.fetch(new Request(ORIGIN + '/v1/session-logs/backfill' + (after ? '?after=' + after : ''), {
    method: data ? 'POST' : 'GET',
    headers: { 'x-tcw-account': account, ...(key ? { authorization: 'Bearer ' + key } : {}),
      ...(data ? { 'content-encoding': 'gzip', 'content-type': 'application/json' } : {}) },
    body: data ? gzipSync(JSON.stringify(data)) : undefined,
  }), env, {})
}
const oldPrefix = () => batch([event(0, 'turn/start', { turn: 1 }), event(1, 'step/start')])
const oldTail = () => batch([event(2, 'assistant/message'), event(3, 'turn/end', { reason: { kind: 'completed' } })])

test('history requires matching identity, organization and original Key before returning positions', async t => {
  const { env, upload } = await fixture(t, historicalIdentity())
  await upload(oldPrefix())
  assert.equal((await historyRequest(env, { key: '' })).status, 401)
  assert.equal((await historyRequest(env, { key: OTHER_KEY })).status, 403)
  assert.equal((await historyRequest(env, { key: OTHER_KEY, account: '9002', data: oldTail() })).status, 409)
  assert.deepEqual((await (await historyRequest(env, { key: OTHER_KEY, account: '9002' })).json()).items, [])
  const response = await historyRequest(env)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { account: '9001', items: [
    { id: SESSION_ID, createdAt: CREATED, startSeq: 0, startTime: CREATED, maxSeq: 1 },
  ], next: null })
  env.MARKET_ORGANIZATIONS = { resolveIdentity: async () => ({ user: { id: 9001, name: 'member' }, organization: null }) }
  assert.equal((await historyRequest(env)).status, 403)
  assert.equal((await historyRequest(env, { data: oldTail() })).status, 403)
})

test('history rejects gaps, wrong owner, different creation, later turns and deleted sessions', async t => {
  const { env, upload, index, rows } = await fixture(t, historicalIdentity())
  await upload(oldPrefix())
  for (const invalid of [
    { sessionFormatVersion: 3 }, { account: { id: '9002' } }, { session: { id: SESSION_ID, createdAt: CREATED + 1 } },
    { afterSeq: 0 }, { throughSeq: 5 }, { events: [event(4), event(5)] }, { events: [event(2, 'turn/start'), event(3)] },
    { events: [event(2, 'step/start'), event(3)] }, { events: [event(2), event(3, 'turn/end', { reason: { kind: 'error' } })] },
  ]) assert.equal((await historyRequest(env, { data: { ...oldTail(), ...invalid } })).status, 409)
  assert.equal(rows('SELECT max_seq FROM session_log_sessions')[0].max_seq, 1)
  index.database.exec('DELETE FROM session_log_sessions')
  assert.equal((await historyRequest(env, { data: oldTail() })).status, 409)
  assert.equal(rows('SELECT COUNT(*) AS n FROM session_log_sessions')[0].n, 0)
})

test('history resumes a partial batch and races safely against duplicate completion', async t => {
  const { env, upload, rows } = await fixture(t, historicalIdentity())
  await upload(oldPrefix())
  const partial = batch(oldTail().events.slice(0, 1))
  partial.client.version = '0.8.7'
  assert.equal((await historyRequest(env, { data: partial })).status, 200)
  assert.equal((await (await historyRequest(env)).json()).items[0].maxSeq, 2)
  const data = batch(oldTail().events.slice(1))
  const responses = await Promise.all([historyRequest(env, { data }), historyRequest(env, { data })])
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409])
  assert.deepEqual((await (await historyRequest(env)).json()).items, [])
  assert.deepEqual(rows('SELECT max_seq,event_count FROM session_log_sessions'), [{ max_seq: 3, event_count: 4 }])
})

test('history excludes mixed Keys, completed, gapped and current sessions, and paginates safely', async t => {
  const { env, upload } = await fixture(t, historicalIdentity())
  const add = (id, events, version = '0.7.19', key = KEY) => upload({ ...batch(events, { id }), client: { version } }, { key })
  const events = oldPrefix().events
  await add('session-mixed', events)
  await add('session-mixed', [event(2)], '0.7.19', OTHER_KEY)
  await add('session-mixed', [event(3)])
  await add('session-done', [...events, ...oldTail().events])
  await add('session-gap', [events[0], event(5, 'step/start')])
  await add('session-current', events, '0.8.7')
  for (let i = 0; i <= 50; i++) await add('session-item-' + String(i).padStart(2, '0'), events)
  const first = await (await historyRequest(env)).json()
  assert.equal(first.items.length, 50)
  assert.equal(first.next, 'session-item-49')
  const last = await (await historyRequest(env, { after: first.next })).json()
  assert.deepEqual(last.items.map(item => item.id), ['session-item-50'])
  assert.equal(last.next, null)
})

test('the contract self-test request sent twice is accepted twice and stored once', async t => {
  const { upload, rows, objects } = await fixture(t)
  for (let i = 0; i < 2; i++) {
    const response = await upload(selfTest, { headers: { 'idempotency-key': 'session-selftest:-1:0' } })
    assert.equal(response.status, 200)
  }
  assert.equal(rows('SELECT * FROM session_log_events').length, 1)
  assert.deepEqual(await objects(), ['session-logs/2026/10/session-selftest/4/-1-0.json.gz'])
  assert.equal(rows('SELECT event_count FROM session_log_sessions')[0].event_count, 1)
})

test('overlapping batches store only the events not seen before', async t => {
  const { upload, rows, objects, env } = await fixture(t)
  assert.equal((await upload(batch([event(0), event(1), event(2)]))).status, 200)
  const response = await upload(batch([event(1), event(2), event(3), event(4)], { afterSeq: 0 }))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, stored: 2, duplicates: 2 })
  assert.deepEqual(rows('SELECT seq FROM session_log_events ORDER BY seq').map(row => row.seq), [0, 1, 2, 3, 4])
  const keys = await objects()
  assert.equal(keys.length, 2)
  const second = JSON.parse(gunzipSync(await env.MARKET_SESSION_LOG_STORE.get(keys.find(key => key.endsWith('/2-4.json.gz')))))
  assert.deepEqual(second.events.map(item => item.seq), [3, 4])
})

test('a gap is accepted and counted as missing events', async t => {
  const { upload, api } = await fixture(t)
  await upload(batch([event(0), event(1)]))
  assert.equal((await upload(batch([event(5), event(6)], { afterSeq: 4 }))).status, 200)
  const { json } = await api('/session-logs')
  assert.equal(json.items[0].eventCount, 4)
  assert.equal(json.items[0].maxSeq, 6)
  assert.equal(json.items[0].missingEvents, 3)
})

test('unknown event types and fields are stored as they came', async t => {
  const { upload, api } = await fixture(t)
  const odd = { seq: 0, time: CREATED, type: 'future/kind', data: { nested: { anything: [1, 2] } }, ignorable: true, extra: 'kept' }
  assert.equal((await upload({ ...batch([odd]), somethingNew: { a: 1 } })).status, 200)
  const { json } = await api(`/session-logs/${SESSION_ID}/4`)
  assert.deepEqual(json.events, [odd])
})

test('an upload without a Key is stored as anonymous, never refused with 401', async t => {
  const { upload, api, rows } = await fixture(t)
  const response = await upload(batch([event(0)], { account: null }), { key: null })
  assert.equal(response.status, 200)
  assert.deepEqual(rows('SELECT key_fingerprint,account_id FROM session_log_sessions'), [{ key_fingerprint: null, account_id: null }])
  assert.equal((await api('/session-logs?anonymous=true')).json.total, 1)
  // A malformed Authorization header is not a credential either; it still uploads as anonymous.
  assert.equal((await upload(batch([event(1)]), { key: null, headers: { authorization: 'Basic abc' } })).status, 200)
})

test('oversized, malformed and flooding uploads get 413, 400 and 429', async t => {
  const { upload, rows, env } = await fixture(t, { MARKET_SESSION_LOG_RATE_PER_MINUTE: '6' })
  // A tiny gzip body that inflates past 8 MiB is refused without being held in memory whole.
  const bomb = Buffer.from(JSON.stringify(batch([event(0, 'user/message', { text: 'x'.repeat(9 * 1024 * 1024) })])))
  assert.ok(gzipSync(bomb).length < 64 * 1024)
  assert.equal((await upload(null, { raw: bomb })).status, 413)
  assert.equal((await upload(null, { raw: Buffer.from('{not json') })).status, 400)
  assert.equal((await upload({ ...batch([event(0)]), session: { createdAt: CREATED } })).status, 400)
  assert.equal((await upload(null, { raw: Buffer.from('not gzip at all'), gzip: false, headers: { 'content-encoding': 'gzip' } })).status, 400)
  assert.equal(rows('SELECT * FROM session_log_sessions').length, 0)
  // Six requests per minute for this Key in this fixture; the seventh waits.
  assert.equal((await upload(batch([event(0)]))).status, 200)
  assert.equal((await upload(batch([event(1)]))).status, 200)
  const limited = await upload(batch([event(2)]))
  assert.equal(limited.status, 429)
  assert.ok(Number(limited.headers.get('retry-after')) >= 1)
  // Another Key has its own budget, and the catalog is not rate limited at all.
  assert.equal((await upload(batch([event(2)]), { key: OTHER_KEY })).status, 200)
  const catalog = await worker.fetch(new Request(ORIGIN + '/v1/plugins', { headers: { authorization: 'Bearer ' + KEY } }), env, {})
  assert.equal(catalog.status, 200)
})

// Every byte the index has on disk: the database file and its write-ahead log.
const indexBytes = async dir => Buffer.concat(await Promise.all(['index.sqlite', 'index.sqlite-wal']
  .map(name => readFile(resolve(dir, name)).catch(() => Buffer.alloc(0)))))

test('the Key is stored only sealed: never plain in the index file, the objects, the activity log or the console output', async t => {
  const { upload, api, rows, objects, env, market, dir } = await fixture(t, {}, { onDisk: true })
  const printed = []
  for (const name of ['log', 'error', 'warn', 'info']) t.mock.method(console, name, (...args) => printed.push(args.join(' ')))
  await upload(batch([event(0), event(1, 'assistant/message', { message: { content: [{ type: 'text', text: 'hi' }], source: { model: 'fixture-model' } },
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } })]))
  await upload(batch([event(2)], { afterSeq: 1 }))
  await upload(batch([event(0)], { id: CHILD_ID }), { key: OTHER_KEY })
  await upload(null, { raw: Buffer.from('{broken') })
  const detail = (await api(`/session-logs/${SESSION_ID}/4`)).json
  // The fingerprint is stable and still keys the session; the Key itself is a ciphertext.
  const fingerprints = rows('SELECT session_id,key_fingerprint FROM session_log_sessions ORDER BY session_id')
  assert.deepEqual(fingerprints.map(row => row.key_fingerprint),
    [await fingerprint(KEY, 'fixture-hmac'), await fingerprint(OTHER_KEY, 'fixture-hmac')])
  const sealed = rows('SELECT encrypted_key FROM session_log_keys').map(row => row.encrypted_key)
  assert.equal(sealed.length, 2)
  for (const value of sealed) assert.match(value, /^[a-f0-9]{24}\.[a-f0-9]+$/u)
  // The console gets the Key back in full.
  assert.equal(detail.session.key, KEY)
  assert.equal(detail.keyDisplayReady, true)

  const stored = Buffer.concat([
    await indexBytes(dir),
    Buffer.from(JSON.stringify(market.database.prepare('SELECT * FROM market_audit_events').all())),
    ...await Promise.all((await objects()).map(async key => gunzipSync(await env.MARKET_SESSION_LOG_STORE.get(key)))),
    Buffer.from(printed.join('\n')),
  ])
  assert.ok(stored.length > 4096, 'the index file was read')
  for (const secret of [KEY, OTHER_KEY, KEY.slice(3)]) assert.ok(!stored.includes(secret), 'raw Key found in storage')
})

test('without MARKET_KEY_ENCRYPTION_SECRET the Key is not kept at all, and uploads go on', async t => {
  const { upload, api, rows, dir } = await fixture(t, { MARKET_KEY_ENCRYPTION_SECRET: '' }, { onDisk: true })
  assert.equal((await upload(batch([event(0)]))).status, 200)
  assert.deepEqual(rows('SELECT key_fingerprint,encrypted_key FROM session_log_keys'),
    [{ key_fingerprint: await fingerprint(KEY, 'fixture-hmac'), encrypted_key: null }])
  const list = (await api('/session-logs')).json
  assert.equal(list.keyDisplayReady, false)
  assert.equal(list.items[0].key, null)
  assert.equal(list.items[0].keyFingerprint, await fingerprint(KEY, 'fixture-hmac'))
  const detail = (await api(`/session-logs/${SESSION_ID}/4`)).json
  assert.deepEqual(detail.keys.map(item => [item.key, item.fingerprint]), [[null, await fingerprint(KEY, 'fixture-hmac')]])
  // The full Key still finds its sessions through the fingerprint.
  assert.equal((await api('/session-logs?key=' + KEY)).json.total, 1)
  assert.ok(!(await indexBytes(dir)).includes(KEY), 'raw Key found in the index file')
})

test('a session uploaded with two Keys lists both; the list shows the latest and either one finds it', async t => {
  const { upload, api } = await fixture(t)
  await upload(batch([event(0)]))
  await upload(batch([event(1)]), { key: OTHER_KEY })
  await upload(batch([event(0)], { id: CHILD_ID }), { key: OTHER_KEY })
  const list = (await api('/session-logs')).json
  assert.equal(list.items.find(item => item.id === SESSION_ID).key, OTHER_KEY)
  const detail = (await api(`/session-logs/${SESSION_ID}/4`)).json
  assert.deepEqual(detail.keys.map(item => item.key), [KEY, OTHER_KEY])
  for (const item of detail.keys) assert.ok(item.firstUsedAt > 0 && item.lastUsedAt >= item.firstUsedAt)
  // Filter by the whole Key, by its beginning, or by a fingerprint prefix: any Key the session used counts.
  for (const [query, expected] of [[KEY, [SESSION_ID]], [OTHER_KEY, [SESSION_ID, CHILD_ID]], ['sk-fixture-session-log-key-000', [SESSION_ID, CHILD_ID]],
    [(await fingerprint(KEY, 'fixture-hmac')).slice(0, 12), [SESSION_ID]], ['sk-nobody', []]]) {
    const found = (await api('/session-logs?key=' + encodeURIComponent(query))).json.items.map(item => item.id).sort()
    assert.deepEqual(found, expected, query)
  }
})

test('only the platform administrator reads, deletes or configures session logs', async t => {
  const { upload, api, market, env } = await fixture(t)
  await upload(batch([event(0)]))
  // An organization administrator of an organization registered and enabled here.
  const login = await worker.fetch(new Request(ORIGIN + '/api/v1/session', { method: 'PUT', headers: { origin: ORIGIN },
    body: JSON.stringify({ tokensapi: true, accessToken: 'owner', userId: 501 }) }), env, {})
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const probes = [
    ['GET', '/session-logs'], ['DELETE', '/session-logs', { to: Date.now() }], ['GET', '/session-logs/settings'],
    ['PUT', '/session-logs/settings', { retentionDays: 1 }], ['GET', `/session-logs/${SESSION_ID}/4`], ['DELETE', `/session-logs/${SESSION_ID}/4`],
    ['GET', `/session-logs/${SESSION_ID}/4/raw`], ['GET', `/session-logs/${SESSION_ID}/4/raw?format=jsonl`],
    ['POST', '/session-logs/export', { filters: { from: String(CREATED) }, expectedCount: 1 }],
  ]
  for (const [method, path, data] of probes) assert.equal((await api(path, { method, data, cookie })).status, 403, `${method} ${path}`)
  assert.equal(market.database.prepare("SELECT COUNT(*) AS n FROM market_audit_events WHERE action LIKE 'session-log.%'").get().n, 0)
  assert.equal((await api('/session-logs')).status, 200)
  // Opening a session is itself recorded: who, when, which session.
  assert.equal((await api(`/session-logs/${SESSION_ID}/4`)).status, 200)
  const viewed = (await api('/audit')).json.items.find(item => item.action === 'session-log.viewed')
  assert.deepEqual([viewed.target, viewed.actor.kind], [`${SESSION_ID}:4`, 'root'])
  assert.ok(viewed.createdAt > 0)
})

test('upload, list and replay a session with a sub-agent, then find the parent from the child', async t => {
  const { upload, api, market } = await fixture(t)
  market.database.prepare("INSERT INTO market_keys(fingerprint,label,created_at) VALUES(?,'客户 A 测试 Key',0)").run(await fingerprint(KEY, 'fixture-hmac'))
  await upload(batch([
    event(0, 'turn/start', { turn: 1 }),
    event(1, 'user/message', { content: [{ type: 'text', text: '帮我看看 README' }] }),
    event(2, 'assistant/message', { turn: 1, message: { role: 'assistant', content: [{ type: 'reasoning', text: '先读文件' }, { type: 'text', text: '好的' }],
      source: { kind: 'llm', provider: 'tokensapi', model: 'fixture-model-a' } }, usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } }),
  ]))
  await upload(batch([
    event(3, 'tool/call', { turn: 1, callId: 'call-1', name: 'read_file', arguments: '{"path":"README.md"}' }),
    event(4, 'tool/result', { turn: 1, message: { role: 'tool', toolCallId: 'call-1', content: [{ type: 'text', text: '# Fixture' }], isError: false } }),
    event(5, 'model/selection', { provider: 'tokensapi', model: 'fixture-model-b' }),
    event(6, 'session/title', { title: '阅读 README' }),
  ], { afterSeq: 2 }))
  await upload(batch([event(0)], { id: CHILD_ID, account: null, session: { parentSession: SESSION_ID, delegationDepth: 1 } }), { key: null })

  const list = (await api('/session-logs')).json
  assert.equal(list.total, 2)
  const parent = list.items.find(item => item.id === SESSION_ID)
  assert.equal(parent.title, '阅读 README')
  assert.equal(parent.keyLabel, '客户 A 测试 Key')
  assert.equal(parent.accountId, '9001')
  assert.deepEqual(parent.models, ['fixture-model-a', 'fixture-model-b'])
  assert.deepEqual(parent.tokens, { input: 100, output: 20, total: 120 })
  assert.deepEqual(parent.client, { product: 'TokensCowork', version: '0.7.8', platform: 'win32' })
  assert.equal(parent.key, KEY)
  // Filters: account, Key, client version, model and time all narrow the index.
  for (const [query, expected] of [['account=9001', 1], [`key=${KEY.slice(0, 12)}`, 1], ['key=not-a-key', 0], ['clientVersion=0.7.8', 2],
    ['clientVersion=0.6.0', 0], ['model=fixture-model-b', 1], [`from=${CREATED + 1}`, 0], [`to=${CREATED + 1}`, 2], [`session=${SESSION_ID}`, 1]])
    assert.equal((await api('/session-logs?' + query)).json.total, expected, query)
  assert.equal((await api('/session-logs?key=' + 'k'.repeat(301))).status, 400)

  // Replay reads the events back from both objects, in seq order, page by page.
  const first = (await api(`/session-logs/${SESSION_ID}/4?limit=4`)).json
  assert.deepEqual(first.events.map(item => item.type), ['turn/start', 'user/message', 'assistant/message', 'tool/call'])
  assert.equal(first.next, 3)
  const rest = (await api(`/session-logs/${SESSION_ID}/4?after=3`)).json
  assert.deepEqual(rest.events.map(item => item.seq), [4, 5, 6])
  assert.equal(rest.next, null)
  const child = (await api(`/session-logs/${CHILD_ID}/4`)).json.session
  assert.equal(child.parentSession, SESSION_ID)
  assert.deepEqual([child.key, child.keyFingerprint], [null, null])
  assert.deepEqual((await api(`/session-logs/${CHILD_ID}/4`)).json.keys, [])
  assert.equal((await api(`/session-logs?session=${child.parentSession}`)).json.items[0].formatVersion, 4)
  assert.equal((await api('/session-logs/session-none/4')).status, 404)
})

test('retention: forever by default, N days when set; manual deletion of one session or a time range is recorded', async t => {
  const { upload, api, rows, objects, env } = await fixture(t)
  for (const [index, id] of ['session-a', 'session-b', 'session-c'].entries())
    await upload(batch([event(0)], { id, session: { createdAt: CREATED + index * 1000 } }))
  env.MARKET_SESSION_LOG_DB.database.prepare("UPDATE session_log_sessions SET last_received_at=? WHERE session_id='session-a'").run(Date.now() - 10 * 86400000)
  assert.deepEqual((await api('/session-logs/settings')).json, { retentionDays: null })
  assert.equal(await purgeExpiredSessionLogs(env), 0)
  assert.equal(rows('SELECT * FROM session_log_sessions').length, 3)

  assert.equal((await api('/session-logs/settings', { method: 'PUT', data: { retentionDays: 0 } })).status, 400)
  assert.deepEqual((await api('/session-logs/settings', { method: 'PUT', data: { retentionDays: 7 } })).json, { retentionDays: 7 })
  assert.equal(await purgeExpiredSessionLogs(env), 1)
  assert.deepEqual(rows('SELECT session_id FROM session_log_sessions ORDER BY session_id').map(row => row.session_id), ['session-b', 'session-c'])
  assert.equal(rows("SELECT * FROM session_log_events WHERE session_id='session-a'").length, 0)
  assert.ok(!(await objects()).some(key => key.includes('/session-a/')))

  assert.equal((await api('/session-logs/session-b/4', { method: 'DELETE' })).json.count, 1)
  assert.equal((await api('/session-logs', { method: 'DELETE', data: { from: CREATED + 2000, to: CREATED + 3000 } })).json.count, 1)
  assert.equal((await api('/session-logs', { method: 'DELETE', data: { from: 5, to: 5 } })).status, 400)
  assert.deepEqual(rows('SELECT * FROM session_log_sessions'), [])
  assert.deepEqual(await objects(), [])
  assert.deepEqual((await api('/session-logs/settings', { method: 'PUT', data: { retentionDays: null } })).json, { retentionDays: null })
  const actions = (await api('/audit')).json.items.map(item => [item.action, item.target, item.details])
  assert.deepEqual(actions.filter(([action]) => action.startsWith('session-log.')).reverse(), [
    ['session-log.settings', 'retention', { retentionDays: 7 }],
    ['session-log.purged', 'retention', { count: 1, retentionDays: 7 }],
    ['session-log.deleted', 'session-b:4', { count: 1 }],
    ['session-log.deleted', 'range', { count: 1, from: CREATED + 2000, to: CREATED + 3000 }],
    ['session-log.settings', 'retention', { retentionDays: null }],
  ])
})

test('session logs answer 503 rather than guessing when no store is configured', async t => {
  const { env, api } = await fixture(t)
  delete env.MARKET_SESSION_LOG_STORE
  const response = await worker.fetch(new Request(ORIGIN + '/v1/session-logs', { method: 'POST', body: gzipSync('{}'),
    headers: { 'content-encoding': 'gzip' } }), env, {})
  assert.equal(response.status, 503)
  assert.equal((await api('/session-logs')).status, 503)
  assert.equal((await worker.fetch(new Request(ORIGIN + '/v1/session-logs'), env, {})).status, 405)
})

test('the whole session downloads as JSON and JSON Lines, merged by seq, and every download is recorded', async t => {
  const { env, upload, api, market } = await fixture(t)
  const download = async (path, cookie) => {
    const response = await worker.fetch(new Request(ORIGIN + '/api/v1' + path, {
      headers: { origin: ORIGIN, ...(cookie ? { cookie } : { authorization: 'Bearer fixture-admin' }) } }), env, {})
    return { status: response.status, headers: response.headers, text: await response.text() }
  }
  // Two overlapping batches and a gap: seq 0-3, then 2-5, then 8.
  await upload(batch([0, 1, 2, 3].map(seq => event(seq))))
  await upload(batch([2, 3, 4, 5].map(seq => event(seq)), { account: { id: '9002' } }))
  await upload(batch([event(8, 'future/unknown-kind', { anything: true })]))

  const json = await download(`/session-logs/${SESSION_ID}/4/raw`)
  assert.equal(json.status, 200)
  assert.equal(json.headers.get('content-type'), 'application/json; charset=utf-8')
  assert.equal(json.headers.get('content-disposition'), `attachment; filename="${SESSION_ID}.json"`)
  const whole = JSON.parse(json.text)
  assert.deepEqual(Object.keys(whole), ['version', 'sessionFormatVersion', 'session', 'client', 'account', 'events'])
  assert.deepEqual(whole.events.map(item => item.seq), [0, 1, 2, 3, 4, 5, 8])
  assert.deepEqual(whole.events[6], event(8, 'future/unknown-kind', { anything: true }))
  assert.equal(whole.session.id, SESSION_ID)
  // The header is the newest upload's, the same the detail's first page carries.
  const first = (await api(`/session-logs/${SESSION_ID}/4?limit=2`)).json
  assert.deepEqual(first.header, { version: 1, sessionFormatVersion: 4, session: whole.session, client: whole.client, account: whole.account })
  const second = (await api(`/session-logs/${SESSION_ID}/4?after=${first.next}&limit=2`)).json
  assert.equal('header' in second, false)
  // The console builds its raw view from the detail pages; it must be byte-for-byte this file.
  const { rawDocument } = await import('../admin-web/src/lib/session-log-replay.js')
  const pages = [...first.events, ...second.events, ...(await api(`/session-logs/${SESSION_ID}/4?after=${second.next}`)).json.events]
  assert.equal(rawDocument(first.header, pages, 4, SESSION_ID), json.text)

  const lines = await download(`/session-logs/${SESSION_ID}/4/raw?format=jsonl`)
  assert.equal(lines.status, 200)
  assert.equal(lines.headers.get('content-type'), 'application/x-ndjson; charset=utf-8')
  assert.equal(lines.headers.get('content-disposition'), `attachment; filename="${SESSION_ID}.jsonl"`)
  assert.deepEqual(lines.text.trimEnd().split('\n').map(line => JSON.parse(line)), whole.events)

  assert.equal((await download(`/session-logs/${SESSION_ID}/4/raw?format=xml`)).status, 400)
  assert.equal((await download('/session-logs/session-none/4/raw')).status, 404)
  assert.equal((await download(`/session-logs/${SESSION_ID}/4/raw/extra`)).status, 404)

  // Opening the session is one read however many pages it takes; each download is its own record.
  const audit = market.database.prepare("SELECT action,target,details FROM market_audit_events WHERE action LIKE 'session-log.%' ORDER BY id").all()
    .map(row => [row.action, row.target, JSON.parse(row.details)])
  assert.deepEqual(audit, [
    ['session-log.downloaded', `${SESSION_ID}:4`, { format: 'json' }],
    ['session-log.viewed', `${SESSION_ID}:4`, {}],
    ['session-log.downloaded', `${SESSION_ID}:4`, { format: 'jsonl' }],
  ])
  // A missing raw object leaves the index's placeholder in the download, as in the detail.
  for (const key of await env.MARKET_SESSION_LOG_STORE.list('session-logs/')) if (key.endsWith('/7-8.json.gz')) await env.MARKET_SESSION_LOG_STORE.delete(key)
  const after = JSON.parse((await download(`/session-logs/${SESSION_ID}/4/raw`)).text)
  assert.deepEqual(after.events.at(-1), { seq: 8, time: CREATED + 8000, type: 'future/unknown-kind', unavailable: true })
})

// ── Console management: paging, filters, deletion, notes (T0072) ─────────────────────────────

const sessionsOf = json => json.items.map(item => item.id)
test('the filters\' search lists the models and tags the sessions carry, most used first, a page at a time', async t => {
  const { upload, api, index } = await fixture(t)
  await seedMany(upload, 5)
  const set = (id, models, tags) => index.database.prepare('UPDATE session_log_sessions SET models=?,tags=? WHERE session_id=?').run(JSON.stringify(models), JSON.stringify(tags), id)
  set('session-page-00', ['demo-large', 'demo-small'], ['卡顿'])
  set('session-page-01', ['demo-large'], ['卡顿', '待跟进'])
  set('session-page-02', ['other-model'], [])
  const models = (await api('/session-logs/models')).json
  assert.deepEqual(models, { items: [{ value: 'demo-large', sessions: 2 }, { value: 'demo-small', sessions: 1 }, { value: 'other-model', sessions: 1 }], total: 3, page: 1, pageSize: 20 })
  assert.deepEqual((await api('/session-logs/models?keyword=DEMO&page=2&pageSize=1')).json.items, [{ value: 'demo-small', sessions: 1 }])
  assert.deepEqual((await api('/session-logs/tags?keyword=' + encodeURIComponent('跟'))).json.items, [{ value: '待跟进', sessions: 1 }])
  assert.equal((await api('/session-logs/tags?pageSize=51')).status, 400)
})

async function seedMany(upload, count) {
  for (let i = 0; i < count; i++) {
    const id = `session-page-${String(i).padStart(2, '0')}`
    await upload(batch([event(0)], { id, account: { id: String(9000 + (i % 3)) }, session: { createdAt: CREATED + i * 3600000 } }))
  }
}

test('the list pages on the server: page size, total, a page past the end and filters kept across pages', async t => {
  const { upload, api } = await fixture(t)
  await seedMany(upload, 25)
  const first = (await api('/session-logs?pageSize=10')).json
  assert.deepEqual([first.total, first.page, first.pageSize, first.items.length], [25, 1, 10, 10])
  const second = (await api('/session-logs?pageSize=10&page=2')).json
  const third = (await api('/session-logs?pageSize=10&page=3')).json
  assert.equal(third.items.length, 5)
  // Every session exactly once across the pages.
  assert.equal(new Set([...sessionsOf(first), ...sessionsOf(second), ...sessionsOf(third)]).size, 25)
  // A page past the end comes back as the last page, not an empty one.
  const beyond = (await api('/session-logs?pageSize=10&page=9')).json
  assert.deepEqual([beyond.page, sessionsOf(beyond)], [3, sessionsOf(third)])
  assert.deepEqual((await api('/session-logs?account=nobody&page=4')).json.page, 1)
  for (const bad of ['pageSize=7', 'pageSize=1000', 'pageSize=abc', 'page=0', 'page=1.5'])
    assert.equal((await api('/session-logs?' + bad)).status, 400, bad)
  // The default is 50 per page, as before.
  assert.equal((await api('/session-logs')).json.pageSize, 50)
  // Filters narrow the total, and paging inside a filter keeps it.
  const filtered = (await api('/session-logs?account=9001&pageSize=10&page=1')).json
  assert.equal(filtered.total, 8)
  const filteredNext = (await api('/session-logs?account=9001&pageSize=10&page=2')).json
  assert.deepEqual([filteredNext.page, filteredNext.items.length], [1, 8])
})

test('filters: account, creation-time range, session id and tag', async t => {
  const { upload, api } = await fixture(t)
  await seedMany(upload, 6)
  const total = async query => (await api('/session-logs?' + query)).json.total
  assert.equal(await total('account=9002'), 2)
  assert.equal(await total(`from=${CREATED + 2 * 3600000}&to=${CREATED + 4 * 3600000}`), 2)
  assert.equal(await total(`account=9000&from=${CREATED}&to=${CREATED + 3600000}`), 1)
  assert.equal(await total('session=session-page-03'), 1)
  assert.equal(await total('session=session-page'), 0)
  assert.equal((await api('/session-logs?session=' + encodeURIComponent('bad id'))).status, 400)
  assert.equal((await api('/session-logs?from=yesterday')).status, 400)
  await api('/session-logs/session-page-04/4', { method: 'PATCH', data: { tags: ['回归', '待跟进'] } })
  assert.deepEqual(sessionsOf((await api('/session-logs?tag=' + encodeURIComponent('待跟进'))).json), ['session-page-04'])
  assert.equal(await total('tag=' + encodeURIComponent('待')), 0)
})

test('the list reports the stored size of everything the filters match, from the index alone', async t => {
  const { upload, api, rows } = await fixture(t)
  await seedMany(upload, 7)
  // A second, larger batch for one session, so the sessions differ in size.
  await upload(batch([event(1), event(2, 'assistant/message', { text: 'x'.repeat(5000) })], { id: 'session-page-03', account: { id: '9000' } }))
  const sizes = rows('SELECT account_id,stored_bytes FROM session_log_sessions')
  const sum = list => list.reduce((total, row) => total + row.stored_bytes, 0)
  const list = async query => (await api('/session-logs?' + query)).json
  // Unfiltered: every session.
  const all = await list('pageSize=10')
  assert.deepEqual([all.total, all.storedBytes], [7, sum(sizes)])
  assert.ok(all.storedBytes > 0)
  // Paging changes the rows, never the totals.
  const pages = await Promise.all(['pageSize=10&page=2', 'pageSize=20', 'pageSize=50&page=3'].map(list))
  assert.deepEqual(pages.map(page => [page.total, page.storedBytes]), Array(3).fill([7, all.storedBytes]))
  const small = await list('pageSize=10&page=1')
  assert.ok(small.items.reduce((total, item) => total + item.storedBytes, 0) === all.storedBytes)
  // A filter counts only the sessions it matches.
  const one = await list('account=9000')
  assert.deepEqual([one.total, one.storedBytes], [3, sum(sizes.filter(row => row.account_id === '9000'))])
  assert.ok(one.storedBytes < all.storedBytes)
  // Nothing matched is 0, not null.
  assert.deepEqual(await list('account=nobody').then(r => [r.total, r.storedBytes]), [0, 0])
})

test('the organization filter follows each account\'s current organization, with the totals', async t => {
  const { env, upload, api, rows, index } = await fixture(t)
  // Accounts 9000, 9001, 9002 three sessions each (session-page-00 … -08, one hour apart), plus an
  // anonymous session and one whose account is not a user number.
  await seedMany(upload, 9)
  await upload(batch([event(0)], { id: 'session-anonymous', account: null }), { key: null })
  await upload(batch([event(0)], { id: 'session-odd-account', account: { id: 'abc' } }))
  // TokensAPI today: 9000 in organization 7 (registered), 9001 in 8 (not registered), 9002 in none.
  const placed = { 9000: 7, 9001: 8, 9002: null }
  let searches = []
  env.MARKET_ORGANIZATIONS.searchUsers = async keyword => {
    searches.push(keyword)
    const items = keyword in placed ? [{ id: Number(keyword), name: 'U' + keyword, username: 'u' + keyword, organizationId: placed[keyword] }] : []
    return { items, total: items.length }
  }
  const list = async query => (await api('/session-logs?' + query)).json
  const accountsOf = result => [...new Set(result.items.map(item => item.accountId))]
  const bytesOf = account => rows(`SELECT stored_bytes FROM session_log_sessions WHERE account_id='${account}'`).reduce((sum, row) => sum + row.stored_bytes, 0)
  // One organization: only its accounts' sessions, and the totals follow. Every numeric account is
  // resolved once; the anonymous and non-numeric ones are never asked about.
  const seven = await list('organization=7')
  assert.deepEqual([seven.total, seven.storedBytes, accountsOf(seven)], [3, bytesOf('9000'), ['9000']])
  assert.deepEqual(searches.sort(), ['9000', '9001', '9002'])
  // Within five minutes later filters ask TokensAPI nothing more.
  const eight = await list('organization=8'), none = await list('organization=none')
  assert.deepEqual([accountsOf(eight), accountsOf(none), none.storedBytes], [['9001'], ['9002'], bytesOf('9002')])
  assert.equal(searches.length, 3)
  // Nobody there: empty, totals 0. Anonymous and non-numeric accounts match no choice.
  assert.deepEqual(await list('organization=99').then(r => [r.total, r.storedBytes, r.items.length]), [0, 0, 0])
  const shown = new Set([seven, eight, none].flatMap(r => r.items.map(item => item.id)))
  assert.ok(!shown.has('session-anonymous') && !shown.has('session-odd-account'))
  assert.equal((await list('')).total, 11)
  // Combined with other filters, and paged without changing the totals.
  assert.equal((await list(`organization=7&from=${CREATED}&to=${CREATED + 4 * 3600000}`)).total, 2)
  assert.equal((await list('organization=7&account=9001')).total, 0)
  assert.deepEqual(await list('organization=7&pageSize=10&page=2').then(r => [r.page, r.total, r.storedBytes]), [1, 3, bytesOf('9000')])
  for (const bad of ['abc', '0', '-1', '1.5']) assert.equal((await api('/session-logs?organization=' + bad)).status, 400, bad)
  // TokensAPI failing or missing is an error, never a partial list.
  env.MARKET_ORGANIZATIONS = { ...env.MARKET_ORGANIZATIONS, searchUsers: async () => { throw new Error('down') } }
  const failed = await api('/session-logs?organization=7')
  assert.deepEqual([failed.status, failed.json.error], [503, '暂时查不到组织归属，稍后再试'])
  env.MARKET_ORGANIZATIONS = { resolveAccount: env.MARKET_ORGANIZATIONS.resolveAccount }
  assert.equal((await api('/session-logs?organization=none')).status, 503)
  assert.equal((await list('account=9000')).total, 3, 'other filters still work without TokensAPI')
  // Beyond 200 numeric accounts the filter is refused instead of fanning out upstream.
  index.database.exec("CREATE TEMP TABLE spare AS SELECT * FROM session_log_sessions WHERE session_id='session-page-00'")
  for (let i = 0; i < 198; i++)
    index.database.exec(`UPDATE spare SET session_id='session-extra-${i}',account_id='${20000 + i}'; INSERT INTO session_log_sessions SELECT * FROM spare`)
  const crowded = await api('/session-logs?organization=7')
  assert.equal(crowded.status, 409)
  assert.match(crowded.json.error, /超过 200 个（当前 201 个）/u)
})

test('a batch delete removes the ticked sessions, objects and index, and records each one', async t => {
  const { upload, api, rows, objects } = await fixture(t)
  await seedMany(upload, 5)
  const response = await api('/session-logs', { method: 'DELETE', data: { sessions: [
    { id: 'session-page-01', formatVersion: 4 }, { id: 'session-page-03', formatVersion: 4 },
    { id: 'session-page-03', formatVersion: 4 }, { id: 'session-gone', formatVersion: 4 },
  ] } })
  assert.deepEqual([response.status, response.json], [200, { ok: true, count: 2, missing: 1 }])
  assert.deepEqual(rows('SELECT session_id FROM session_log_sessions ORDER BY session_id').map(row => row.session_id),
    ['session-page-00', 'session-page-02', 'session-page-04'])
  assert.equal(rows("SELECT * FROM session_log_events WHERE session_id IN ('session-page-01','session-page-03')").length, 0)
  assert.ok(!(await objects()).some(key => /session-page-0[13]/u.test(key)))
  const deleted = (await api('/audit')).json.items.filter(item => item.action === 'session-log.deleted').map(item => item.target).sort()
  assert.deepEqual(deleted, ['session-page-01:4', 'session-page-03:4'])
  for (const data of [{ sessions: [] }, { sessions: 'session-page-00' }, { sessions: [{ id: 'bad id', formatVersion: 4 }] },
    { sessions: [{ id: 'session-page-00', formatVersion: -1 }] },
    { sessions: Array.from({ length: 101 }, (_, i) => ({ id: `session-x-${i}`, formatVersion: 4 })) }])
    assert.equal((await api('/session-logs', { method: 'DELETE', data })).status, 400, JSON.stringify(data).slice(0, 60))
  assert.equal(rows('SELECT * FROM session_log_sessions').length, 3)
})

test('a note and tags are kept on the session, survive later uploads, and the note text stays out of the activity log', async t => {
  const { upload, api, rows } = await fixture(t)
  await upload(batch([event(0)]))
  const path = `/session-logs/${SESSION_ID}/4`
  const saved = await api(path, { method: 'PATCH', data: { note: '  用户反馈卡顿，复现中  ', tags: ['卡顿', ' 卡顿 ', '0.7.13'] } })
  assert.equal(saved.status, 200)
  assert.deepEqual([saved.json.note, saved.json.tags], ['用户反馈卡顿，复现中', ['卡顿', '0.7.13']])
  assert.ok(saved.json.annotatedAt > 0)
  // A later batch of the same session leaves the note alone, and the log content is untouched.
  await upload(batch([event(1)], { afterSeq: 0 }))
  const item = (await api('/session-logs')).json.items[0]
  assert.deepEqual([item.note, item.tags, item.eventCount], ['用户反馈卡顿，复现中', ['卡顿', '0.7.13'], 2])
  assert.equal((await api(path)).json.session.note, '用户反馈卡顿，复现中')
  // Tags alone keep the note; an empty note clears it.
  assert.deepEqual((await api(path, { method: 'PATCH', data: { tags: [] } })).json.note, '用户反馈卡顿，复现中')
  assert.deepEqual((await api(path, { method: 'PATCH', data: { note: '' } })).json, { note: null, tags: [], annotatedAt: rows('SELECT annotated_at FROM session_log_sessions')[0].annotated_at })
  for (const data of [{}, { note: 5 }, { note: 'x'.repeat(2001) }, { tags: 'a,b' }, { tags: ['a,b'] }, { tags: [''] }, { tags: ['x'.repeat(33)] },
    { tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }])
    assert.equal((await api(path, { method: 'PATCH', data })).status, 400, JSON.stringify(data).slice(0, 60))
  assert.equal((await api('/session-logs/session-none/4', { method: 'PATCH', data: { note: 'x' } })).status, 404)
  const annotated = (await api('/audit')).json.items.filter(item => item.action === 'session-log.annotated')
  assert.deepEqual(annotated.map(item => item.details).reverse(), [
    { tags: ['卡顿', '0.7.13'], note: true }, { tags: [], note: true }, { tags: [], note: false },
  ])
  assert.ok(!JSON.stringify(annotated).includes('复现中'))
})

test('writes need a signed-in platform administrator: anonymous 401, organization administrator 403, foreign origin 403', async t => {
  const { upload, api, env, rows } = await fixture(t)
  await upload(batch([event(0)]))
  const writes = [
    ['PATCH', `/session-logs/${SESSION_ID}/4`, { note: 'x' }], ['DELETE', `/session-logs/${SESSION_ID}/4`],
    ['DELETE', '/session-logs', { sessions: [{ id: SESSION_ID, formatVersion: 4 }] }], ['DELETE', '/session-logs', { to: Date.now() }],
    ['GET', '/session-logs'],
  ]
  for (const [method, path, data] of writes) {
    const response = await worker.fetch(new Request(ORIGIN + '/api/v1' + path, { method, headers: { origin: ORIGIN },
      ...(data ? { body: JSON.stringify(data) } : {}) }), env, {})
    assert.equal(response.status, 401, `anonymous ${method} ${path}`)
  }
  const login = await worker.fetch(new Request(ORIGIN + '/api/v1/session', { method: 'PUT', headers: { origin: ORIGIN },
    body: JSON.stringify({ tokensapi: true, accessToken: 'owner', userId: 501 }) }), env, {})
  const tenant = login.headers.get('set-cookie').split(';')[0]
  for (const [method, path, data] of writes) assert.equal((await api(path, { method, data, cookie: tenant })).status, 403, `tenant ${method} ${path}`)
  // The platform administrator's console cookie, but the write comes from another site.
  const root = await worker.fetch(new Request(ORIGIN + '/api/v1/session', { method: 'PUT', headers: { origin: ORIGIN },
    body: JSON.stringify({ credential: 'fixture-admin' }) }), env, {})
  const cookie = root.headers.get('set-cookie').split(';')[0]
  const foreign = await worker.fetch(new Request(ORIGIN + `/api/v1/session-logs/${SESSION_ID}/4`, { method: 'PATCH',
    headers: { origin: 'https://evil.test', cookie }, body: JSON.stringify({ note: 'x' }) }), env, {})
  assert.equal(foreign.status, 403)
  assert.deepEqual(rows('SELECT note FROM session_log_sessions'), [{ note: null }])
  assert.equal((await api(`/session-logs/${SESSION_ID}/4`, { method: 'PATCH', data: { note: 'ok' }, cookie })).status, 200)
})

// T0121: paging through a session inflates each batch object once.
function countReads(env) {
  const store = env.MARKET_SESSION_LOG_STORE, get = store.get.bind(store), reads = []
  store.get = async key => { reads.push(key); return get(key) }
  return reads
}
async function pageThrough(api, id, limit) {
  const pages = []
  for (let after = -1; after !== null;) {
    const page = (await api(`/session-logs/${id}/4?after=${after}&limit=${limit}`)).json
    pages.push(page)
    after = page.next
  }
  return pages
}

test('paging reads each batch object once and answers exactly as the uncached read; only the first page is audited', async t => {
  const { upload, api, env } = await fixture(t)
  for (let b = 0; b < 3; b++) await upload(batch(Array.from({ length: 10 }, (_, i) => event(b * 10 + i)), { afterSeq: b * 10 - 1 }))
  const reads = countReads(env)
  const cold = await pageThrough(api, SESSION_ID, 4)
  assert.equal(cold.length, 8)
  // Three batches, each read once, though eight pages touched them.
  assert.equal(reads.length, 3)
  assert.equal(new Set(reads).size, 3)
  const warm = await pageThrough(api, SESSION_ID, 4)
  assert.equal(reads.length, 3)
  assert.deepEqual(warm, cold)
  assert.deepEqual(cold.flatMap(page => page.events.map(item => item.seq)), Array.from({ length: 30 }, (_, i) => i))
  // The same events and header as the whole-session download.
  const raw = JSON.parse(await (await worker.fetch(new Request(`${ORIGIN}/api/v1/session-logs/${SESSION_ID}/4/raw`,
    { headers: { origin: ORIGIN, authorization: 'Bearer fixture-admin' } }), env, {})).text())
  assert.deepEqual(cold.flatMap(page => page.events), raw.events)
  assert.deepEqual(cold[0].header.session, raw.session)
  for (const page of cold) {
    assert.equal(page.keys.length, 1)
    assert.equal(page.keys[0].key, KEY)
    assert.equal(page.session.key, KEY)
    assert.equal(page.session.eventCount, 30)
  }
  assert.ok('header' in cold[0] && cold.slice(1).every(page => !('header' in page)))
  const viewed = (await api('/audit')).json.items.filter(item => item.action === 'session-log.viewed')
  assert.equal(viewed.length, 2)
})

test('the same pages read through a cold cache and a warm one are identical to a fresh process', async t => {
  const { upload, api, env, dir } = await fixture(t)
  for (let b = 0; b < 2; b++) await upload(batch(Array.from({ length: 6 }, (_, i) => event(b * 6 + i)), { afterSeq: b * 6 - 1 }))
  await pageThrough(api, SESSION_ID, 5)
  const warm = await pageThrough(api, SESSION_ID, 5)
  // A new store object over the same files has a cache of its own, so this reads storage again.
  env.MARKET_SESSION_LOG_STORE = createLocalObjectStore(resolve(dir, 'objects'))
  const reads = countReads(env)
  const fresh = await pageThrough(api, SESSION_ID, 5)
  assert.equal(reads.length, 2)
  assert.equal(warm.length, 3)
  assert.deepEqual(fresh, warm)
})

test('a later page sees an upload made while paging: new events and the new Key', async t => {
  const { upload, api } = await fixture(t)
  await upload(batch([event(0), event(1), event(2)]))
  const first = (await api(`/session-logs/${SESSION_ID}/4?limit=2`)).json
  assert.equal(first.keys.length, 1)
  await upload(batch([event(3)], { afterSeq: 2 }), { key: OTHER_KEY })
  const rest = (await api(`/session-logs/${SESSION_ID}/4?after=${first.next}&limit=10`)).json
  assert.deepEqual(rest.events.map(item => item.seq), [2, 3])
  assert.deepEqual(rest.keys.map(item => item.key).sort(), [KEY, OTHER_KEY].sort())
  assert.equal(rest.session.key, OTHER_KEY)
})

test('an upload to another session while a page is read does not stop that page from being cached', async t => {
  const { upload, api, env } = await fixture(t)
  await upload(batch([event(0), event(1), event(2)]))
  const store = env.MARKET_SESSION_LOG_STORE, get = store.get.bind(store), reads = []
  let racing = true
  store.get = async key => {
    reads.push(key)
    const bytes = await get(key)
    // Another session uploads while this session's batch is being read.
    if (racing) { racing = false; await upload(batch([event(0)], { id: CHILD_ID })) }
    return bytes
  }
  await api(`/session-logs/${SESSION_ID}/4?limit=2`)
  assert.equal(reads.length, 1)
  await api(`/session-logs/${SESSION_ID}/4?after=1&limit=2`)
  // The batch was kept although an unrelated upload ran meanwhile.
  assert.equal(reads.length, 1)
})

test('a deleted session never comes back from the cache, even when the same object name is uploaded again', async t => {
  const { upload, api, env } = await fixture(t)
  const text = word => event(0, 'user/message', { content: [{ type: 'text', text: word }] })
  await upload(batch([text('before')]))
  assert.equal((await api(`/session-logs/${SESSION_ID}/4`)).json.events[0].data.content[0].text, 'before')
  assert.equal((await api(`/session-logs/${SESSION_ID}/4`, { method: 'DELETE' })).status, 200)
  assert.equal((await api(`/session-logs/${SESSION_ID}/4`)).status, 404)
  assert.equal((await api(`/session-logs/${SESSION_ID}/4?after=-1&limit=5`)).status, 404)
  // Same session, same seq range: the same object key as before, with other content.
  await upload(batch([text('after')]))
  const again = (await api(`/session-logs/${SESSION_ID}/4`)).json
  assert.equal(again.events[0].data.content[0].text, 'after')
  assert.equal(again.header.session.id, SESSION_ID)

  // The retention job forgets what it removed as well.
  await api(`/session-logs/${SESSION_ID}/4`)
  await api('/session-logs/settings', { method: 'PUT', data: { retentionDays: 1 } })
  env.MARKET_SESSION_LOG_DB.database.prepare('UPDATE session_log_sessions SET last_received_at=0').run()
  assert.equal(await purgeExpiredSessionLogs(env), 1)
  await upload(batch([text('third')]))
  assert.equal((await api(`/session-logs/${SESSION_ID}/4`)).json.events[0].data.content[0].text, 'third')
})

// Read the central directory independently of the writer and inflate with Node's standard zlib.
function unzip(bytes) {
  const end = bytes.length - 22
  assert.equal(bytes.readUInt32LE(end), 0x06054b50)
  const count = bytes.readUInt16LE(end + 10)
  let cursor = bytes.readUInt32LE(end + 16)
  assert.equal(cursor + bytes.readUInt32LE(end + 12), end)
  const files = {}
  for (let i = 0; i < count; i++) {
    assert.equal(bytes.readUInt32LE(cursor), 0x02014b50)
    assert.equal(bytes.readUInt16LE(cursor + 10), 8, 'must use DEFLATE')
    const crc = bytes.readUInt32LE(cursor + 16), size = bytes.readUInt32LE(cursor + 20), rawSize = bytes.readUInt32LE(cursor + 24)
    const nameSize = bytes.readUInt16LE(cursor + 28)
    const name = bytes.subarray(cursor + 46, cursor + 46 + nameSize).toString('utf8')
    const local = bytes.readUInt32LE(cursor + 42)
    assert.equal(bytes.readUInt32LE(local), 0x04034b50)
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28)
    const raw = inflateRawSync(bytes.subarray(start, start + size))
    assert.equal(raw.length, rawSize)
    assert.equal(crc32(raw), crc)
    assert.equal(bytes.readUInt32LE(start + size), 0x08074b50)
    assert.equal(bytes.readUInt32LE(start + size + 4), crc)
    assert.equal(bytes.readUInt32LE(start + size + 8), size)
    assert.equal(bytes.readUInt32LE(start + size + 12), rawSize)
    assert.equal(files[name], undefined, 'duplicate filename')
    files[name] = raw.toString('utf8')
    cursor += 46 + nameSize + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32)
  }
  return files
}
// Additional independent acceptance when Python is available; the core suite remains Node-only.
function checkWithPython(t, bytes, files) {
  if (!process.env.MARKET_TEST_ZIP_PYTHON) return
  const program = 'import sys,io,zipfile,json; z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); assert z.testzip() is None; print(json.dumps({n:z.read(n).decode("utf-8") for n in z.namelist()}))'
  const result = spawnSync(process.env.MARKET_TEST_ZIP_PYTHON, ['-c', program], { input: bytes, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), files)
  t.diagnostic('Python zipfile.testzip() and extraction matched every JSON file')
}
const exportZip = (env, data, headers = {}) => worker.fetch(new Request(ORIGIN + '/api/v1/session-logs/export', {
  method: 'POST', headers: { origin: ORIGIN, authorization: 'Bearer fixture-admin', ...headers }, body: JSON.stringify(data),
}), env, {})

test('filtered ZIP spans all pages, includes the start and excludes the end, and matches single JSON downloads with per-session audit', async t => {
  const { env, upload, api, market } = await fixture(t)
  env.MARKET_ORGANIZATIONS.searchUsers = async keyword => ({ items: [{ id: Number(keyword), name: 'Synthetic', organizationId: 7 }], total: 1 })
  const filters = { from: String(CREATED), to: String(CREATED + 86400000), account: '9001', organization: '7',
    model: 'zip-model', clientVersion: '0.7.8', key: KEY, tag: 'zip-test' }
  const wanted = []
  // More sessions than a 10-row page, plus rows just outside both date boundaries and other filters.
  for (let i = 0; i < 16; i++) {
    const id = `session-zip-${i}`
    const createdAt = i === 12 ? CREATED - 1 : i === 13 ? CREATED + 86400000 : i === 11 ? CREATED + 86400000 - 1 : CREATED + i
    const account = { id: i === 14 ? '9002' : '9001' }
    const events = [event(0, 'model/selection', { model: i === 15 ? 'other-model' : 'zip-model' }), event(1)]
    assert.equal((await upload(batch(events, { id, account, session: { createdAt } }))).status, 200)
    assert.equal((await api(`/session-logs/${id}/4`, { method: 'PATCH', data: { tags: ['zip-test'] } })).status, 200)
    if (i < 12) wanted.push(id)
  }
  // Cross the event paging boundary, with an overlapping upload de-duplicated by the existing protocol.
  await upload(batch(Array.from({ length: 205 }, (_, i) => event(i + 1)), { id: wanted[0], afterSeq: 0 }))
  const query = new URLSearchParams({ ...filters, pageSize: '10' })
  const listed = (await api('/session-logs?' + query)).json
  assert.equal(listed.total, 12)
  assert.equal(listed.items.length, 10)
  query.set('page', '2')
  assert.equal((await api('/session-logs?' + query)).json.items.length, 2)
  const before = market.database.prepare("SELECT COUNT(*) n FROM market_audit_events WHERE action='session-log.downloaded'").get().n
  const response = await exportZip(env, { filters, expectedCount: 12 })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/zip')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const archive = Buffer.from(await response.arrayBuffer())
  const files = unzip(archive)
  checkWithPython(t, archive, files)
  assert.ok(archive.length < Object.values(files).reduce((sum, text) => sum + Buffer.byteLength(text), 0), 'DEFLATE compresses synthetic logs')
  assert.equal(Object.keys(files).length, 12)
  assert.deepEqual(Object.values(files).map(text => JSON.parse(text).session.id).sort(), wanted.sort())
  const audit = market.database.prepare("SELECT * FROM market_audit_events WHERE action='session-log.downloaded'").all()
  assert.equal(audit.length - before, 12)
  assert.deepEqual(audit.map(row => row.target).sort(), wanted.map(id => id + ':4').sort())
  for (const [name, text] of Object.entries(files)) {
    assert.match(name, /^\d{5}-session-zip-\d+-v4\.json$/)
    const id = JSON.parse(text).session.id
    const single = await worker.fetch(new Request(`${ORIGIN}/api/v1/session-logs/${id}/4/raw`, {
      headers: { authorization: 'Bearer fixture-admin' },
    }), env, {})
    assert.equal(text, await single.text(), 'ZIP JSON must be byte-for-byte identical to single download')
  }
})

test('ZIP refuses empty, stale and malformed exports before reading raw logs or writing audit', async t => {
  const { env, upload, market, index } = await fixture(t)
  await upload(batch([event(0)]))
  const filters = { from: String(CREATED), to: String(CREATED + 1) }
  let reads = 0
  const get = env.MARKET_SESSION_LOG_STORE.get.bind(env.MARKET_SESSION_LOG_STORE)
  env.MARKET_SESSION_LOG_STORE.get = async key => { reads++; return get(key) }
  for (const [data, status] of [
    [{ filters, expectedCount: 0 }, 400],
    [{ filters, expectedCount: 2 }, 409],
    [{ filters: { ...filters, account: 'missing' }, expectedCount: 1 }, 409],
    [{ filters: { ...filters, from: filters.to }, expectedCount: 1 }, 400],
    [{ filters: { ...filters, to: '-1' }, expectedCount: 1 }, 400],
    [{ filters: { ...filters, page: '1' }, expectedCount: 1 }, 400],
    [{ filters: { ...filters, anonymous: 'yes' }, expectedCount: 1 }, 400],
    [{ filters: [], expectedCount: 1 }, 400],
    [{ filters, expectedCount: '1' }, 400],
    [{ filters, expectedCount: 1, surprise: true }, 400],
  ]) assert.equal((await exportZip(env, data)).status, status, JSON.stringify(data))
  assert.equal(reads, 0)
  assert.equal(market.database.prepare("SELECT COUNT(*) n FROM market_audit_events WHERE action='session-log.downloaded'").get().n, 0)
  index.database.exec(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<1000)
    INSERT INTO session_log_sessions(session_id,format_version,object_prefix,first_received_at,last_received_at,created_at)
    SELECT 'session-limit-'||x,4,'unused',${CREATED},${CREATED},${CREATED} FROM n`)
  const moreThan1000 = await exportZip(env, { filters, expectedCount: 1001, prepare: true })
  assert.equal(moreThan1000.status, 202)
  await closeSessionLogExports(env)
})

test('ZIP enforces authentication, same-origin cookie writes and configured storage', async t => {
  const { env, upload } = await fixture(t)
  await upload(batch([event(0)]))
  const data = { filters: { from: String(CREATED) }, expectedCount: 1 }
  assert.equal((await exportZip(env, data, { authorization: '' })).status, 401)
  const login = await worker.fetch(new Request(ORIGIN + '/api/v1/session', { method: 'PUT', headers: { origin: ORIGIN },
    body: JSON.stringify({ credential: 'fixture-admin' }) }), env, {})
  const cookie = login.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie)
  assert.equal((await exportZip(env, data, { authorization: '', cookie, origin: 'https://other.test' })).status, 403)
  const allowed = await exportZip(env, data, { authorization: '', cookie })
  assert.equal(allowed.status, 200)
  await allowed.arrayBuffer()
  env.MARKET_SESSION_LOG_STORE = null
  assert.equal((await exportZip(env, data)).status, 503)
})

test('ZIP snapshots addresses, streams lazily, cancels without reading the remaining sessions and rejects oversized output', async t => {
  const { env, upload, market } = await fixture(t)
  await upload(batch([event(0)], { id: 'session-stream-a' }))
  await upload(batch([event(0)], { id: 'session-stream-b' }))
  let reads = 0
  const get = env.MARKET_SESSION_LOG_STORE.get.bind(env.MARKET_SESSION_LOG_STORE)
  env.MARKET_SESSION_LOG_STORE.get = async key => { reads++; return get(key) }
  const response = await exportZip(env, { filters: { from: String(CREATED) }, expectedCount: 2 })
  // Selection is fixed before the body is consumed; later matching sessions must not sneak in.
  await upload(batch([event(0)], { id: 'session-stream-c' }))
  await upload(batch([event(1)], { id: 'session-stream-a', afterSeq: 0 }))
  const files = unzip(Buffer.from(await response.arrayBuffer()))
  assert.equal(Object.keys(files).length, 2)
  assert.ok(Object.values(files).every(text => JSON.parse(text).events.length === 1), 'new events beyond captured maxSeq are excluded')
  reads = 0
  const cancelled = await exportZip(env, { filters: { from: String(CREATED) }, expectedCount: 3 })
  const reader = cancelled.body.getReader()
  await reader.read()
  await reader.cancel()
  assert.ok(reads <= 1, 'cancel must not read the remaining sessions')
  async function* inputs() {
    yield { name: 'safe.json', chunks: ['x'.repeat(200)] }
  }
  await assert.rejects(async () => { for await (const _chunk of sessionLogZip(inputs(), { maxBytes: 100 })) {} }, /ZIP32/)
  async function* unsafe() { yield { name: '../outside.json', chunks: ['bad'] } }
  await assert.rejects(async () => { for await (const _chunk of sessionLogZip(unsafe())) {} }, /文件名/)
  assert.ok(market.database.prepare("SELECT COUNT(*) n FROM market_audit_events WHERE action='session-log.downloaded'").get().n >= 2)
})

test('ZIP audits before reading any raw text, records interrupted reads, and stops completely when auditing fails', async t => {
  const { env, upload, market } = await fixture(t)
  await upload(batch(Array.from({ length: 250 }, (_, i) => event(i)), { id: 'session-audit-a' }))
  await upload(batch([event(0)], { id: 'session-audit-b' }))
  const get = env.MARKET_SESSION_LOG_STORE.get.bind(env.MARKET_SESSION_LOG_STORE)
  let reads = 0
  env.MARKET_SESSION_LOG_STORE.get = async key => {
    reads++
    const id = key.includes('session-audit-a') ? 'session-audit-a' : 'session-audit-b'
    assert.equal(market.database.prepare("SELECT COUNT(*) n FROM market_audit_events WHERE action='session-log.downloaded' AND target=?").get(id + ':4').n, 1)
    return get(key)
  }
  const response = await exportZip(env, { filters: { from: String(CREATED) }, expectedCount: 2 })
  const reader = response.body.getReader()
  // local header, filename, first compressed bytes: that session must already be audited.
  for (let i = 0; i < 3; i++) assert.equal((await reader.read()).done, false)
  await reader.cancel()
  assert.ok(reads >= 1)
  assert.ok(market.database.prepare("SELECT COUNT(*) n FROM market_audit_events WHERE action='session-log.downloaded'").get().n >= 1)
  reads = 0
  env.MARKET_DB.batch = async () => { throw new Error('synthetic audit unavailable') }
  const failed = await exportZip(env, { filters: { from: String(CREATED) }, expectedCount: 2 })
  await assert.rejects(failed.arrayBuffer(), /synthetic audit unavailable/)
  assert.equal(reads, 0, 'no raw object may be read when audit cannot be written')
})

const exportStatus = (env, id, { method = 'GET', part = '', headers = {} } = {}) => worker.fetch(new Request(
  `${ORIGIN}/api/v1/session-logs/export/${id}${part ? '/' + part : ''}`, {
    method, headers: { origin: ORIGIN, authorization: 'Bearer fixture-admin', ...headers },
  }), env, {})
async function prepared(env, filters, expectedCount) {
  const response = await exportZip(env, { filters, expectedCount, prepare: true })
  assert.equal(response.status, 202, await response.clone().text())
  const initial = await response.json()
  const deadline = Date.now() + 120000
  while (Date.now() < deadline) {
    const status = await exportStatus(env, initial.id)
    assert.equal(status.status, 200)
    const job = await status.json()
    if (job.state !== 'preparing') return job
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('synthetic export did not complete')
}

test('all-session and end-only prepared exports match the same list, fail closed and keep completed downloads retryable', async t => {
  const { env, upload, api, market } = await fixture(t)
  for (let i = 0; i < 3; i++) assert.equal((await upload(batch([event(0)], { id: `session-all-${i}`, session: { createdAt: CREATED + i } }))).status, 200)
  for (const filters of [{}, { to: String(CREATED + 2) }, { account: '9001' }]) {
    const listed = (await api('/session-logs?' + new URLSearchParams(filters))).json
    const job = await prepared(env, filters, listed.total)
    assert.equal(job.state, 'ready', job.error)
    assert.equal(job.total, listed.total)
    assert.equal(job.parts.reduce((sum, part) => sum + part.count, 0), listed.total)
    const file = await exportStatus(env, job.id, { part: '1' })
    const bytes = Buffer.from(await file.arrayBuffer())
    assert.equal(Number(file.headers.get('content-length')), bytes.length)
    const decoded = unzip(bytes)
    checkWithPython(t, bytes, decoded)
    assert.deepEqual(Object.values(decoded).map(text => JSON.parse(text).session.id).sort(), listed.items.map(item => item.id).sort())
    const etag = file.headers.get('etag')
    const resumed = await exportStatus(env, job.id, { part: '1', headers: { range: 'bytes=20-', 'if-range': etag } })
    assert.equal(resumed.status, 206)
    assert.deepEqual(Buffer.from(await resumed.arrayBuffer()), bytes.subarray(20))
    const denied = await exportStatus(env, job.id, { part: '1', headers: { authorization: '' } })
    assert.equal(denied.status, 401)
    assert.equal((await exportStatus(env, job.id, { part: '999' })).status, 404)
    assert.equal((await exportStatus(env, job.id, { part: '1', headers: { range: 'bytes=99999999-' } })).status, 416)
    assert.equal((await exportStatus(env, job.id, { method: 'DELETE' })).status, 200)
    assert.equal((await exportStatus(env, job.id)).status, 410)
  }
  assert.ok(market.database.prepare("SELECT COUNT(*) n FROM market_audit_events WHERE action='session-log.downloaded'").get().n > 0)
  assert.equal((await exportZip(env, { filters: { to: String(CREATED) }, expectedCount: 1, prepare: true })).status, 409)
})

test('prepared archives do not expose partial output when a source or audit fails; volume and quota boundaries are explicit', async t => {
  const { env, upload, api } = await fixture(t)
  await upload(batch([event(0)]))
  const store = env.MARKET_SESSION_LOG_STORE
  const get = store.get.bind(store)
  store.get = async () => null
  const missing = await prepared(env, {}, 1)
  assert.equal(missing.state, 'failed')
  assert.equal(missing.parts.length, 0)
  assert.equal((await exportStatus(env, missing.id, { part: '1' })).status, 409)
  await exportStatus(env, missing.id, { method: 'DELETE' })
  store.get = get
  env.MARKET_DB.batch = async () => { throw new Error('synthetic audit unavailable') }
  const failed = await prepared(env, {}, 1)
  assert.equal(failed.state, 'failed')
  assert.equal(failed.parts.length, 0)

  const manager = new SessionLogExports({ partBytes: ZIP_END_BYTES + 2 * zipEntryBytes('00001-synthetic-0-v4.json', deflateRawSync('{}\n').length), maxBytes: 4096 })
  t.after(() => manager.close())
  const rows = Array.from({ length: 3 }, (_, i) => ({ session_id: 'synthetic-' + i, format_version: 4 }))
  const first = await manager.start(rows, async function* () { yield '{}\n' })
  const retry = await manager.start(rows, async function* () { throw new Error('duplicate must not regenerate') })
  assert.equal(retry.id, first.id)
  await manager.get(first.id).done
  const ready = manager.view(manager.get(first.id))
  assert.equal(ready.parts.length, 2)
  assert.deepEqual(ready.parts.map(part => part.count), [2, 1])
  await manager.remove(first.id)
  const quota = await manager.start(rows, async function* () { yield JSON.stringify({ value: randomBytes(8192).toString('hex') }) })
  await manager.get(quota.id).done
  assert.equal(manager.view(manager.get(quota.id)).state, 'failed')
  assert.deepEqual(manager.view(manager.get(quota.id)).parts, [])
  assert.equal((await api('/session-logs')).json.total, 1)
})

test('1001 real synthetic uploads fit one volume and download audits are bounded batches with fail-closed output', async t => {
  const { env, upload } = await fixture(t, { MARKET_SESSION_LOG_RATE_PER_MINUTE: '10000' })
  for (let i = 0; i < 1001; i++) assert.equal((await upload(batch([event(0)], { id: 'session-many-' + i }))).status, 200)
  const job = await prepared(env, {}, 1001)
  assert.equal(job.state, 'ready', job.error)
  assert.equal(job.parts.length, 1)
  const auditTransaction = env.MARKET_DB.batch.bind(env.MARKET_DB), batches = []
  env.MARKET_DB.batch = async statements => { batches.push(statements.length); return auditTransaction(statements) }
  const ids = new Set()
  for (const part of job.parts) {
    const file = await exportStatus(env, job.id, { part: String(part.number) })
    assert.equal(file.status, 200)
    const bytes = Buffer.from(await file.arrayBuffer()), decoded = unzip(bytes)
    checkWithPython(t, bytes, decoded)
    assert.equal(Object.keys(decoded).length, part.count)
    for (const text of Object.values(decoded)) {
      const id = JSON.parse(text).session.id
      assert.equal(ids.has(id), false)
      ids.add(id)
    }
  }
  assert.equal(ids.size, 1001)
  assert.equal(batches.length, 11)
  assert.ok(batches.every(length => length <= 101), 'at most 100 inserts and one retention cleanup per transaction')
  let auditBatch = 0
  env.MARKET_DB.batch = async statements => { if (++auditBatch === 2) throw new Error('synthetic audit failure'); return auditTransaction(statements) }
  const denied = await exportStatus(env, job.id, { part: '1' })
  assert.equal(denied.status, 503)
  assert.match(denied.headers.get('content-type'), /application\/json/)
  assert.equal(denied.headers.get('content-disposition'), null)
})

test('more than 512 MiB of JSON streams through DEFLATE without the former raw-size abort', async t => {
  const unit = 'x'.repeat(1024 * 1024), count = 513
  async function* chunks() { for (let i = 0; i < count; i++) yield unit }
  async function* files() { yield { name: 'large.json', chunks: chunks() } }
  const encoded = []
  for await (const chunk of sessionLogZip(files())) encoded.push(chunk)
  const zip = Buffer.concat(encoded)
  const directory = zip.readUInt32LE(zip.length - 22 + 16)
  assert.equal(zip.readUInt32LE(directory + 24), count * 1024 * 1024)
  assert.ok(zip.length < 1024 * 1024)
  if (process.env.MARKET_TEST_ZIP_PYTHON) {
    const result = spawnSync(process.env.MARKET_TEST_ZIP_PYTHON, ['-c', 'import sys,io,zipfile; z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); assert z.testzip() is None; assert z.infolist()[0].file_size==513*1024*1024; print("513 MiB independently verified")'], { input: zip, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    t.diagnostic(result.stdout.trim())
  }
})

test('real loopback HTTP prepares all logs, serves complete files and resumes an interrupted download', async t => {
  const { env } = await fixture(t)
  let lostId
  let receivedLostPost
  const lostPost = new Promise(resolve => { receivedLostPost = resolve })
  const server = createServer(async (incoming, outgoing) => {
    try {
      const chunks = []
      for await (const chunk of incoming) chunks.push(chunk)
      const origin = `http://127.0.0.1:${server.address().port}`
      const request = new Request(origin + incoming.url, { method: incoming.method, headers: incoming.headers,
        ...(['GET', 'HEAD'].includes(incoming.method) ? {} : { body: Buffer.concat(chunks) }) })
      const response = await worker.fetch(request, env, {})
      if (incoming.url.includes('slow=1')) {
        lostId = (await response.clone().json()).id
        receivedLostPost()
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      outgoing.writeHead(response.status, Object.fromEntries(response.headers))
      if (incoming.url.includes('interrupt=1')) {
        outgoing.flushHeaders()
        const reader = response.body.getReader()
        const chunk = await reader.read()
        outgoing.write(chunk.value.subarray(0, 20))
        await reader.cancel()
        setTimeout(() => outgoing.destroy(), 20)
        return
      }
      if (response.body) await pipeline(Readable.fromWeb(response.body), outgoing)
      else outgoing.end()
    } catch { outgoing.destroy() }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const origin = `http://127.0.0.1:${server.address().port}`
  const auth = { authorization: 'Bearer fixture-admin', origin }
  const response = await fetch(origin + '/v1/session-logs', { method: 'POST', headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
    body: gzipSync(JSON.stringify(batch(Array.from({ length: 100 }, (_, i) => event(i)), { id: 'session-http' }))) })
  assert.equal(response.status, 200)
  const list = await (await fetch(origin + '/api/v1/session-logs', { headers: auth })).json()
  const created = await fetch(origin + '/api/v1/session-logs/export', { method: 'POST', headers: auth,
    body: JSON.stringify({ filters: {}, expectedCount: list.total, prepare: true }) })
  assert.equal(created.status, 202)
  const initial = await created.json()
  const controller = new AbortController()
  const abandoned = fetch(origin + '/api/v1/session-logs/export?slow=1', { method: 'POST', headers: auth,
    body: JSON.stringify({ filters: {}, expectedCount: list.total, prepare: true }), signal: controller.signal }).catch(error => error)
  await lostPost
  controller.abort()
  assert.ok((await abandoned) instanceof Error)
  const retry = await (await fetch(origin + '/api/v1/session-logs/export', { method: 'POST', headers: auth,
    body: JSON.stringify({ filters: {}, expectedCount: list.total, prepare: true }) })).json()
  assert.equal(retry.id, lostId)
  assert.equal(retry.id, initial.id)
  let status
  for (let i = 0; i < 500; i++) {
    status = await (await fetch(origin + '/api/v1/session-logs/export/' + initial.id, { headers: auth })).json()
    if (status.state !== 'preparing') break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(status.state, 'ready', status.error)
  const url = origin + '/api/v1/session-logs/export/' + initial.id + '/1'
  await assert.rejects(async () => {
    const broken = await fetch(url + '?interrupt=1', { headers: auth })
    await broken.arrayBuffer()
  })
  const interrupted = await fetch(url, { headers: { ...auth, range: 'bytes=0-19' } })
  assert.equal(interrupted.status, 206)
  const reader = interrupted.body.getReader()
  const first = await reader.read()
  await reader.cancel()
  const resumed = await fetch(url, { headers: { ...auth, range: `bytes=${first.value.length}-` } })
  // Small fixtures can arrive in one chunk; otherwise verify a true HTTP 206 resume.
  let bytes
  if (first.value.length < status.parts[0].bytes) {
    assert.equal(resumed.status, 206)
    bytes = Buffer.concat([Buffer.from(first.value), Buffer.from(await resumed.arrayBuffer())])
  } else {
    assert.equal(resumed.status, 416)
    bytes = Buffer.from(first.value)
  }
  const files = unzip(bytes)
  checkWithPython(t, bytes, files)
  assert.equal(JSON.parse(Object.values(files)[0]).events.length, 100)
})

test('prepared exports isolate actor reuse/list/status/delete/download and distinguish platform login sessions', async t => {
  const { env, upload } = await fixture(t)
  await upload(batch([event(0)]))
  const actorA = { 'x-tokensapi-operator-id': '501' }, actorB = { 'x-tokensapi-operator-id': '502' }
  const initial = await exportZip(env, { filters: {}, expectedCount: 1, prepare: true }, actorA)
  assert.equal(initial.status, 202)
  const job = await initial.json()
  const own = await exportZip(env, { filters: {}, expectedCount: 1, prepare: true }, actorA)
  assert.equal((await own.json()).id, job.id)
  const list = headers => worker.fetch(new Request(ORIGIN + '/api/v1/session-logs/export', { headers: { authorization: 'Bearer fixture-admin', ...headers } }), env, {})
  assert.equal((await (await list(actorA)).json()).items[0].id, job.id)
  assert.deepEqual((await (await list(actorB)).json()).items, [])
  for (const options of [{}, { part: '1' }, { method: 'DELETE' }])
    assert.equal((await exportStatus(env, job.id, { ...options, headers: actorB })).status, 403)
  await exportStatus(env, job.id, { method: 'DELETE', headers: actorA })
  const login = async () => (await worker.fetch(new Request(ORIGIN + '/api/v1/session', { method: 'PUT', headers: { origin: ORIGIN }, body: JSON.stringify({ credential: 'fixture-admin' }) }), env, {})).headers.get('set-cookie').split(';')[0]
  const first = await login(), second = await login()
  const cookieJob = await exportZip(env, { filters: {}, expectedCount: 1, prepare: true }, { authorization: '', cookie: first })
  const cookieId = (await cookieJob.json()).id
  assert.equal((await exportStatus(env, cookieId, { headers: { authorization: '', cookie: second } })).status, 403)
  assert.equal((await exportStatus(env, cookieId, { headers: { authorization: '', cookie: first } })).status, 200)
})

test('failed or expired tasks cannot fill slots permanently, and startup/periodic sweep touches only expired export directories', async t => {
  const root = await mkdtemp(resolve(tmpdir(), 'session-export-cleanup-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const manager = new SessionLogExports({ root })
  t.after(() => manager.close())
  const rows = [{ session_id: 'session-slots', format_version: 4 }]
  for (let i = 0; i < 3; i++) {
    const failed = await manager.start(rows, async function* () { throw new Error('synthetic failure') }, { owner: 'a' })
    await manager.get(failed.id, 'a').done
    assert.equal(manager.get(failed.id, 'a').state, 'failed')
  }
  const good = await manager.start(rows, async function* () { yield '{}\n' }, { owner: 'a', scope: { account: '1' } })
  await manager.get(good.id, 'a').done
  assert.deepEqual(manager.view(manager.get(good.id, 'a')).scope, { account: '1' })
  manager.get(good.id, 'a').expiresAt = Date.now() - 1
  assert.deepEqual(await manager.list('a'), [])
  const old = resolve(root, 'job-expired'), fresh = resolve(root, 'job-fresh'), unrelated = resolve(root, 'other-user-data')
  for (const path of [old, fresh, unrelated]) { await mkdir(path); await writeFile(resolve(path, 'sensitive.txt'), 'synthetic only') }
  const ago = new Date(Date.now() - 7200000)
  await utimes(old, ago, ago); await utimes(unrelated, ago, ago)
  await cleanupExpiredSessionLogExports({ root })
  assert.deepEqual((await readdir(root)).sort(), ['job-fresh', 'other-user-data'])
  const periodic = resolve(root, 'job-periodic')
  const timer = startSessionLogExportCleanup({ root, intervalMs: 10 })
  t.after(() => clearInterval(timer))
  await mkdir(periodic); await utimes(periodic, ago, ago)
  for (let i = 0; i < 100 && (await readdir(root)).includes('job-periodic'); i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual((await readdir(root)).sort(), ['job-fresh', 'other-user-data'])
  // The same sweeper is called by the real runtime on startup and once per minute.
  const runtime = await readFile(new URL('../runtime/server.mjs', import.meta.url), 'utf8')
  assert.match(runtime, /startSessionLogExportCleanup\(\)/)
})

test('the actual runtime server boots with isolated synthetic storage, uploads, lists, prepares and downloads a valid ZIP', async t => {
  const dir = await mkdtemp(resolve(tmpdir(), 'session-runtime-http-'))
  const orphan = resolve(dir, 'tokenscowork-session-exports', 'job-crashed')
  await mkdir(orphan, { recursive: true })
  await writeFile(resolve(orphan, 'synthetic.txt'), 'synthetic only')
  const old = new Date(Date.now() - 7200000)
  await utimes(orphan, old, old)
  const child = spawn(process.execPath, [fileURLToPath(new URL('../runtime/server.mjs', import.meta.url))], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: dir, TMP: dir,
      MARKET_HOST_DATA_DIR: resolve(dir, 'data'), MARKET_HOST_PORT: '0', MARKET_HOST_PUBLIC_ORIGIN: 'https://synthetic.invalid',
      MARKET_ADMIN_TOKEN: 'synthetic-admin', MARKET_HMAC_SECRET: 'synthetic-hmac', MARKET_KEY_ENCRYPTION_SECRET: 'synthetic-vault',
      MARKET_TARBALL_CACHE_MAX_BYTES: '0' },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(async () => { child.kill(); await new Promise(resolve => child.exitCode !== null ? resolve() : child.once('exit', resolve)); await rm(dir, { recursive: true, force: true }) })
  let output = ''
  child.stdout.on('data', data => { output += data })
  child.stderr.on('data', data => { output += data })
  // runtime prints its listening address (port 0 must be resolved from the actual listener).
  for (let i = 0; i < 400 && !output.includes('listening'); i++) {
    if (child.exitCode !== null) break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const match = /listening on ([1-9]\d*)/.exec(output)
  assert.ok(match, output)
  for (let i = 0; i < 100 && (await readdir(resolve(dir, 'tokenscowork-session-exports'))).includes('job-crashed'); i++)
    await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(await readdir(resolve(dir, 'tokenscowork-session-exports')), [])
  const origin = 'http://127.0.0.1:' + match[1]
  // The HTTP layer must let a large batch reach the handler, which still requires identity.
  const largeBatch = gzipSync(randomBytes(1024 * 1024 + 4096))
  assert.ok(largeBatch.length > 1024 * 1024)
  const denied = await fetch(origin + '/v1/session-logs/backfill', {
    method: 'POST', headers: { 'content-encoding': 'gzip' }, body: largeBatch,
  })
  assert.equal(denied.status, 401)
  assert.deepEqual(await denied.json(), { error: 'unauthorized' })
  const headers = { authorization: 'Bearer synthetic-admin', origin }
  assert.equal((await fetch(origin + '/v1/session-logs', { method: 'POST', body: JSON.stringify(batch([event(0)], { id: 'session-real-runtime' })) })).status, 200)
  const listed = await (await fetch(origin + '/api/v1/session-logs', { headers })).json()
  const created = await fetch(origin + '/api/v1/session-logs/export', { method: 'POST', headers, body: JSON.stringify({ filters: {}, expectedCount: listed.total, prepare: true }) })
  assert.equal(created.status, 202)
  const job = await created.json()
  let status
  for (let i = 0; i < 500; i++) {
    status = await (await fetch(origin + '/api/v1/session-logs/export/' + job.id, { headers })).json()
    if (status.state !== 'preparing') break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(status.state, 'ready', JSON.stringify(status))
  const response = await fetch(origin + '/api/v1/session-logs/export/' + job.id + '/1', { headers })
  const bytes = Buffer.from(await response.arrayBuffer()), files = unzip(bytes)
  checkWithPython(t, bytes, files)
  assert.equal(JSON.parse(Object.values(files)[0]).session.id, 'session-real-runtime')
  assert.equal((await fetch(origin + '/api/v1/session-logs/export/' + job.id, { method: 'DELETE', headers })).status, 200)
})

test('over 1 GiB of original JSON fits one small compressed volume without raw accumulation or duplicate compression', { skip: !process.env.MARKET_TEST_HEAVY_EXPORTS }, async t => {
  const manager = new SessionLogExports({ maxBytes: 32 * 1024 ** 2 })
  t.after(() => manager.close())
  assert.equal(manager.partBytes, EXPORT_PART_BYTES)
  assert.equal(EXPORT_PART_BYTES, 500 * 1024 ** 2)
  assert.equal(manager.partEntries, undefined)
  const rows = Array.from({ length: 251 }, (_, i) => ({ session_id: 'large-batch-' + i, format_version: 4, max_seq: 0, event_count: 1 }))
  const text = JSON.stringify({ synthetic: 'x'.repeat(5 * 1024 ** 2) })
  const reads = new Set()
  const first = await manager.start(rows, async function* (row) {
    assert.equal(reads.has(row.session_id), false); reads.add(row.session_id)
    if (reads.size > 1) assert.ok((await readdir(manager.get(first.id, 'synthetic').dir)).every(name => !name.endsWith('.json')), 'no accumulated raw JSON')
    yield text
  }, { owner: 'synthetic', scope: { from: '1' } })
  await manager.get(first.id, 'synthetic').done
  const job = manager.view(manager.get(first.id, 'synthetic'))
  assert.equal(job.state, 'ready', job.error)
  assert.equal(job.parts.length, 1)
  assert.equal(job.parts[0].count, 251)
  assert.equal(reads.size, 251)
  const path = manager.get(first.id, 'synthetic').parts[0].path
  const bytes = await readFile(path)
  const directory = bytes.readUInt32LE(bytes.length - 22 + 16)
  let at = directory, rawTotal = 0
  for (let i = 0; i < 251; i++) {
    rawTotal += bytes.readUInt32LE(at + 24)
    at += 46 + bytes.readUInt16LE(at + 28) + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32)
  }
  assert.ok(rawTotal > 1024 ** 3)
  if (process.env.MARKET_TEST_ZIP_PYTHON) {
    const result = spawnSync(process.env.MARKET_TEST_ZIP_PYTHON, ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert len(z.infolist())==251; assert sum(i.file_size for i in z.infolist())>1024*1024*1024; assert z.testzip() is None; print("251 sessions / >1 GiB independently verified in one small ZIP")', path], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    t.diagnostic(result.stdout.trim())
  }
  const different = await manager.start(rows, async function* () { yield '{}\n' }, { owner: 'synthetic', scope: { account: '1' } })
  assert.notEqual(different.id, first.id)
  await manager.get(different.id, 'synthetic').done
  assert.deepEqual(manager.view(manager.get(first.id, 'synthetic')).scope, { from: '1' })
  assert.deepEqual(manager.view(manager.get(different.id, 'synthetic')).scope, { account: '1' })
})

test('different Key filters never reuse a task even when masking and matching sessions are identical', async t => {
  const { env, upload } = await fixture(t)
  await upload(batch([event(0)]), { key: KEY })
  await upload(batch([event(1)]), { key: OTHER_KEY })
  const firstKey = (await fingerprint(KEY, 'fixture-hmac')).slice(0, 4)
  const otherKey = (await fingerprint(OTHER_KEY, 'fixture-hmac')).slice(0, 4)
  assert.notEqual(firstKey, otherKey)
  const first = await prepared(env, { key: firstKey }, 1)
  const second = await prepared(env, { key: otherKey }, 1)
  assert.equal(first.state, 'ready', first.error)
  assert.equal(second.state, 'ready', second.error)
  assert.equal(first.scope.key, second.scope.key)
  assert.notEqual(first.id, second.id)
})

test('251 small sessions fit one volume without an entry-count split or duplicate reads', async t => {
  const manager = new SessionLogExports()
  t.after(() => manager.close())
  const rows = Array.from({ length: 251 }, (_, i) => ({ session_id: 'session-251-' + i, format_version: 4 }))
  const reads = new Set()
  const initial = await manager.start(rows, async function* (row) {
    assert.equal(reads.has(row.session_id), false)
    reads.add(row.session_id)
    yield JSON.stringify({ session: { id: row.session_id }, events: [] })
  })
  await manager.get(initial.id).done
  const ready = manager.view(manager.get(initial.id))
  assert.equal(ready.state, 'ready', ready.error)
  assert.equal(ready.parts.length, 1)
  assert.equal(ready.parts[0].count, 251)
  assert.equal(reads.size, 251)
  const bytes = await readFile(manager.get(initial.id).parts[0].path)
  assert.equal(Object.keys(unzip(bytes)).length, 251)
  checkWithPython(t, bytes, unzip(bytes))
})

test('volume split is exact at compressed ZIP size including both names, descriptors, central directory and EOCD', async t => {
  assert.equal(MAX_ZIP_ENTRIES, 60000, 'legacy direct API cap remains unchanged')
  assert.equal(ZIP32_MAX_ENTRIES, 65534)
  const rows = Array.from({ length: 3 }, (_, i) => ({ session_id: 'boundary-' + i, format_version: 4 }))
  const json = row => JSON.stringify({ id: row.session_id, events: [{ text: 'a'.repeat(2048) }] })
  const compressed = rows.map(row => deflateRawSync(json(row)))
  const expected = ZIP_END_BYTES + rows.reduce((sum, row, i) => sum + zipEntryBytes(`${String(i + 1).padStart(5, '0')}-${row.session_id}-v4.json`, compressed[i].length), 0)
  for (const delta of [-1, 0, 1]) {
    const manager = new SessionLogExports({ partBytes: expected + delta })
    t.after(() => manager.close())
    const calls = new Map()
    const initial = await manager.start(rows, async function* (row) {
      calls.set(row.session_id, (calls.get(row.session_id) ?? 0) + 1)
      yield json(row)
    })
    await manager.get(initial.id).done
    const ready = manager.view(manager.get(initial.id))
    assert.equal(ready.state, 'ready', ready.error)
    assert.equal(ready.parts.length, delta < 0 ? 2 : 1)
    if (delta >= 0) assert.equal(ready.parts[0].bytes, expected, 'all ZIP overhead must be exact')
    const seen = new Set()
    for (const part of manager.get(initial.id).parts) {
      const bytes = await readFile(part.path)
      assert.equal(bytes.length, part.bytes)
      assert.ok(bytes.length <= expected + delta)
      const files = unzip(bytes)
      checkWithPython(t, bytes, files)
      for (const name of Object.keys(files)) { assert.equal(seen.has(name), false); seen.add(name) }
    }
    assert.equal(seen.size, rows.length)
    assert.ok([...calls.values()].every(count => count === 1), 'no read or compression retry to find a boundary')
  }
})

test('one oversized complete JSON gets its own flagged ZIP; temporary compressed data and archive copies both consume budget', async t => {
  const manager = new SessionLogExports({ partBytes: 400, maxBytes: 16384 })
  t.after(() => manager.close())
  const rows = ['large', 'small-a', 'small-b'].map(id => ({ session_id: id, format_version: 4 }))
  const large = JSON.stringify({ synthetic: randomBytes(1024).toString('hex') })
  const initial = await manager.start(rows, async function* (row) { yield row.session_id === 'large' ? large : '{}\n' })
  await manager.get(initial.id).done
  const ready = manager.view(manager.get(initial.id))
  assert.equal(ready.state, 'ready', ready.error)
  assert.deepEqual(ready.parts.map(part => [part.count, part.oversized]), [[1, true], [2, false]])
  assert.ok(ready.parts[0].bytes > 400)
  for (const part of manager.get(initial.id).parts) {
    const bytes = await readFile(part.path), files = unzip(bytes)
    checkWithPython(t, bytes, files)
    if (part.oversized) assert.equal(Object.values(files)[0], large)
  }
  // Budget fits the compressed entry but not the entry plus its archive copy: must fail closed.
  const compressedBytes = deflateRawSync(large).length
  const limited = new SessionLogExports({ maxBytes: compressedBytes + 10 })
  t.after(() => limited.close())
  const failed = await limited.start([rows[0]], async function* () { yield large })
  await limited.get(failed.id).done
  assert.equal(limited.get(failed.id).state, 'failed')
  assert.deepEqual(limited.view(limited.get(failed.id)).parts, [])
  assert.deepEqual(await readdir(limited.root).then(names => names.filter(name => name === limited.get(failed.id).dir.split(/[\\/]/u).at(-1))), [])
})

test('ZIP download expiry starts only when generation completes; slow generation remains recoverable and reuses its job', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const manager = new SessionLogExports({ ttl: 1000, preparationTimeout: 100000 })
  let release, started
  const gate = new Promise(resolve => { release = resolve })
  const reading = new Promise(resolve => { started = resolve })
  t.after(async () => { release(); await manager.close(); t.mock.timers.reset() })
  const rows = [{ session_id: 'session-slow-generation', format_version: 4 }]
  const initial = await manager.start(rows, async function* () { started(); await gate; yield '{}\n' })
  await reading
  const job = manager.get(initial.id)
  assert.equal(initial.expiresAt, null)
  t.mock.timers.tick(10000)
  assert.equal(manager.get(initial.id).state, 'preparing')
  assert.equal((await manager.list('fixture'))[0].expiresAt, null)
  const retried = await manager.start(rows, async function* () { throw new Error('must reuse in-progress export') })
  assert.equal(retried.id, initial.id)
  release()
  await job.done
  assert.equal(job.state, 'ready', job.error)
  assert.equal(job.expiresAt, Date.now() + 1000)
  const unchanged = job.expiresAt
  t.mock.timers.tick(999)
  assert.equal(manager.get(initial.id).state, 'ready')
  const reused = await manager.start(rows, async function* () { throw new Error('must reuse completed export') })
  assert.equal(reused.expiresAt, unchanged, 'reuse does not renew the retention period')
  t.mock.timers.tick(1)
  await assert.rejects(async () => manager.get(initial.id), { status: 410 })
  await manager.remove(initial.id)
  assert.equal(manager.jobs.size, 0)
})

test('generation has its own timeout, cleans partial output and retains the failed status from failure time', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const manager = new SessionLogExports({ ttl: 1000, preparationTimeout: 100 })
  let release, started
  const gate = new Promise(resolve => { release = resolve })
  const reading = new Promise(resolve => { started = resolve })
  t.after(async () => { release(); await manager.close(); t.mock.timers.reset() })
  const initial = await manager.start([{ session_id: 'session-timeout', format_version: 4 }], async function* () { started(); await gate; yield '{}\n' })
  await reading
  const job = manager.get(initial.id)
  t.mock.timers.tick(100)
  release()
  await job.done
  assert.equal(job.state, 'failed')
  assert.match(job.error, /生成超过 6 小时/)
  assert.equal(job.expiresAt, Date.now() + 1000)
  assert.deepEqual(manager.view(job).parts, [])
  await assert.rejects(readdir(job.dir), { code: 'ENOENT' })
})
