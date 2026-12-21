import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import worker from '../_worker.js'
import { rolloutBucket } from '../services/rollouts.js'
import { APP_RELEASES_URL } from '../services/app-release-notes.js'
import { parseFeedYaml, feedYaml } from '../services/app-feed.js'

// The official-base app's update feed (GET /dsh-desk/feeds/<target>/<channel>.yml, T0127): the
// same rollout rows and rules as GET /v1/app/update, answered as electron-updater feed YAML. Fixtures
// only: an in-memory database, a fake TokensAPI, and a fake GitHub release list and release assets.
const ORIGIN = 'https://download.example'
const SHA = name => Buffer.from(name.padEnd(64, '.')).toString('base64')
const DOWNLOAD = 'https://github.com/TokensAPI/TokensCowork/releases/download'

// electron-builder's own output for a Windows target: relative file name, folded scalars and a
// stagingPercentage the market must drop.
const windowsFeed = version => `version: ${version}
files:
  - url: TokensCowork-${version}-win-x64.exe
    sha512: >-
      ${SHA(`win-${version}`)}
    size: 331783556
path: TokensCowork-${version}-win-x64.exe
sha512: >-
  ${SHA(`win-${version}`)}
releaseDate: '2026-12-09T21:00:00.000Z'
stagingPercentage: 10
`
// What the official publisher writes for macOS: absolute URLs, quoted date.
const macFeed = version => `version: ${version}
files:
  - url: >-
      https://download.example/dsh-desk/bin/mac-arm64/TokensCowork-${version}-mac-arm64.zip
    sha512: ${SHA(`mac-${version}`)}
    size: 371454431
  - url: TokensCowork-${version}-mac-arm64.dmg
    sha512: ${SHA(`dmg-${version}`)}
    size: 399999999
path: >-
  https://download.example/dsh-desk/bin/mac-arm64/TokensCowork-${version}-mac-arm64.zip
sha512: >-
  ${SHA(`mac-${version}`)}
releaseDate: '2026-12-09T21:30:00.000Z'
`

const NOTES = version => `# TokensCowork v${version}

在上一版基础上换用官方桌面端，更新改为增量下载。

[中文](#user-content-release-notes-zh) | [English](#user-content-release-notes-en)

## 本次更新

### ✨ 新功能

- 更新只下载**变化的部分**。
- 新的 \`设置\` 页面。

### 内置组件与插件

| 组件 | 版本 |
|---|---|
| DSH | 0.2.3 |

<a name="release-notes-en"></a>

## What's New

### ✨ Features

- Updates download only the [changed blocks](https://example.com).

### Bundled Components and Plugins

| Component | Version |
|---|---|
| DSH | 0.2.3 |
`

let assetId = 1000
const asset = (version, name) => ({ id: assetId++, name, size: 1, updated_at: '2026-12-09T21:00:00Z', browser_download_url: `${DOWNLOAD}/v${version}/${name}` })
// A release with the feeds of the given targets, its installers and blockmaps; released (not a
// GitHub pre-release) unless `extra` says otherwise.
function releaseOf(version, targets = ['win-x64', 'mac-arm64'], extra = {}) {
  const assets = []
  if (targets.includes('win-x64')) assets.push(asset(version, `TokensCowork-${version}-win-x64.yml`), asset(version, `TokensCowork-${version}-win-x64.exe`), asset(version, `TokensCowork-${version}-win-x64.exe.blockmap`))
  if (targets.includes('mac-arm64')) assets.push(asset(version, `TokensCowork-${version}-mac-arm64.yml`), asset(version, `TokensCowork-${version}-mac-arm64.dmg`), asset(version, `TokensCowork-${version}-mac-arm64.zip`))
  return { tag_name: `v${version}`, draft: false, prerelease: false, published_at: '2026-12-10T01:00:00Z', body: NOTES(version), assets, ...extra }
}
const prereleaseOf = (version, targets) => releaseOf(version, targets, { prerelease: true })

