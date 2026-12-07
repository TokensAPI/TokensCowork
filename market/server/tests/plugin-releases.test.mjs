import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import worker from '../_worker.js'
import { createAssets } from '../runtime/adapters.mjs'
import { seedTestPlugin } from './catalog-fixture.mjs'
import { invalidateVersionHints } from '../services/npm-version-service.js'
import { rolloutBucket } from '../services/rollouts.js'
import { purgeStalePluginOffers } from '../services/plugin-releases.js'

// Independent fixtures: an in-memory database, a fictional private Registry answered here (never
// contacted), a fake TokensAPI that knows a few Keys, and two organizations (7 and 9).
const ORIGIN = 'https://market.example'
const REGISTRY = 'https://registry.example.test/'
const PACKAGE = '@example/roll'
const DAY = 24 * 60 * 60 * 1000

// Accounts whose bucket for 1.1.0 is known: one in the first 10 %, one in the last 10 %.
const ACCOUNT = await (async () => {
  let low, high
  for (let id = 1000; !low || !high; id++) {
    const bucket = await rolloutBucket(id, '1.1.0')
    if (bucket < 10) low ??= id
    if (bucket >= 90) high ??= id
  }
  return { low, high }
})()
const IDENTITIES = {
  'sk-seven': { organization: { id: 7, name: 'Seven' }, user: { id: 501, name: 'Owner' } },
  'sk-nine': { organization: { id: 9, name: 'Nine' }, user: { id: 502, name: 'Other' } },
  'sk-low': { organization: null, user: { id: ACCOUNT.low, name: 'Low' } },
  'sk-high': { organization: null, user: { id: ACCOUNT.high, name: 'High' } },
  'sk-org-only': { organization: { id: 7, name: 'Seven' }, user: null },
}

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys=ON')
  const migrations = new URL('../database/migrations/', import.meta.url)
  for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file, migrations), 'utf8'))
  db.exec('DELETE FROM market_plugins')
  seedTestPlugin(db, { id: 'roll', package: PACKAGE, displayName: 'Roll', summary: 'Rolled out', repository: '', version: '1.0.0', npm: true, registry: 'tokenscowork' })
  seedTestPlugin(db, { id: 'steady', package: '@example/steady', displayName: 'Steady', summary: 'Never rolled out', repository: '', version: '2.0.0', npm: true, registry: 'tokenscowork' })
  seedTestPlugin(db, { id: 'github-tool', package: 'github-tool', displayName: 'GitHub', summary: 'From GitHub', repository: 'https://github.com/example/tool',
    version: '1.0.0', npm: false, installSource: { kind: 'github', commit: 'a'.repeat(40) } })
  db.exec("INSERT INTO market_organizations(id,name,enabled) VALUES(7,'Seven',1),(9,'Nine',1)")
  db.exec("INSERT INTO market_users(id,name) VALUES(501,'Owner'),(502,'Other')")
  t.after(() => db.close())
  const wrap = (sql, values = []) => ({ bind: (...v) => wrap(sql, v), first: async () => db.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...values) }), run: async () => db.prepare(sql).run(...values) })
  const env = {
    MARKET_ADMIN_TOKEN: 'admin-secret', MARKET_HMAC_SECRET: 'separate-secret',
    MARKET_DB: { prepare: wrap, batch: async statements => { db.exec('BEGIN'); try { const r = []; for (const s of statements) r.push(await s.run()); db.exec('COMMIT'); return r } catch (e) { db.exec('ROLLBACK'); throw e } } },
    ASSETS: createAssets(resolve(fileURLToPath(new URL('..', import.meta.url)))),
    MARKET_PRIVATE_REGISTRY_ENABLED: 'true', MARKET_PRIVATE_REGISTRY_URL: REGISTRY, MARKET_PRIVATE_REGISTRY_TOKEN: 'server-only-token',
    MARKET_ORGANIZATIONS: {
      resolveOrganization: async () => null,
      resolveIdentity: async key => IDENTITIES[key] ?? { organization: null, user: null },
      resolveAccount: async c => (c.userId === 701 ? { id: 701, displayName: 'Tenant' } : null),
      resolveMyOrg: async c => (c.userId === 701 ? { id: 7, name: 'Seven', role: 100 } : null),
    },
  }
  // The Registry: each package's versions, oldest first; the last is latest unless `latest` says otherwise.
  const packages = { [PACKAGE]: { versions: ['0.9.0', '1.0.0'] }, '@example/steady': { versions: ['2.0.0'] } }
  const packument = name => {
    const pkg = packages[name], short = name.split('/')[1]
    return { name, 'dist-tags': { latest: pkg.latest ?? pkg.versions.at(-1), beta: '9.9.9-beta.1' }, description: 'fixture',
      time: Object.fromEntries(pkg.versions.map((version, i) => [version, new Date(Date.UTC(2026, 0, 1 + i)).toISOString()])),
      versions: Object.fromEntries(pkg.versions.map(version => [version, { name, version, description: 'fixture',
        dist: { tarball: `${REGISTRY}${name}/-/${short}-${version}.tgz`, integrity: `sha512-${version}`, shasum: version } }])) }
  }
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    if (url.origin + '/' !== REGISTRY) throw new Error('unexpected request ' + url)
    if (url.pathname.endsWith('.tgz')) return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-length': '3' } })
    const name = decodeURIComponent(url.pathname.slice(1))
    return packages[name] ? Response.json(packument(name)) : new Response('not found', { status: 404 })
  })
  const publish = (name, version, { latest } = {}) => {
    packages[name].versions.push(version)
    if (latest) packages[name].latest = latest
    invalidateVersionHints(env) // as any console write does; otherwise the catalog sees the new latest within 30 s
  }
  const call = async (path, key, init = {}) => worker.fetch(new Request(ORIGIN + path, { ...init,
    headers: { Origin: ORIGIN, ...(key ? { Authorization: `Bearer ${key}` } : {}), ...init.headers } }), env, {})
  const catalogRaw = key => call('/v1/plugins', key, { headers: { 'X-Dsh-Catalog-Registries': 'tokenscowork' } })
  const catalog = async (key, id = 'roll') => {
    const response = await catalogRaw(key)
    assert.equal(response.status, 200)
    return (await response.json()).items.find(item => item.id === id)?.latestVersion
  }
  const registry = async (key, path) => {
    const response = await call(path, key)
    assert.equal(response.status, 200, await response.clone().text())
    return response.json()
  }
  const paths = [`/registry/roll/${encodeURIComponent(PACKAGE)}`, `/registry/by-package/${encodeURIComponent(PACKAGE)}`]
  // What one caller is told is roll's newest version: the catalog and both packument paths must agree.
  const offered = async key => {
    const answers = [await catalog(key)]
    for (const path of paths) answers.push((await registry(key, path))['dist-tags'].latest)
    assert.ok(answers.every(answer => answer === answers[0]), `${key ?? 'no Key'}: ${answers.join(' / ')}`)
    return answers[0]
  }
  const admin = async (method, path, data, auth = { Authorization: 'Bearer admin-secret' }) => {
    const response = await worker.fetch(new Request(`${ORIGIN}/api/v1${path}`, { method, headers: { Origin: ORIGIN, ...auth },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }) }), env, {})
    return { status: response.status, json: await response.json() }
  }
  const change = async (version, data) => {
    const result = await admin('PATCH', `/plugins/roll/releases/${version}`, data)
    assert.equal(result.status, 200, JSON.stringify(result.json))
  }
  const enable = async () => assert.equal((await admin('PUT', '/plugins/roll/releases', { enabled: true })).status, 200)
  return { db, env, call, catalogRaw, catalog, registry, paths, offered, admin, change, enable, publish, packument }
}

