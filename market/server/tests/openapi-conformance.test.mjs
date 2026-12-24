import { test } from 'node:test'
import { closeSessionLogExports } from '../services/session-log-exports.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { readdirSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import worker from '../_worker.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { gzipSync } from 'node:zlib'
import { createAssets, createD1Database } from '../runtime/adapters.mjs'
import { createLocalObjectStore } from '../runtime/session-log-storage.mjs'
import { fingerprint } from '../security/key-fingerprint.js'
import { APP_RELEASES_URL } from '../services/app-releases.js'

// The published OpenAPI document is a second description of the management API, so it can drift away
// from the router silently. These tests pin it from three sides: every documented operation must
// reach a real handler, every resource the router matches on must be documented, and every response
// the fixture can produce must match the schema the document promises for it -- including having no
// field the document does not mention. A route or a field added without the document is a red test.
const document = () => JSON.parse(readFileSync(new URL('../admin/assets/openapi.json', import.meta.url), 'utf8'))

const resolve = (spec, node) => (node?.$ref ? node.$ref.slice(2).split('/').reduce((at, key) => at[key], spec) : node)

// A validator for exactly the JSON Schema subset this document uses. Zero dependencies is a rule
// here, and a hand-rolled checker that refuses unknown keywords is safer than one that ignores them.
const KNOWN = ['type', 'required', 'properties', 'items', 'enum', 'const', 'allOf', 'oneOf', 'description',
  'examples', 'example', 'format', 'pattern', 'minimum', 'maximum', 'minLength', 'maxLength', 'maxItems', '$ref']

function check(spec, schema, value, where, problems, strict = true) {
  const node = resolve(spec, schema)
  if (!node) return
  for (const keyword of Object.keys(node)) {
    if (!KNOWN.includes(keyword)) problems.push(`${where}: document uses unsupported keyword '${keyword}'`)
  }
  if (node.oneOf) {
    // A branch matches when it produces no problem of its own.
    if (!node.oneOf.some(branch => { const inner = []; check(spec, branch, value, where, inner); return !inner.length })) {
      problems.push(`${where}: matches none of the documented alternatives`)
    }
    return
  }
  if (node.allOf) {
    // Each branch only describes part of the object, so none of them may judge the whole on its own.
    for (const branch of node.allOf) check(spec, branch, value, where, problems, false)
    // Strictness has to span the branches: the union of their properties is the allowed set.
    const allowed = node.allOf.flatMap(branch => Object.keys(resolve(spec, branch).properties ?? {}))
    if (strict && value && typeof value === 'object' && !Array.isArray(value)) {
      for (const key of Object.keys(value)) {
        if (!allowed.includes(key)) problems.push(`${where}.${key}: present in the response, absent from the document`)
      }
    }
    return
  }
  const types = [node.type].flat().filter(Boolean)
  const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'number'
    ? (Number.isInteger(value) ? 'integer' : 'number') : typeof value
  if (types.length && !types.includes(actual) && !(types.includes('number') && actual === 'integer')) {
    problems.push(`${where}: documented as ${types.join('|')}, got ${actual}`)
  }
  if (typeof value === 'string' && (value.length < node.minLength || value.length > node.maxLength ||
      (node.pattern && !new RegExp(node.pattern, 'u').test(value)))) problems.push(where + ': invalid string')
  if (typeof value === 'number' && (value < node.minimum || value > node.maximum)) problems.push(where + ': invalid range')
  if (Array.isArray(value) && value.length > node.maxItems) problems.push(where + ': too many items')
  if (node.const !== undefined && value !== node.const) problems.push(`${where}: documented as const ${node.const}, got ${value}`)
  if (node.enum && !node.enum.includes(value)) problems.push(`${where}: '${value}' is outside the documented enum`)
  if (actual === 'array' && node.items) value.forEach((item, index) => check(spec, node.items, item, `${where}[${index}]`, problems))
  if (actual !== 'object') return
  for (const key of node.required ?? []) {
    if (!(key in value)) problems.push(`${where}.${key}: documented as required, missing from the response`)
  }
  for (const [key, entry] of Object.entries(value)) {
    const property = node.properties?.[key]
    if (!property) { if (strict && node.properties) problems.push(`${where}.${key}: present in the response, absent from the document`) }
    else check(spec, property, entry, `${where}.${key}`, problems)
  }
}