function fixture(t, { releases = ['0.8.0', '0.8.1', '0.9.0'].map(v => releaseOf(v)), feed = {} } = {}) {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys=ON')
  const migrations = new URL('../database/migrations/', import.meta.url)
  for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file, migrations), 'utf8'))
  db.exec("INSERT INTO market_organizations(id,name,enabled) VALUES(7,'Seven',1),(9,'Nine',1)")
  t.after(() => db.close())
  const wrap = (sql, values = []) => ({ bind: (...v) => wrap(sql, v), first: async () => db.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...values) }), run: async () => db.prepare(sql).run(...values) })
  const identities = {
    'sk-seven': { organization: { id: 7, name: 'Seven' }, user: { id: 501, name: 'Owner' } },
    'sk-nine': { organization: { id: 9, name: 'Nine' }, user: { id: 502, name: 'Other' } },
    'sk-alone': { organization: null, user: { id: 503, name: 'Alone' } },
    'sk-seven-member': { organization: { id: 7, name: 'Seven' }, user: { id: 504, name: 'Member' } },
    'sk-nine-member': { organization: { id: 9, name: 'Nine' }, user: { id: 505, name: 'Member' } },
  }
  const env = {
    MARKET_ADMIN_TOKEN: 'admin-secret', MARKET_HMAC_SECRET: 'separate-secret',
    MARKET_DB: { prepare: wrap, batch: async statements => { db.exec('BEGIN'); try { const r = []; for (const s of statements) r.push(await s.run()); db.exec('COMMIT'); return r } catch (e) { db.exec('ROLLBACK'); throw e } } },
    MARKET_ORGANIZATIONS: {
      resolveOrganization: async () => null,
      resolveIdentity: async key => identities[key] ?? { organization: null, user: null },
      searchUsers: async keyword => {
        const items = Object.values(identities).map(i => i.user).filter(user => String(user.id) === keyword)
          .map(user => ({ ...user, username: '', organizationId: Object.values(identities).find(i => i.user === user)?.organization?.id ?? null }))
        return { items, total: items.length }
      },
    },
  }
  // GitHub: the release list, and each release's feed assets (`feed` overrides by asset name).
  const fetched = []
  t.mock.method(globalThis, 'fetch', async url => {
    url = String(url)
    fetched.push(url)
    if (url === APP_RELEASES_URL) return Response.json(releases)
    const name = url.slice(url.lastIndexOf('/') + 1)
    if (name in feed) return typeof feed[name] === 'function' ? feed[name]() : new Response(feed[name])
    const match = /^TokensCowork-(.+)-(win-x64|mac-arm64|mac-x64)\.yml$/u.exec(name)
    if (match) return new Response(match[2] === 'win-x64' ? windowsFeed(match[1]) : macFeed(match[1]))
    return new Response('not found', { status: 404 })
  })
  const admin = async (method, path, data) => {
    const response = await worker.fetch(new Request(`${ORIGIN}/api/v1${path}`, { method, headers: { Origin: ORIGIN, Authorization: 'Bearer admin-secret' },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }) }), env, {})
    return { status: response.status, json: await response.json() }
  }
  const release = async (version, change) => {
    assert.equal((await admin('POST', '/app-releases', { version })).status, 200)
    if (change) assert.equal((await admin('PATCH', `/app-releases/${version}`, change)).status, 200, JSON.stringify(change))
  }
  // One feed request as the official updater sends it.
  const feedOf = async ({ path = 'win-x64/stable.yml', device = DEVICE.low, version = '0.8.0-alpha.0.20261209.76', key, headers = {}, method = 'GET' } = {}) => {
    const response = await worker.fetch(new Request(`${ORIGIN}/dsh-desk/feeds/${path}`, { method, headers: {
      ...(device ? { 'x-client-device-id': device, 'x-user-staging-id': device } : {}),
      ...(version ? { 'x-client-version': version } : {}),
      'x-client-update-channel': 'stable', 'x-client-channel-source': 'default', 'x-client-platform': 'desktop-win', 'x-client-arch': 'x64',
      'x-client-bundled-dsh-version': '0.2.3', 'x-dsh-config-version': '1',
      ...(key ? { Authorization: `Bearer ${key}` } : {}), ...headers } }), env, {})
    const text = await response.text()
    return { status: response.status, text, headers: response.headers, yaml: response.status === 200 && text ? parseFeedYaml(text) : null }
  }
  const offered = async options => (await feedOf(options)).yaml?.version
  return { db, env, admin, release, feedOf, offered, fetched }
}