test('with the switch off, the catalog and the packument are exactly what they were', async t => {
  const { catalogRaw, call, paths, admin, packument } = fixture(t)
  const before = await (await catalogRaw('sk-seven')).text()
  const bodies = await Promise.all(paths.map(async path => (await call(path, 'sk-seven')).text()))
  // The packument as the proxy has always written it: the Registry's document, archives through the market.
  const expected = packument(PACKAGE)
  for (const [version, manifest] of Object.entries(expected.versions))
    manifest.dist.tarball = `${ORIGIN}/registry/roll/${encodeURIComponent(PACKAGE)}/${version}/tarball`
  for (const body of bodies) assert.equal(body, JSON.stringify(expected))
  // Turning the switch on and off again leaves no trace in either answer.
  assert.equal((await admin('PUT', '/plugins/roll/releases', { enabled: true })).status, 200)
  assert.equal((await admin('PUT', '/plugins/roll/releases', { enabled: false })).status, 200)
  assert.equal(await (await catalogRaw('sk-seven')).text(), before)
  for (const path of paths) assert.equal(await (await call(path, 'sk-seven')).text(), bodies[0])
})

test('turning the switch on changes nothing; a version published afterwards is a draft nobody gets', async t => {
  const { offered, enable, publish, registry, paths, admin } = fixture(t)
  await enable()
  for (const key of [undefined, 'sk-seven', 'sk-low']) assert.equal(await offered(key), '1.0.0')
  publish(PACKAGE, '1.1.0')
  for (const key of [undefined, 'sk-seven', 'sk-nine', 'sk-low', 'sk-high']) assert.equal(await offered(key), '1.0.0')
  // Every version and publish time is still there, and other tags are untouched.
  for (const path of paths) {
    const document = await registry('sk-seven', path)
    assert.deepEqual(Object.keys(document.versions), ['0.9.0', '1.0.0', '1.1.0'])
    assert.deepEqual(Object.keys(document.time), ['0.9.0', '1.0.0', '1.1.0'])
    assert.equal(document['dist-tags'].beta, '9.9.9-beta.1')
  }
  const list = (await admin('GET', '/plugins/roll/releases')).json
  assert.equal(list.enabled, true)
  assert.equal(list.baseline, '1.0.0')
  assert.equal(list.latest, '1.1.0')
  assert.deepEqual(list.items.map(item => [item.version, item.status, item.createdAt]), [['1.1.0', 'draft', null]])
})