// One published restricted plugin granted to organization 7, one registered Key, one registered
// user, and a TokensAPI provider that knows a single organization administrator (user 501 of organization 7).
async function fixture(t) {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys=ON')
  const migrations = new URL('../database/migrations/', import.meta.url)
  for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file, migrations), 'utf8'))
  t.after(async () => { await closeSessionLogExports(env); db.close() })
  const metadata = { id: 'beta', category: 'optional', package: '@fixture/beta', displayName: 'Beta', summary: 'Fixture plugin',
    repository: 'https://github.com/fixture/beta', version: '1.0.0', npm: false, installSource: { kind: 'github', commit: 'a'.repeat(40) } }
  db.prepare("INSERT INTO market_plugins(id,visibility,state,metadata,version_mode,reviewed_version) VALUES('beta','restricted','published',?,'pinned','1.0.0')").run(JSON.stringify(metadata))
  db.prepare("INSERT INTO market_organizations(id,name,enabled) VALUES(7,'Seven',1),(9,'Nine',1)").run()
  db.prepare("INSERT INTO market_grants(plugin_id,kind,subject) VALUES('beta','org','7')").run()
  db.prepare("INSERT INTO market_users(id,name) VALUES(102,'Alice')").run()
  // One app version in rollout and one installation that checked for updates; the GitHub release
  // list is answered here, never fetched.
  db.prepare("INSERT INTO app_release_rollouts(version,status,percent,note,created_at,updated_at) VALUES('0.8.0','draft',0,'',1,1)").run()
  db.prepare("INSERT INTO app_installations(installation_id,version,offered_version,first_seen_at,last_seen_at) VALUES(?,?,?,?,?)")
    .run('00000000-0000-4000-8000-000000000000', '0.7.19', null, Date.now(), Date.now())
  const realFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (input, init) => String(input) === APP_RELEASES_URL
    ? Promise.resolve(Response.json([{ tag_name: 'v0.8.0', prerelease: true, draft: false, published_at: '2026-11-25T00:00:00Z' }]))
    : realFetch(input, init))
  // One uploaded session log, so its console routes have something real to answer with.
  const objects = await mkdtemp(resolvePath(tmpdir(), 'market-openapi-session-logs-'))
  const sessionLogs = createD1Database(':memory:', resolvePath(fileURLToPath(new URL('../database/session-log-migrations', import.meta.url))))
  t.after(async () => { sessionLogs.close(); await rm(objects, { recursive: true, force: true }) })
  const wrap = (sql, values = []) => ({
    bind: (...next) => wrap(sql, next),
    first: async () => db.prepare(sql).get(...values),
    all: async () => ({ results: db.prepare(sql).all(...values) }),
    run: async () => db.prepare(sql).run(...values),
  })
  const env = {
    MARKET_ADMIN_TOKEN: 'fixture-admin', MARKET_HMAC_SECRET: 'fixture-hmac', MARKET_KEY_ENCRYPTION_SECRET: 'fixture-vault',
    MARKET_DB: { prepare: wrap, batch: async statements => {
      db.exec('BEGIN')
      try { const results = []; for (const s of statements) results.push(await s.run()); db.exec('COMMIT'); return results }
      catch (error) { db.exec('ROLLBACK'); throw error }
    } },
    ASSETS: createAssets(resolvePath(fileURLToPath(new URL('..', import.meta.url)))),
    MARKET_SESSION_LOG_DB: sessionLogs,
    MARKET_SESSION_LOG_STORE: createLocalObjectStore(resolvePath(objects, 'objects')),
    MARKET_ORGANIZATIONS: {
      listOrganizations: async () => [{ id: 7, name: 'Seven' }, { id: 9, name: 'Nine' }],
      resolveOrganization: async key => key === 'sk-seven' ? { id: 7, name: 'Seven' } : null,
      searchUsers: async () => ({ items: [{ id: 102, name: 'Alice', username: 'alice', organizationId: 7 }], total: 1 }),
      resolveAccount: async c => c.userId === 501 ? { id: 501, displayName: 'Owner' } : null,
      resolveMyOrg: async c => c.userId === 501 ? { id: 7, name: 'Seven', role: 100 } : null,
    },
    MARKET_MODELS: { listModels: async key => { if (key === 'sk-rejected') throw Object.assign(new Error('x'), { code: 'HTTP_401' }); return ['claude-sonnet-5-5', 'deepseek-v4'] } },
  }
  const call = async (method, path, { data, token = 'fixture-admin', cookie } = {}) => {
    const response = await worker.fetch(new Request('https://market.test' + path, {
      method,
      headers: { Origin: 'https://market.test', ...(token && !cookie ? { Authorization: 'Bearer ' + token } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }), env, {})
    const raw = await response.text()
    let json = null
    try { json = JSON.parse(raw) } catch {}
    return { status: response.status, json, headers: response.headers, raw }
  }
  const tenant = (await call('PUT', '/api/v1/session', { token: null, data: { tokensapi: true, accessToken: 'owner', userId: 501 } }))
    .headers.get('set-cookie').split(';')[0]
  const { json: { fingerprint: key } } = await call('POST', '/api/v1/keys', { data: { key: 'sk-direct', label: 'Direct' } })
  assert.equal(key, await fingerprint('sk-direct', 'fixture-hmac'))
  const upload = await worker.fetch(new Request('https://market.test/v1/session-logs', { method: 'POST',
    headers: { 'content-encoding': 'gzip', authorization: 'Bearer sk-direct' },
    body: gzipSync(JSON.stringify({ version: 1, sessionFormatVersion: 4, session: { id: 'session-fixture', createdAt: 1793318400000 },
      afterSeq: -1, throughSeq: 0, events: [{ seq: 0, time: 1793318400000, type: 'user/message', data: { text: 'hello' } }],
      client: { product: 'TokensCowork', version: '0.7.8', platform: 'win32' } })) }), env, {})
  assert.equal(upload.status, 200)
  return { db, call, tenant, key }
}

test('every operation in the OpenAPI document reaches a real route', async t => {
  const { db, call, key } = await fixture(t)
  const before = db.prepare("SELECT * FROM market_plugins WHERE id='beta'").get()
  const paths = Object.entries(document().paths)
  assert.equal(paths.length, 63)
  let checked = 0
  for (const [template, item] of paths) {
    const path = '/api/v1' + template.replace('{pluginId}', 'beta').replace('{orgId}', '7').replace('{fingerprint}', key).replace('{userId}', '102')
      .replace('{sessionId}', 'session-fixture').replace('{formatVersion}', '4').replace('{docId}', '1').replace('{version}', '0.8.0').replace('{pluginVersion}', '1.0.0').replace('{ruleId}', '1').replace('{exportId}', 'missing-export').replace('{part}', '1')
    for (const method of Object.keys(item).filter(name => name !== 'parameters')) {
      // Deleting the fixture Key or the session is a real change rather than a probe. Every plugin
      // write carries a stale revision, so the optimistic lock rejects it without changing anything.
      if (method === 'delete') continue
      const { status } = await call(method.toUpperCase(), path, method === 'get' ? {} : { data: { revision: 999999 } })
      assert.ok(![404, 405].includes(status), `${method.toUpperCase()} ${template} → ${status}`)
      checked++
    }
  }
  assert.equal(checked, 82)
  assert.deepEqual(db.prepare("SELECT * FROM market_plugins WHERE id='beta'").get(), before)
})

test('every resource the router matches on is documented', () => {
  const source = readFileSync(new URL('../routes/api.js', import.meta.url), 'utf8')
  const segments = new Set(Object.keys(document().paths).flatMap(path => path.split('/').filter(Boolean)))
  // The dispatch chain compares path segments against string literals, and the lifecycle verbs live
  // in one allowlist. Both are the router's public surface, so both must appear in the document.
  const matched = [...source.matchAll(/(?:head|second|third|fourth) === '([\w-]+)'/gu)].map(match => match[1])
  const lifecycle = source.match(/\['publish',[^\]]*\]/u)[0].match(/'([\w-]+)'/gu).map(quoted => quoted.slice(1, -1))
  assert.equal(lifecycle.length, 5)
  // The session resource is matched on its full path before dispatch.
  assert.match(source, /url\.pathname === '\/api\/v1\/session'/u)
  const surface = new Set([...matched, ...lifecycle, 'session'])
  for (const name of surface) assert.ok(segments.has(name), `router matches '${name}' but no documented path has that segment`)
  // Path parameters are the only segments the document may hold that no literal comparison covers.
  for (const segment of segments) assert.ok(segment.startsWith('{') || surface.has(segment), segment)
})