// Device ids whose bucket is known for each version used: low (< 10) and high (>= 90).
const DEVICE = await (async () => {
  let low, high
  while (!low || !high) {
    const id = randomUUID()
    const buckets = await Promise.all(['0.8.0', '0.8.1', '0.9.0'].map(v => rolloutBucket(id, v)))
    if (buckets.every(b => b < 10)) low ??= id
    if (buckets.every(b => b >= 90)) high ??= id
  }
  return { low, high }
})()
const CURRENT = '0.8.0-alpha.0.20261209.76'

test('electron-builder feeds are read: folded, quoted and plain scalars, the files list; anything else is refused', () => {
  const win = parseFeedYaml(windowsFeed('0.8.0'))
  assert.deepEqual(win, { version: '0.8.0', files: [{ url: 'TokensCowork-0.8.0-win-x64.exe', sha512: SHA('win-0.8.0'), size: 331783556 }],
    path: 'TokensCowork-0.8.0-win-x64.exe', sha512: SHA('win-0.8.0'), releaseDate: '2026-12-09T21:00:00.000Z', stagingPercentage: 10 })
  const mac = parseFeedYaml(macFeed('0.8.0'))
  assert.equal(mac.files.length, 2)
  assert.equal(mac.files[0].url, 'https://download.example/dsh-desk/bin/mac-arm64/TokensCowork-0.8.0-mac-arm64.zip')
  assert.equal(mac.path, mac.files[0].url)
  for (const bad of ['version: [1, 2]', 'files:\n  url: x', '  version: 1', 'version: "unterminated', 'a: &anchor x']) {
    assert.throws(() => parseFeedYaml(bad), undefined, bad)
  }
  // What the market writes reads back the same way.
  const files = [{ url: 'https://x/a b.exe', sha512: SHA('a'), size: 5, blockMapSize: 9 }]
  assert.deepEqual(parseFeedYaml(feedYaml({ version: '0.8.1', files, releaseDate: 'd', releaseNotes: 'a "b"\n- c: d' })),
    { version: '0.8.1', files, path: files[0].url, sha512: files[0].sha512, releaseDate: 'd', releaseNotes: 'a "b"\n- c: d' })
})

test('the feed carries the offered release: absolute GitHub URLs, sizes, SHA-512s, notes; no stagingPercentage; never cached', async t => {
  const { release, feedOf } = fixture(t)
  await release('0.8.0', { status: 'full' })
  const win = await feedOf()
  assert.equal(win.status, 200)
  assert.equal(win.headers.get('content-type'), 'text/yaml; charset=utf-8')
  assert.equal(win.headers.get('cache-control'), 'no-store')
  assert.doesNotMatch(win.text, /stagingPercentage/u)
  assert.deepEqual(win.yaml.files, [{ url: `${DOWNLOAD}/v0.8.0/TokensCowork-0.8.0-win-x64.exe`, sha512: SHA('win-0.8.0'), size: 331783556 }])
  assert.equal(win.yaml.path, win.yaml.files[0].url)
  assert.equal(win.yaml.releaseDate, '2026-12-09T21:00:00.000Z')
  assert.equal(win.yaml.releaseNotes, '在上一版基础上换用官方桌面端，更新改为增量下载。\n\n### ✨ 新功能\n- 更新只下载变化的部分。\n- 新的 设置 页面。')
  // English by X-Client-Locale or Accept-Language; Chinese otherwise.
  assert.equal((await feedOf({ headers: { 'x-client-locale': 'en-US' } })).yaml.releaseNotes, '### ✨ Features\n- Updates download only the changed blocks.')
  assert.equal((await feedOf({ headers: { 'accept-language': 'en-GB,en;q=0.9' } })).yaml.releaseNotes, '### ✨ Features\n- Updates download only the changed blocks.')
  assert.match((await feedOf({ headers: { 'accept-language': 'zh-CN' } })).yaml.releaseNotes, /^在上一版基础上/u)
  // macOS: the -mac file name; absolute URLs kept, relative ones made absolute; HEAD has no body.
  const mac = await feedOf({ path: 'mac-arm64/stable-mac.yml' })
  assert.deepEqual(mac.yaml.files.map(file => file.url), ['https://download.example/dsh-desk/bin/mac-arm64/TokensCowork-0.8.0-mac-arm64.zip',
    `${DOWNLOAD}/v0.8.0/TokensCowork-0.8.0-mac-arm64.dmg`])
  const head = await feedOf({ method: 'HEAD' })
  assert.deepEqual([head.status, head.text], [200, ''])
})