test('early users and organizations get it at 0 %, holds keep it back, a user before their organization', async t => {
  const { offered, enable, publish, change } = fixture(t)
  await enable()
  publish(PACKAGE, '1.1.0')
  await change('1.1.0', { status: 'rolling', percent: 0, earlyUsers: [501] })
  assert.equal(await offered('sk-seven'), '1.1.0')
  assert.equal(await offered('sk-nine'), '1.0.0')
  assert.equal(await offered(undefined), '1.0.0')
  // Organization 7 held, but its user 501 named early: the user's setting wins.
  await change('1.1.0', { hold: [7], early: [9], earlyUsers: [501], holdUsers: [502] })
  assert.equal(await offered('sk-seven'), '1.1.0')
  assert.equal(await offered('sk-nine'), '1.0.0')
  // An organization on the early list reaches a member who is not named.
  await change('1.1.0', { hold: [], early: [9], earlyUsers: [], holdUsers: [] })
  assert.equal(await offered('sk-nine'), '1.1.0')
  assert.equal(await offered('sk-seven'), '1.0.0')
  // A Key with an organization but no account only gets full versions.
  assert.equal(await offered('sk-org-only'), '1.0.0')
})

test('the percentage buckets by account and version, stably; no Key gets full versions only', async t => {
  const { offered, enable, publish, change } = fixture(t)
  await enable()
  publish(PACKAGE, '1.1.0')
  await change('1.1.0', { status: 'rolling', percent: 10 })
  for (let i = 0; i < 2; i++) {
    assert.equal(await offered('sk-low'), '1.1.0')
    assert.equal(await offered('sk-high'), '1.0.0')
    assert.equal(await offered(undefined), '1.0.0')
  }
  await change('1.1.0', { percent: 99 })
  assert.equal(await offered(undefined), '1.0.0')
  await change('1.1.0', { status: 'full' })
  for (const key of [undefined, 'sk-high', 'sk-org-only']) assert.equal(await offered(key), '1.1.0')
})