test('what the routes actually answer matches the schema documented for it', async t => {
  const { call, tenant, key } = await fixture(t)
  const spec = document()
  const problems = []
  // Every response the fixture can drive, read against the schema the document names for that exact
  // path, method and status. The schema is looked up in the document, never restated here, so a
  // renamed or added field fails until the document catches up. The last column is the caller:
  // omitted for the admin token, null for nobody, or an organization administrator's cookie.
  const probes = [
    ['GET', '/session', '/session', 200, undefined, null],
    ['GET', '/session', '/session', 200],
    ['GET', '/session', '/session', 200, undefined, tenant],
    ['PUT', '/session', '/session', 401, { credential: 'wrong' }, null],
    ['GET', '/plugins', '/plugins', 200],
    ['GET', '/plugins?page=1&pageSize=10', '/plugins', 200],
    ['GET', '/plugins?stage=published&visibility=restricted&q=beta', '/plugins', 200],
    ['GET', '/plugins?kind=builtin', '/plugins', 200],
    ['GET', '/plugins?kind=plugin', '/plugins', 400],
    ['GET', '/plugins?view=index', '/plugins', 200],
    ['GET', '/plugins?pageSize=7', '/plugins', 400],
    ['GET', '/plugins/beta', '/plugins/{pluginId}', 200],
    ['GET', '/plugins/nope', '/plugins/{pluginId}', 404],
    ['POST', '/plugins', '/plugins', 400, {}],
    ['PATCH', '/plugins/beta', '/plugins/{pluginId}', 409, { revision: 0, metadata: {} }],
    ['PUT', '/plugins/beta/access', '/plugins/{pluginId}/access', 200, { visibility: 'restricted', organizations: [7], keys: [key], revision: 1 }],
    ['PUT', '/plugins/beta/access', '/plugins/{pluginId}/access', 400, { visibility: 'everyone', revision: 2 }],
    ['POST', '/plugins/beta/archive', '/plugins/{pluginId}/archive', 409, { revision: 0 }],
    ['POST', '/plugins/beta/docs', '/plugins/{pluginId}/docs', 200, { title: '快速开始', body: '# 快速开始' }],
    ['POST', '/plugins/beta/docs', '/plugins/{pluginId}/docs', 400, { title: '' }],
    ['GET', '/plugins/beta/docs', '/plugins/{pluginId}/docs', 200],
    ['GET', '/plugins/nope/docs', '/plugins/{pluginId}/docs', 404],
    ['GET', '/plugins/beta/docs/images', '/plugins/{pluginId}/docs/images', 200],
    ['POST', '/plugins/beta/docs/images', '/plugins/{pluginId}/docs/images', 400, { title: 'not an image' }],
    ['DELETE', '/plugins/beta/docs/images/' + 'f'.repeat(32), '/plugins/{pluginId}/docs/images/{imageId}', 404],
    ['PUT', '/plugins/beta/docs/1', '/plugins/{pluginId}/docs/{docId}', 200, { title: '入门', body: '改过', position: 1 }],
    ['PUT', '/plugins/beta/docs/999', '/plugins/{pluginId}/docs/{docId}', 404, { title: '入门', body: '改过' }],
    ['DELETE', '/plugins/beta/docs/1', '/plugins/{pluginId}/docs/{docId}', 200],
    ['GET', '/plugins/beta/docs', '/plugins/{pluginId}/docs', 403, undefined, tenant],
    ['GET', '/plugins/beta/notes', '/plugins/{pluginId}/notes', 200],
    ['GET', '/plugins/nope/notes', '/plugins/{pluginId}/notes', 404],
    ['GET', '/plugins/beta/notes', '/plugins/{pluginId}/notes', 403, undefined, tenant],
    ['PUT', '/plugins/beta/notes/1.0.0', '/plugins/{pluginId}/notes/{pluginVersion}', 200, { zh: '首个版本', en: null }],
    ['PUT', '/plugins/beta/notes/1.0.0', '/plugins/{pluginId}/notes/{pluginVersion}', 400, {}],
    ['PUT', '/plugins/beta/notes/2.0.0', '/plugins/{pluginId}/notes/{pluginVersion}', 404, { zh: '没有这个版本' }],
    ['GET', '/plugins/beta/notes/1.0.0', '/plugins/{pluginId}/notes/{pluginVersion}', 200],
    ['GET', '/plugins/beta/notes/2.0.0', '/plugins/{pluginId}/notes/{pluginVersion}', 404],
    ['GET', '/plugins/beta/releases', '/plugins/{pluginId}/releases', 200],
    ['GET', '/plugins/nope/releases', '/plugins/{pluginId}/releases', 404],
    ['PUT', '/plugins/beta/releases', '/plugins/{pluginId}/releases', 400, {}],
    ['PUT', '/plugins/beta/releases', '/plugins/{pluginId}/releases', 409, { enabled: true }],
    ['PUT', '/plugins/beta/releases', '/plugins/{pluginId}/releases', 200, { enabled: false }],
    ['GET', '/plugins/beta/releases/1.0.0', '/plugins/{pluginId}/releases/{pluginVersion}', 409],
    ['PATCH', '/plugins/beta/releases/1.1.0', '/plugins/{pluginId}/releases/{pluginVersion}', 409, { status: 'rolling' }],
    ['GET', '/plugins/beta/releases', '/plugins/{pluginId}/releases', 403, undefined, tenant],
    ['GET', '/plugin-releases', '/plugin-releases', 200],
    ['GET', '/plugin-releases', '/plugin-releases', 403, undefined, tenant],
    ['PUT', '/plugins/beta/icon', '/plugins/{pluginId}/icon', 200, { contentType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB' }],
    ['PUT', '/plugins/beta/icon', '/plugins/{pluginId}/icon', 400, { contentType: 'image/svg+xml', data: 'PHN2Zz4=' }],
    ['DELETE', '/plugins/beta/icon', '/plugins/{pluginId}/icon', 200],
    ['DELETE', '/plugins/beta/icon', '/plugins/{pluginId}/icon', 404],
    ['GET', '/organizations', '/organizations', 200],
    ['GET', '/organizations/lookup', '/organizations/lookup', 200],
    ['GET', '/organizations/lookup?keyword=nine&page=1&pageSize=1', '/organizations/lookup', 200],
    ['GET', '/organizations/lookup?pageSize=51', '/organizations/lookup', 400],
    ['GET', '/organizations/lookup?page=10000', '/organizations/lookup', 200],
    ['GET', '/organizations/lookup?page=10001', '/organizations/lookup', 400],
    ['GET', '/organizations/lookup', '/organizations/lookup', 403, undefined, tenant],
    ['POST', '/organizations/sync', '/organizations/sync', 200, {}],
    ['GET', '/organizations/7', '/organizations/{orgId}', 200],
    ['PUT', '/organizations/7', '/organizations/{orgId}', 200, { name: 'Seven', enabled: true }],
    ['PUT', '/organizations/7', '/organizations/{orgId}', 400, {}],
    ['GET', '/organizations/7/plugins', '/organizations/{orgId}/plugins', 200],
    ['GET', '/organizations/7/plugins', '/organizations/{orgId}/plugins', 200, undefined, tenant],
    ['PUT', '/organizations/7/plugins/beta', '/organizations/{orgId}/plugins/{pluginId}', 200, { enabled: false }, tenant],
    ['PUT', '/organizations/7/plugins/beta', '/organizations/{orgId}/plugins/{pluginId}', 400, {}],
    ['GET', '/organizations/7/members?keyword=al', '/organizations/{orgId}/members', 200, undefined, tenant],
    ['GET', '/organizations/7/members', '/organizations/{orgId}/members', 400],
    ['PUT', '/organizations/7/plugins/beta', '/organizations/{orgId}/plugins/{pluginId}', 200, { members: [102] }, tenant],
    ['GET', '/organizations/7/plugins', '/organizations/{orgId}/plugins', 200],
    ['PUT', '/organizations/7/plugins/beta', '/organizations/{orgId}/plugins/{pluginId}', 200, { members: [] }],
    ['GET', '/keys', '/keys', 200],
    ['GET', '/keys/lookup?keyword=dir', '/keys/lookup', 200],
    ['GET', '/keys/lookup?page=0', '/keys/lookup', 400],
    ['POST', '/keys', '/keys', 409, { key: 'sk-direct' }],
    ['GET', `/keys/${key}`, '/keys/{fingerprint}', 200],
    ['PATCH', `/keys/${key}`, '/keys/{fingerprint}', 200, { label: 'Renamed' }],
    ['GET', '/organizations/7/grants', '/organizations/{orgId}/grants', 200],
    ['GET', '/organizations/7/grants', '/organizations/{orgId}/grants', 200, undefined, tenant],
    ['PUT', '/organizations/7/grants', '/organizations/{orgId}/grants', 200, { plugins: ['beta'] }],
    ['PUT', '/organizations/7/grants', '/organizations/{orgId}/grants', 403, { plugins: [] }, tenant],
    ['PUT', '/organizations/7/grants', '/organizations/{orgId}/grants', 400, { plugins: ['nope'] }],
    ['GET', `/keys/${key}/grants`, '/keys/{fingerprint}/grants', 200],
    ['PUT', `/keys/${key}/grants`, '/keys/{fingerprint}/grants', 200, { plugins: ['beta'] }],
    ['GET', '/users', '/users', 200],
    ['GET', '/users/lookup?keyword=102', '/users/lookup', 200],
    ['GET', '/users/lookup?keyword=' + 'x'.repeat(101), '/users/lookup', 400],
    ['GET', '/users/search?keyword=al', '/users/search', 200],
    ['GET', '/users/search', '/users/search', 400],
    ['GET', '/users/names?ids=102,7,102', '/users/names', 200],
    ['GET', '/users/names?ids=x', '/users/names', 400],
    ['GET', '/users/names?ids=102', '/users/names', 403, undefined, tenant],
    ['PUT', '/users/103', '/users/{userId}', 200, { name: 'Bob' }],
    ['GET', '/users/102', '/users/{userId}', 200],
    ['GET', '/users/999', '/users/{userId}', 404],
    ['PUT', '/users/102/grants', '/users/{userId}/grants', 200, { plugins: ['beta'] }],
    ['GET', '/users/102/grants', '/users/{userId}/grants', 200],
    ['GET', '/users/999/grants', '/users/{userId}/grants', 404],
    ['GET', '/users/102/plugins', '/users/{userId}/plugins', 200],
    ['GET', '/users/999/plugins', '/users/{userId}/plugins', 404],
    ['GET', '/users/102/rollouts', '/users/{userId}/rollouts', 200],
    ['GET', '/users/999/rollouts', '/users/{userId}/rollouts', 404],
    ['GET', '/users/102/rollouts', '/users/{userId}/rollouts', 403, undefined, tenant],
    ['GET', '/organizations/7/rollouts', '/organizations/{orgId}/rollouts', 200],
    ['GET', '/organizations/7/rollouts', '/organizations/{orgId}/rollouts', 403, undefined, tenant],
    ['GET', '/organizations/404/rollouts', '/organizations/{orgId}/rollouts', 404],
    ['GET', '/users/102/plugins', '/users/{userId}/plugins', 403, undefined, tenant],
    ['GET', '/plugins/beta', '/plugins/{pluginId}', 200],
    ['DELETE', '/users/103', '/users/{userId}', 200],
    ['GET', '/session-logs', '/session-logs', 200],
    ['GET', '/session-logs?page=0', '/session-logs', 400],
    ['GET', '/session-logs?pageSize=10&page=5&tag=x', '/session-logs', 200],
    ['GET', '/session-logs?pageSize=7', '/session-logs', 400],
    ['POST', '/session-logs/export', '/session-logs/export', 400, {}],
    ['POST', '/session-logs/export', '/session-logs/export', 202, { filters: {}, expectedCount: 1, prepare: true }],
    ['GET', '/session-logs/export', '/session-logs/export', 200],
    ['GET', '/session-logs/export/missing-export', '/session-logs/export/{exportId}', 410],
    ['GET', '/session-logs/export/missing-export/1', '/session-logs/export/{exportId}/{part}', 410],
    ['GET', '/session-logs/export/missing-export', '/session-logs/export/{exportId}', 403, undefined, tenant],
    ['DELETE', '/session-logs/export/missing-export', '/session-logs/export/{exportId}', 200],
    ['POST', '/session-logs/export', '/session-logs/export', 200, { filters: { from: '0' }, expectedCount: 1 }],
    ['POST', '/session-logs/export', '/session-logs/export', 409, { filters: { from: '0' }, expectedCount: 2 }],
    ['POST', '/session-logs/export', '/session-logs/export', 403, { filters: { from: '0' }, expectedCount: 1 }, tenant],
    ['PATCH', '/session-logs/session-fixture/4', '/session-logs/{sessionId}/{formatVersion}', 200, { note: '复现中', tags: ['卡顿'] }],
    ['PATCH', '/session-logs/session-fixture/4', '/session-logs/{sessionId}/{formatVersion}', 400, { tags: 'x' }],
    ['PATCH', '/session-logs/session-none/4', '/session-logs/{sessionId}/{formatVersion}', 404, { note: 'x' }],
    ['GET', '/session-logs/settings', '/session-logs/settings', 200],
    ['GET', '/session-logs/models', '/session-logs/models', 200],
    ['GET', '/session-logs/models?keyword=large&pageSize=5', '/session-logs/models', 200],
    ['GET', '/session-logs/tags?keyword=%E5%8D%A1', '/session-logs/tags', 200],
    ['GET', '/session-logs/tags?pageSize=0', '/session-logs/tags', 400],
    ['GET', '/session-logs/models', '/session-logs/models', 403, undefined, tenant],
    ['PUT', '/session-logs/settings', '/session-logs/settings', 200, { retentionDays: 30 }],
    ['PUT', '/session-logs/settings', '/session-logs/settings', 400, { retentionDays: -1 }],
    ['GET', '/session-logs/session-fixture/4', '/session-logs/{sessionId}/{formatVersion}', 200],
    ['GET', '/session-logs/session-none/4', '/session-logs/{sessionId}/{formatVersion}', 404],
    ['GET', '/session-logs/session-fixture/4/raw', '/session-logs/{sessionId}/{formatVersion}/raw', 200],
    ['GET', '/session-logs/session-fixture/4/raw?format=xml', '/session-logs/{sessionId}/{formatVersion}/raw', 400],
    ['GET', '/session-logs/session-none/4/raw', '/session-logs/{sessionId}/{formatVersion}/raw', 404],
    ['GET', '/session-logs/session-fixture/4/raw', '/session-logs/{sessionId}/{formatVersion}/raw', 403, undefined, tenant],
    ['GET', '/session-logs', '/session-logs', 403, undefined, tenant],
    ['DELETE', '/session-logs', '/session-logs', 400, {}],
    ['DELETE', '/session-logs', '/session-logs', 400, { sessions: [] }],
    ['DELETE', '/session-logs', '/session-logs', 200, { sessions: [{ id: 'session-none', formatVersion: 4 }] }],
    ['DELETE', '/session-logs/session-fixture/4', '/session-logs/{sessionId}/{formatVersion}', 200],
    ['DELETE', '/session-logs', '/session-logs', 200, { to: Date.now() }],
    ['GET', '/app-releases', '/app-releases', 200],
    ['POST', '/app-releases', '/app-releases', 200, { version: '0.9.0', note: '内部先行' }],
    ['POST', '/app-releases', '/app-releases', 400, { version: '0.9' }],
    ['POST', '/app-releases', '/app-releases', 409, { version: '0.9.0' }],
    ['PATCH', '/app-releases/0.9.0', '/app-releases/{version}', 200, { status: 'rolling', percent: 10, early: [7], hold: [9] }],
    ['PATCH', '/app-releases/0.9.0', '/app-releases/{version}', 200, { earlyUsers: [102], holdUsers: [] }],
    ['PATCH', '/app-releases/0.9.0', '/app-releases/{version}', 400, { holdUsers: [102] }],
    ['PATCH', '/app-releases/0.9.0', '/app-releases/{version}', 400, {}],
    ['PATCH', '/app-releases/1.0.0', '/app-releases/{version}', 404, { percent: 1 }],
    ['PATCH', '/app-releases/0.9.0', '/app-releases/{version}', 409, { status: 'draft' }],
    ['GET', '/app-releases', '/app-releases', 200],
    ['GET', '/app-releases/available', '/app-releases/available', 200],
    ['GET', '/app-releases/0.9.0', '/app-releases/{version}', 200],
    ['GET', '/app-releases/1.0.0', '/app-releases/{version}', 404],
    ['GET', '/app-releases/info', '/app-releases/info', 200],
    ['GET', '/app-releases/0.8.0/info', '/app-releases/{version}/info', 200],
    ['GET', '/app-releases/0.9.0/info', '/app-releases/{version}/info', 404],
    ['GET', '/app-releases/latest/info', '/app-releases/{version}/info', 400],
    ['GET', '/app-releases', '/app-releases', 403, undefined, tenant],
    ['DELETE', '/app-releases/0.9.0', '/app-releases/{version}', 409],
    ['DELETE', '/app-releases/0.8.0', '/app-releases/{version}', 200],
    ['DELETE', '/app-releases/0.8.0', '/app-releases/{version}', 404],
    ['GET', '/model-policy', '/model-policy', 200],
    ['PUT', '/model-policy/preferences', '/model-policy/preferences', 200, { organizationId: null, preferences: { defaultModel: 'auto', models: [{id: 'auto', priority: 8, defaultEffort: 'high'}] } }],
    ['PUT', '/model-policy/preferences', '/model-policy/preferences', 403, { organizationId: 7, preferences: null }, tenant],
    ['PUT', '/model-policy/preferences', '/model-policy/preferences', 400, { organizationId: null, preferences: {} }],
    ['PUT', '/model-policy/preferences', '/model-policy/preferences', 404, { organizationId: 404, preferences: null }],
    ['GET', '/model-policy?organization=7', '/model-policy', 200],
    ['GET', '/model-policy?organization=404', '/model-policy', 404],
    ['GET', '/model-policy', '/model-policy', 403, undefined, tenant],
    ['PUT', '/model-policy/key', '/model-policy/key', 400, { key: 'sk-rejected' }],
    ['PUT', '/model-policy/key', '/model-policy/key', 400, { key: 'nope' }],
    ['DELETE', '/model-policy/key', '/model-policy/key', 404],
    ['PUT', '/model-policy/key', '/model-policy/key', 200, { key: 'sk-models-fixture' }],
    ['GET', '/model-policy', '/model-policy', 200],
    ['PUT', '/model-policy/key', '/model-policy/key', 403, { key: 'sk-models-fixture' }, tenant],
    ['DELETE', '/model-policy/key', '/model-policy/key', 200],
    ['POST', '/model-policy/rules', '/model-policy/rules', 200, { pattern: 'claude-sonnet-5-5', visible: true, organizationId: 7, note: '试用' }],
    ['POST', '/model-policy/rules', '/model-policy/rules', 409, { pattern: 'claude-*', visible: true }],
    ['POST', '/model-policy/rules', '/model-policy/rules', 400, { pattern: 'gpt-*-x', visible: true }],
    ['PATCH', '/model-policy/rules/1', '/model-policy/rules/{ruleId}', 200, { visible: true }],
    ['PATCH', '/model-policy/rules/1', '/model-policy/rules/{ruleId}', 400, {}],
    ['PATCH', '/model-policy/rules/99999', '/model-policy/rules/{ruleId}', 404, { visible: true }],
    ['DELETE', '/model-policy/rules/1', '/model-policy/rules/{ruleId}', 200],
    ['DELETE', '/model-policy/rules/1', '/model-policy/rules/{ruleId}', 404],
    ['GET', '/audit', '/audit', 200],
    // An organization administrator's session is how 403 is reached at all.
    ['GET', '/plugins', '/plugins', 403, undefined, tenant],
    ['GET', '/organizations/9', '/organizations/{orgId}', 403, undefined, tenant],
    ['DELETE', `/keys/${key}`, '/keys/{fingerprint}', 200],
    ['DELETE', '/session', '/session', 200, undefined, tenant],
  ]
  for (const [method, path, template, expected, data, session] of probes) {
    const auth = session === undefined ? {} : session === null ? { token: null } : { cookie: session }
    const { status, json, headers, raw } = await call(method, '/api/v1' + path, { ...(data === undefined ? {} : { data }), ...auth })
    assert.equal(status, expected, `${method} ${path} → ${status} ${JSON.stringify(json)}`)
    const schema = spec.paths[template][method.toLowerCase()].responses[String(expected)]
    assert.ok(schema, `${method} ${template} does not document ${expected}`)
    const media = headers.get('content-type').split(';')[0]
    const documented = resolve(spec, schema).content[media].schema
    if (media === 'application/zip') {
      assert.equal(documented.format, 'binary')
      assert.ok(raw.startsWith('PK'))
      assert.equal(headers.get('content-disposition'), 'attachment; filename="session-logs.zip"')
      continue
    }
    check(spec, documented, json, `${method} ${template} ${expected}`, problems)
  }
  // 401 is the same envelope everywhere.
  const unauthorized = await call('GET', '/api/v1/plugins', { token: 'wrong' })
  assert.equal(unauthorized.status, 401)
  check(spec, { $ref: '#/components/schemas/Error' }, unauthorized.json, '401', problems)
  assert.deepEqual(problems, [])
})