test('every rollout rule answers the feed as it answers /v1/app/update: user hold, user early, organization hold, organization early, percentage', async t => {
  const { release, offered } = fixture(t)
  await release('0.8.0', { status: 'full' })
  await release('0.8.1', { status: 'rolling', percent: 10, early: [9], hold: [7], earlyUsers: [501], holdUsers: [502] })
  // 1. user hold beats the organization's early list and the bucket.
  assert.equal(await offered({ key: 'sk-nine', device: DEVICE.low }), '0.8.0')
  // 2. user early beats the organization's hold list and the bucket.
  assert.equal(await offered({ key: 'sk-seven', device: DEVICE.high }), '0.8.1')
  // 3. organization hold beats the bucket, 4. organization early beats it (users on no list).
  assert.equal(await offered({ key: 'sk-seven-member', device: DEVICE.low }), '0.8.0')
  assert.equal(await offered({ key: 'sk-nine-member', device: DEVICE.high }), '0.8.1')
  // The highest version the caller qualifies for wins: an organization early list at 0 %.
  await release('0.9.0', { status: 'rolling', percent: 0, early: [7] })
  assert.equal(await offered({ key: 'sk-seven-member', device: DEVICE.high }), '0.9.0')
  assert.equal(await offered({ key: 'sk-nine-member', device: DEVICE.high }), '0.8.1')
  // 5. the percentage, by the device id: low gets 0.8.1, high does not; no Key at all is fine.
  assert.equal(await offered({ device: DEVICE.low }), '0.8.1')
  assert.equal(await offered({ device: DEVICE.high }), '0.8.0')
  assert.equal(await offered({ key: 'sk-alone', device: DEVICE.low }), '0.8.1')
  // A device id in the staging header alone works too; none at all is never bucketed (full versions only).
  assert.equal(await offered({ device: null, headers: { 'x-user-staging-id': DEVICE.low } }), '0.8.1')
  assert.equal(await offered({ device: null }), '0.8.0')
  // Every channel takes released versions, and every repeat (the app's manual check sends the same request) gets the same answer.
  for (const path of ['win-x64/develop.yml', 'win-x64/nightly.yml', 'win-x64/stable.yml']) assert.equal(await offered({ path, device: DEVICE.low }), '0.8.1')
})

test('the channel decides whether pre-releases are candidates: stable never, develop and nightly yes; the rollout rules still decide', async t => {
  const { release, offered } = fixture(t, { releases: [releaseOf('0.8.0'), prereleaseOf('0.8.1'), prereleaseOf('0.9.0')] })
  await release('0.8.0', { status: 'full' })
  await release('0.8.1', { status: 'full' })
  // A full pre-release: stable stays on the released 0.8.0, develop and nightly (answered as develop) get 0.8.1, on both platforms.
  for (const path of ['win-x64/stable.yml', 'mac-arm64/stable-mac.yml']) assert.equal(await offered({ path, device: DEVICE.low }), '0.8.0', path)
  for (const path of ['win-x64/develop.yml', 'win-x64/nightly.yml', 'mac-arm64/develop-mac.yml', 'mac-arm64/nightly-mac.yml']) {
    assert.equal(await offered({ path, device: DEVICE.low }), '0.8.1', path)
  }
  // On develop a pre-release still goes by its rollout: the percentage by device, the hold and early lists.
  await release('0.9.0', { status: 'rolling', percent: 10, earlyUsers: [503], holdUsers: [501] })
  assert.equal(await offered({ path: 'win-x64/develop.yml', device: DEVICE.low }), '0.9.0')
  assert.equal(await offered({ path: 'win-x64/develop.yml', device: DEVICE.high }), '0.8.1')
  assert.equal(await offered({ path: 'win-x64/develop.yml', device: DEVICE.low, key: 'sk-seven' }), '0.8.1')
  assert.equal(await offered({ path: 'win-x64/develop.yml', device: DEVICE.high, key: 'sk-alone' }), '0.9.0')
  // No list puts a pre-release on stable, and stable from 0.8.0 has nothing newer.
  assert.equal(await offered({ device: DEVICE.low, key: 'sk-alone' }), '0.8.0')
  assert.equal(await offered({ version: '0.8.0', device: DEVICE.low, key: 'sk-alone' }), '0.8.0')
  // A paused pre-release reaches no channel.
  const paused = fixture(t, { releases: [releaseOf('0.8.0'), prereleaseOf('0.8.1')] })
  await paused.release('0.8.0', { status: 'full' })
  await paused.release('0.8.1', { status: 'full' })
  await paused.admin('PATCH', '/app-releases/0.8.1', { status: 'paused' })
  assert.equal(await paused.offered({ path: 'win-x64/develop.yml', device: DEVICE.low }), '0.8.0')
})