test('full reaches everyone but the hold list; paused and drafts reach nobody; never above the Registry latest', async t => {
  const { offered, enable, publish, change } = fixture(t)
  await enable()
  publish(PACKAGE, '1.1.0')
  await change('1.1.0', { status: 'full', holdUsers: [502] })
  assert.equal(await offered('sk-seven'), '1.1.0')
  assert.equal(await offered('sk-nine'), '1.0.0')
  // A newer version published as a draft: those on 1.1.0 stay there.
  publish(PACKAGE, '1.2.0')
  assert.equal(await offered('sk-seven'), '1.1.0')
  await change('1.2.0', { status: 'rolling', percent: 0, earlyUsers: [501] })
  assert.equal(await offered('sk-seven'), '1.2.0')
  await change('1.2.0', { status: 'paused' })
  assert.equal(await offered('sk-seven'), '1.1.0')
  // The Registry moves latest back to 1.1.0: 1.2.0 is no longer offered even when resumed.
  await change('1.2.0', { status: 'rolling' })
  publish(PACKAGE, '1.2.1', { latest: '1.1.0' })
  assert.equal(await offered('sk-seven'), '1.1.0')
})

test('two callers in turn each get their own answer: the shared version cache holds no caller', async t => {
  const { offered, catalog, registry, paths, enable, publish, change } = fixture(t)
  await enable()
  publish(PACKAGE, '1.1.0')
  await change('1.1.0', { status: 'rolling', percent: 0, earlyUsers: [501] })
  for (let i = 0; i < 3; i++) {
    assert.equal(await catalog('sk-seven'), '1.1.0')
    assert.equal(await catalog('sk-nine'), '1.0.0')
    assert.equal(await catalog(undefined), '1.0.0')
    assert.equal((await registry('sk-nine', paths[1]))['dist-tags'].latest, '1.0.0')
    assert.equal((await registry('sk-seven', paths[1]))['dist-tags'].latest, '1.1.0')
  }
  // A plugin whose switch is off is untouched beside one that is on.
  assert.equal(await catalog('sk-nine', 'steady'), '2.0.0')
  assert.equal(await offered('sk-seven'), '1.1.0')
})

test('downloads are not blocked: an archive of a version the caller is not offered still downloads', async t => {
  const { call, offered, enable, publish } = fixture(t)
  await enable()
  publish(PACKAGE, '1.1.0')
  assert.equal(await offered('sk-nine'), '1.0.0')
  const response = await call(`/registry/roll/${encodeURIComponent(PACKAGE)}/1.1.0/tarball`, 'sk-nine')
  assert.equal(response.status, 200)
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3])
})