test('0.7.20 and later (GET /v1/app/update, no channel) are answered as before, whether GitHub marks the version a pre-release or not', async t => {
  const { env, release } = fixture(t, { releases: [releaseOf('0.7.24', []), prereleaseOf('0.7.25', [])] })
  await release('0.7.24', { status: 'full' })
  await release('0.7.25', { status: 'rolling', percent: 10 })
  const update = async (installation, query = 'version=0.7.20&platform=win32&arch=x64') => {
    const response = await worker.fetch(new Request(`${ORIGIN}/v1/app/update?${query}`, { headers: { 'X-Installation-Id': installation } }), env, {})
    return (await response.json()).version
  }
  let low, high
  while (!low || !high) {
    const id = randomUUID()
    if (await rolloutBucket(id, '0.7.25') < 10) low ??= id
    else high ??= id
  }
  assert.equal(await update(low), '0.7.25')
  assert.equal(await update(high), '0.7.24')
  assert.equal(await update(low, 'version=0.7.20&manual=1'), '0.7.25')
  // A channel parameter changes nothing: the route never reads one.
  assert.equal(await update(high, 'version=0.7.20&channel=develop'), '0.7.24')
})

test('drafts and paused versions reach nobody, not even an early list; nothing new answers the caller\'s own version', async t => {
  const { release, admin, feedOf, offered } = fixture(t)
  await release('0.8.0', { early: [7], earlyUsers: [503] })
  const none = await feedOf({ key: 'sk-seven' })
  assert.deepEqual([none.status, none.text], [200, `version: "${CURRENT}"\nfiles: []\n`])
  assert.equal(await offered({ key: 'sk-alone' }), CURRENT)
  await admin('PATCH', '/app-releases/0.8.0', { status: 'rolling', percent: 0 })
  assert.equal(await offered({ key: 'sk-seven' }), '0.8.0')
  await admin('PATCH', '/app-releases/0.8.0', { status: 'paused' })
  assert.equal(await offered({ key: 'sk-seven' }), CURRENT)
  assert.equal(await offered({ key: 'sk-alone' }), CURRENT)
  // Without a version header the answer is 0.0.0, which no updater takes as newer.
  assert.equal((await feedOf({ version: null })).text, 'version: "0.0.0"\nfiles: []\n')
})

test('never the same or a lower version; 0.7.x never; a version whose release has no feed for the target is passed over', async t => {
  const { release, offered } = fixture(t, { releases: [releaseOf('0.7.24'), releaseOf('0.8.0'), releaseOf('0.8.1', ['mac-arm64'])] })
  await release('0.7.24', { status: 'full' })
  assert.equal(await offered({ version: '0.7.19' }), '0.7.19')
  await release('0.8.0', { status: 'full' })
  await release('0.8.1', { status: 'full' })
  assert.equal(await offered({ version: '0.7.19' }), '0.8.0')
  assert.equal(await offered({ version: '0.8.0' }), '0.8.0')
  assert.equal(await offered({ version: '0.8.1' }), '0.8.1')
  // 0.8.1 has a feed for mac-arm64 only.
  assert.equal(await offered({ version: CURRENT }), '0.8.0')
  assert.equal(await offered({ version: CURRENT, path: 'mac-arm64/stable-mac.yml' }), '0.8.1')
  // mac-x64: no release carries its feed yet.
  assert.equal(await offered({ version: CURRENT, path: 'mac-x64/stable-mac.yml' }), CURRENT)
})

test('each check records the installation under its device id, with the target\'s platform and architecture', async t => {
  const { db, release, feedOf } = fixture(t)
  await release('0.8.0', { status: 'full' })
  await feedOf({ device: DEVICE.low.toUpperCase(), key: 'sk-seven', path: 'mac-arm64/stable-mac.yml' })
  const row = db.prepare('SELECT installation_id,version,platform,arch,account_id,offered_version FROM app_installations').get()
  assert.deepEqual({ ...row }, { installation_id: DEVICE.low, version: CURRENT, platform: 'darwin', arch: 'arm64', account_id: 501, offered_version: '0.8.0' })
  // No device id or no version: answered, not recorded.
  await feedOf({ device: null })
  await feedOf({ device: DEVICE.high, version: null })
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM app_installations').get().n, 1)
})

test('wrong paths are 404, other methods 405; GitHub unreadable or a broken feed is a 503; a read feed is kept', async t => {
  const broken = { 'TokensCowork-0.9.0-win-x64.yml': 'version: 0.9.0\nfiles: []\n', 'TokensCowork-0.8.1-win-x64.yml': () => new Response('', { status: 502 }) }
  const { release, feedOf, fetched } = fixture(t, { feed: broken })
  for (const path of ['win-x64/stable-mac.yml', 'mac-arm64/stable.yml', 'linux-x64/stable.yml', 'win-x64/beta.yml', 'win-x64/', 'win-x64/stable.yml/x']) {
    assert.equal((await feedOf({ path })).status, 404, path)
  }
  assert.equal((await feedOf({ method: 'POST' })).status, 405)
  await release('0.8.0', { status: 'full' })
  assert.equal((await feedOf()).yaml.version, '0.8.0')
  const reads = fetched.filter(url => url.endsWith('0.8.0-win-x64.yml')).length
  assert.equal((await feedOf()).yaml.version, '0.8.0')
  assert.equal(fetched.filter(url => url.endsWith('0.8.0-win-x64.yml')).length, reads)
  await release('0.8.1', { status: 'full' })
  assert.deepEqual([(await feedOf()).status], [503])
  await release('0.9.0', { status: 'full' })
  assert.deepEqual([(await feedOf()).status], [503])
  // The release list unreadable.
  const other = fixture(t)
  await other.release('0.8.0', { status: 'full' })
  globalThis.fetch.mock.mockImplementation(async () => { throw new TypeError('fetch failed') })
  assert.equal((await other.feedOf()).status, 503)
})

test('the console tells the two bases apart and shows which targets an official release can reach; same rollout operations', async t => {
  const { release, admin } = fixture(t, { releases: [releaseOf('0.7.24', []), releaseOf('0.8.0'), releaseOf('0.8.1', ['mac-arm64'])] })
  await release('0.7.24', { status: 'full' })
  await release('0.8.0', { status: 'rolling', percent: 5, earlyUsers: [501] })
  const list = await admin('GET', '/app-releases')
  assert.deepEqual(list.json.items.map(item => [item.version, item.base, item.status]), [['0.8.0', 'official', 'rolling'], ['0.7.24', 'legacy', 'full']])
  const available = await admin('GET', '/app-releases/available')
  assert.deepEqual(available.json.items.map(item => [item.version, item.base]), [['0.8.1', 'official'], ['0.8.0', 'official'], ['0.7.24', 'legacy']])
  const briefs = await admin('GET', '/app-releases/info')
  assert.deepEqual(briefs.json.items.map(item => item.base), ['official', 'official', 'legacy'])
  const info = await admin('GET', '/app-releases/0.8.1/info')
  assert.deepEqual([info.json.base, info.json.feeds], ['official', ['mac-arm64']])
  assert.deepEqual((await admin('GET', '/app-releases/0.8.0/info')).json.feeds, ['win-x64', 'mac-arm64'])
  // Feeds and blockmaps are not installers.
  assert.deepEqual((await admin('GET', '/app-releases/0.8.0/info')).json.installers.map(item => item.name),
    ['TokensCowork-0.8.0-win-x64.exe', 'TokensCowork-0.8.0-mac-arm64.dmg', 'TokensCowork-0.8.0-mac-arm64.zip'])
  assert.deepEqual((await admin('GET', '/app-releases/0.7.24/info')).json.feeds, [])
})