test('each answer is recorded per account; the console counts 已提供 per version over 7 days; 90-day cleanup', async t => {
  const { db, env, offered, enable, publish, change, admin } = fixture(t)
  await enable()
  publish(PACKAGE, '1.1.0')
  await change('1.1.0', { status: 'rolling', percent: 0, earlyUsers: [501] })
  await offered('sk-seven')
  await offered('sk-nine')
  await offered(undefined) // not recorded: no account
  const list = (await admin('GET', '/plugins/roll/releases')).json
  assert.equal(list.items[0].offered, 1)
  assert.deepEqual(list.offers, { days: 7, total: 2, versions: [{ version: '1.1.0', count: 1 }, { version: '1.0.0', count: 1 }] })
  assert.ok(!('upgraded' in list.items[0]))
  const one = (await admin('GET', '/plugins/roll/releases/1.1.0')).json
  assert.equal(one.version, '1.1.0')
  assert.equal(one.baseline, '1.0.0')
  assert.deepEqual(one.earlyUsers, [{ id: 501, name: 'Owner' }])
  db.prepare('UPDATE plugin_release_offers SET last_seen_at=? WHERE account_id=502').run(Date.now() - 8 * DAY)
  assert.equal((await admin('GET', '/plugins/roll/releases')).json.offers.total, 1)
  db.prepare('UPDATE plugin_release_offers SET last_seen_at=? WHERE account_id=502').run(Date.now() - 91 * DAY)
  assert.equal(await purgeStalePluginOffers(env), 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM plugin_release_offers').get().n, 1)
})

test('the console writes: switch rules, version rules, every change audited; platform administrator only', async t => {
  const { db, admin, enable, publish, change } = fixture(t)
  assert.equal((await admin('PUT', '/plugins/roll/releases', { enabled: 'yes' })).status, 400)
  assert.equal((await admin('PUT', '/plugins/github-tool/releases', { enabled: true })).status, 409)
  assert.equal((await admin('GET', '/plugins/github-tool/releases')).json.eligible, false)
  assert.equal((await admin('PUT', '/plugins/nope/releases', { enabled: true })).status, 404)
  assert.equal((await admin('PATCH', '/plugins/roll/releases/1.1.0', { status: 'rolling' })).status, 409)
  await enable()
  // Setting the switch to what it is changes nothing and records nothing.
  assert.deepEqual((await admin('PUT', '/plugins/roll/releases', { enabled: true })).json, { ok: true, enabled: true, baseline: '1.0.0' })
  assert.equal((await admin('PATCH', '/plugins/roll/releases/1.0.0', { status: 'rolling' })).status, 409)
  assert.equal((await admin('PATCH', '/plugins/roll/releases/1.1.0', { status: 'rolling' })).status, 404)
  publish(PACKAGE, '1.1.0')
  assert.equal((await admin('PATCH', '/plugins/roll/releases/1.1.0', {})).status, 400)
  assert.equal((await admin('PATCH', '/plugins/roll/releases/1.1.0', { early: [8] })).status, 400)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM plugin_release_rollouts').get().n, 0)
  await change('1.1.0', { status: 'rolling', percent: 5, note: '内部先试', early: [7] })
  assert.equal((await admin('PATCH', '/plugins/roll/releases/1.1.0', { status: 'draft' })).status, 409)
  assert.equal((await admin('PATCH', '/plugins/roll/releases/1.1.0', { earlyUsers: [501], holdUsers: [501] })).status, 400)
  assert.equal((await admin('GET', '/plugins/roll/releases/2.0.0')).status, 404)
  assert.equal((await admin('PUT', '/plugins/roll/releases', { enabled: false })).status, 200)
  const audit = db.prepare("SELECT action,target,details FROM market_audit_events WHERE action LIKE 'plugin-release.%' ORDER BY id").all()
    .map(row => [row.action, row.target, JSON.parse(row.details)])
  assert.deepEqual(audit, [
    ['plugin-release.enabled', 'roll', { baseline: '1.0.0' }],
    ['plugin-release.updated', 'roll:1.1.0', { status: 'rolling', percent: 5, earlyCount: 1, holdCount: 0 }],
    ['plugin-release.disabled', 'roll', {}],
  ])
  // The version settings are kept while the switch is off; the list is empty until it is on again.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM plugin_release_rollouts').get().n, 1)
  assert.deepEqual((await admin('GET', '/plugins/roll/releases')).json.items, [])
})

test('an organization administrator gets 403 and nobody 401', async t => {
  const { env, admin } = fixture(t)
  const signed = await worker.fetch(new Request(`${ORIGIN}/api/v1/session`, { method: 'PUT', headers: { Origin: ORIGIN },
    body: JSON.stringify({ tokensapi: true, accessToken: 'tenant', userId: 701 }) }), env, {})
  const cookie = signed.headers.get('set-cookie').split(';')[0]
  assert.equal((await admin('GET', '/plugins/roll/releases', undefined, { Cookie: cookie })).status, 403)
  assert.equal((await admin('PUT', '/plugins/roll/releases', { enabled: true }, { Cookie: cookie })).status, 403)
  assert.equal((await admin('GET', '/plugins/roll/releases', undefined, {})).status, 401)
})

test('the console\'s summary lists every plugin with its switch on: baseline, set-up versions, list sizes and 已提供', async t => {
  const { offered, enable, publish, change, admin } = fixture(t)
  assert.deepEqual((await admin('GET', '/plugin-releases')).json, { days: 7, items: [] })
  await enable()
  publish(PACKAGE, '1.1.0')
  publish(PACKAGE, '1.2.0')
  await change('1.1.0', { status: 'rolling', percent: 20, note: '先给 7', early: [7], hold: [9], earlyUsers: [502] })
  await offered('sk-seven')
  const summary = (await admin('GET', '/plugin-releases')).json
  assert.equal(summary.items.length, 1)
  const [roll] = summary.items
  assert.deepEqual({ ...roll, enabledAt: typeof roll.enabledAt, versions: roll.versions.map(({ updatedAt, ...rest }) => rest) }, {
    pluginId: 'roll', displayName: 'Roll', package: PACKAGE, baseline: '1.0.0', enabledAt: 'number', offered: 1,
    // 1.2.0 is published but never set up: a draft, listed on the plugin's own page only.
    versions: [{ version: '1.1.0', status: 'rolling', percent: 20, note: '先给 7', early: { organizations: 1, users: 1 }, hold: { organizations: 1, users: 0 }, offered: 1 }],
  })
  // Read-only, and the platform administrator's alone.
  assert.equal((await admin('PUT', '/plugin-releases', {})).status, 405)
})

test('「按人看」: the lists an organization or a user is on, and the version the same rule gives them', async t => {
  const { enable, publish, change, admin } = fixture(t)
  await enable()
  publish(PACKAGE, '1.1.0')
  await change('1.1.0', { status: 'rolling', percent: 0, early: [7], holdUsers: [502] })
  const seven = (await admin('GET', '/organizations/7/rollouts')).json
  assert.deepEqual(seven.subject, { kind: 'organization', id: 7, name: 'Seven', organization: null })
  assert.deepEqual(seven.app, { lists: [], version: { certain: null, possible: null } })
  const roll = seven.plugins.find(plugin => plugin.pluginId === 'roll')
  assert.deepEqual(roll, { pluginId: 'roll', displayName: 'Roll', baseline: '1.0.0', latest: '1.1.0',
    lists: [{ version: '1.1.0', status: 'rolling', percent: 0, kind: 'early', via: 'organization' }], version: { certain: '1.1.0', possible: '1.1.0' } })
  // Named on no list: at 0 % nobody beyond the lists; at 20 % a member may or may not be in the first 20 %.
  const nine = async () => (await admin('GET', '/organizations/9/rollouts')).json.plugins.find(plugin => plugin.pluginId === 'roll')
  assert.deepEqual((await nine()).version, { certain: '1.0.0', possible: '1.0.0' })
  await change('1.1.0', { percent: 20 })
  assert.deepEqual(await nine(), { pluginId: 'roll', displayName: 'Roll', baseline: '1.0.0', latest: '1.1.0', lists: [], version: { certain: '1.0.0', possible: '1.1.0' } })
  // A user is bucketed exactly; this fixture's TokensAPI cannot place users, which the answer says.
  const other = (await admin('GET', '/users/502/rollouts')).json
  assert.equal(other.subject.name, 'Other')
  assert.match(other.notice, /只按该用户自己的名单计算/u)
  assert.deepEqual(other.plugins.find(plugin => plugin.pluginId === 'roll'), { pluginId: 'roll', displayName: 'Roll', baseline: '1.0.0', latest: '1.1.0',
    lists: [{ version: '1.1.0', status: 'rolling', percent: 20, kind: 'hold', via: 'user' }], version: { certain: '1.0.0', possible: '1.0.0' } })
  // Neither in the directory nor checkable at TokensAPI: refused as /users/{id}/plugins refuses it.
  assert.equal((await admin('GET', '/users/999999/rollouts')).status, 503)
  assert.equal((await admin('GET', '/organizations/12345/rollouts')).status, 404)
})
