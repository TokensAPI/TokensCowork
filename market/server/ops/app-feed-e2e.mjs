#!/usr/bin/env node
/**
 * End-to-end check of the official-base update feed (T0127) with the official desktop's own update
 * code, without starting the app: the market runs in this process on an in-memory database; a local
 * "GitHub" serves two releases from real installers and blockmaps (302 to a blob host, single
 * Range, and multi-range either refused with 501 the way GitHub does, or answered as
 * multipart/byteranges the way a CDN can); the client is the official DesktopUpdateProvider
 * (apps/desktop/src/updates/electron-updater/provider.ts) on electron-updater's GenericProvider and
 * GenericDifferentialDownloader, with a Node executor that follows redirects like Electron's net.
 *
 *   node --experimental-transform-types ops/app-feed-e2e.mjs --harness <official staging root>
 *     --old <old installer> --new <new installer> [--out <report.json>] [--plan <old.blockmap> <new.blockmap>]...
 *
 * The installers' own .blockmap files must sit next to them. The old one is served as release
 * 0.8.0, the new one as 0.8.1 (the names are the release's, the bytes are the real builds').
 * Nothing is uploaded or deployed; no production data is read.
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, readFileSync, readdirSync, statSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { gunzipSync } from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'

if (!process.execArgv.includes('--experimental-transform-types')) {
  const run = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', ...process.argv.slice(1)], { stdio: 'inherit' })
  process.exit(run.status ?? 1)
}

const args = process.argv.slice(2)
const option = name => { const at = args.indexOf(name); return at === -1 ? null : args[at + 1] }
const step = message => console.error(`[e2e] ${message}`)
const harness = option('--harness'), oldInstaller = option('--old'), newInstaller = option('--new'), out = option('--out')
const plans = args.flatMap((value, i) => (value === '--plan' ? [[args[i + 1], args[i + 2]]] : []))
if (!harness || !oldInstaller || !newInstaller) {
  console.error('usage: app-feed-e2e.mjs --harness <staging root> --old <installer> --new <installer> [--out report.json] [--plan a.blockmap b.blockmap]')
  process.exit(2)
}

// ── The official client code ────────────────────────────────────────────────────────────────────
const desktop = resolve(harness, 'apps/desktop')
const requireDesktop = createRequire(join(desktop, 'package.json'))
const updaterRoot = resolve(requireDesktop.resolve('electron-updater/package.json'), '..')
const requireUpdater = createRequire(join(updaterRoot, 'package.json'))
const runtime = requireUpdater('builder-util-runtime')
const semver = requireUpdater('semver')
const { GenericDifferentialDownloader } = requireUpdater('./out/differentialDownloader/GenericDifferentialDownloader.js')
const { computeOperations, OperationKind } = requireUpdater('./out/differentialDownloader/downloadPlanBuilder.js')
const { DesktopUpdateProvider } = await import(pathToFileURL(join(desktop, 'src/updates/electron-updater/provider.ts')).href)
const updaterVersion = JSON.parse(readFileSync(join(updaterRoot, 'package.json'), 'utf8')).version

// ── The market, in process ──────────────────────────────────────────────────────────────────────
const server = resolve(import.meta.dirname, '..')
const { default: worker } = await import(pathToFileURL(join(server, '_worker.js')).href)
const { APP_RELEASES_URL } = await import(pathToFileURL(join(server, 'services/app-release-notes.js')).href)
const { rolloutBucket } = await import(pathToFileURL(join(server, 'services/rollouts.js')).href)
const db = new DatabaseSync(':memory:')
for (const file of readdirSync(join(server, 'database/migrations')).filter(name => name.endsWith('.sql')).sort()) db.exec(readFileSync(join(server, 'database/migrations', file), 'utf8'))
const wrap = (sql, values = []) => ({ bind: (...v) => wrap(sql, v), first: async () => db.prepare(sql).get(...values) ?? null,
  all: async () => ({ results: db.prepare(sql).all(...values) }), run: async () => db.prepare(sql).run(...values) })
const env = { MARKET_ADMIN_TOKEN: 'e2e-admin', MARKET_HMAC_SECRET: 'e2e-hmac', MARKET_DB: { prepare: wrap,
  batch: async statements => { db.exec('BEGIN'); try { for (const s of statements) await s.run(); db.exec('COMMIT') } catch (e) { db.exec('ROLLBACK'); throw e } } } }
const admin = async (method, path, data) => {
  const response = await worker.fetch(new Request(`https://market.e2e/api/v1${path}`, { method, headers: { Authorization: 'Bearer e2e-admin', Origin: 'https://market.e2e' },
    ...(data ? { body: JSON.stringify(data) } : {}) }), env, {})
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
}

// ── Two releases from the real builds ───────────────────────────────────────────────────────────
const sha512 = path => new Promise((done, fail) => {
  const hash = createHash('sha512')
  createReadStream(path).on('data', chunk => hash.update(chunk)).on('end', () => done(hash.digest('base64'))).on('error', fail)
})
const REPO = '/TokensAPI/TokensCowork/releases/download'
const files = new Map() // release path -> local file or text
const releases = []
step("loaded the official client; hashing installers")
for (const [version, installer] of [['0.8.0', oldInstaller], ['0.8.1', newInstaller]]) {
  const name = `TokensCowork-${version}-win-x64.exe`
  const digest = await sha512(installer)
  const size = statSync(installer).size
  const feed = `version: ${version}\nfiles:\n  - url: ${name}\n    sha512: ${digest}\n    size: ${size}\npath: ${name}\nsha512: ${digest}\nreleaseDate: '2026-12-10T00:00:00.000Z'\nstagingPercentage: 50\n`
  files.set(`${REPO}/v${version}/${name}`, { path: installer })
  files.set(`${REPO}/v${version}/${name}.blockmap`, { path: `${installer}.blockmap` })
  files.set(`${REPO}/v${version}/TokensCowork-${version}-win-x64.yml`, { text: feed })
  let id = releases.length * 10
  const asset = assetName => ({ id: ++id, name: assetName, updated_at: '2026-12-10T00:00:00Z', browser_download_url: `https://github.com${REPO}/v${version}/${assetName}` })
  releases.unshift({ tag_name: `v${version}`, draft: false, prerelease: true, published_at: '2026-12-10T00:00:00Z',
    body: `# TokensCowork v${version}\n\n端到端演练版本。\n\n## 本次更新\n\n### ✨ 新功能\n\n- 增量更新。\n\n<a name="release-notes-en"></a>\n\n## What's New\n\n### ✨ Features\n\n- Differential updates.\n`,
    assets: [asset(name), asset(`${name}.blockmap`), asset(`TokensCowork-${version}-win-x64.yml`)], size, digest })
}

// ── Local "GitHub": 302 to a blob host; Range as GitHub's storage answers it, or multipart ──────
let multiRange = 'refuse'
const served = { requests: 0, ranges: 0, bytes: 0, refused: 0, redirects: 0 }
const sendRange = (res, file, start, end) => new Promise((done, fail) => {
  const stream = createReadStream(file, { start, end })
  stream.on('data', chunk => { served.bytes += chunk.length })
  stream.on('error', fail).on('end', done)
  stream.pipe(res, { end: false })
})
const github = createServer(async (req, res) => {
  served.requests++
  const url = new URL(req.url, 'http://local')
  if (url.pathname.startsWith(REPO)) {
    served.redirects++
    res.writeHead(302, { location: `/blob${url.pathname}?sig=e2e&se=${Date.now() + 3600_000}` }).end()
    return
  }
  const entry = url.pathname.startsWith('/blob/') ? files.get(url.pathname.slice(5)) : null
  if (!entry) { res.writeHead(404).end('not found'); return }
  if (entry.text) { served.bytes += Buffer.byteLength(entry.text); res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(entry.text); return }
  const size = statSync(entry.path).size
  const ranges = /^bytes=(.+)$/u.exec(req.headers.range ?? '')?.[1].split(',').map(part => part.trim().split('-').map(Number)) ?? null
  if (!ranges) {
    res.writeHead(200, { 'content-length': size, 'accept-ranges': 'bytes', 'content-type': 'application/octet-stream' })
    await sendRange(res, entry.path, 0, size - 1); res.end(); return
  }
  served.ranges += ranges.length
  if (ranges.length === 1) {
    const [start, end] = ranges[0]
    res.writeHead(206, { 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes', 'content-type': 'application/octet-stream' })
    await sendRange(res, entry.path, start, end); res.end(); return
  }
  if (multiRange === 'refuse') {
    // What release-assets.githubusercontent.com answers to `Range: bytes=a-b, c-d` (measured 2026-12-10).
    served.refused++
    res.writeHead(501, { 'content-type': 'application/octet-stream' }).end('Unsupported client range'); return
  }
  const boundary = 'e2e-boundary'
  res.writeHead(206, { 'content-type': `multipart/byteranges; boundary=${boundary}`, 'accept-ranges': 'bytes' })
  for (const [start, end] of ranges) {
    res.write(`\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\nContent-Range: bytes ${start}-${end}/${size}\r\n\r\n`)
    await sendRange(res, entry.path, start, end)
  }
  res.end(`\r\n--${boundary}--\r\n`)
})
const market = createServer(async (req, res) => {
  const response = await worker.fetch(new Request(`http://download.e2e${req.url}`, { method: req.method, headers: req.headers }), env, {})
  res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()))
})
step("releases hashed; starting servers")
await Promise.all([github, market].map(s => new Promise(done => s.listen(0, '127.0.0.1', done))))
const githubPort = github.address().port, marketPort = market.address().port

// The market reads GitHub through the same local host.
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = String(input)
  if (url === APP_RELEASES_URL) return Response.json(releases.map(({ size: _s, digest: _d, ...release }) => release))
  if (url.startsWith('https://github.com/')) return realFetch(url.replace('https://github.com', `http://127.0.0.1:${githubPort}`), init)
  throw new Error(`unexpected fetch ${url}`)
}

// ── A Node executor that behaves like Electron's net for the updater ────────────────────────────
// github.com resolves to the local GitHub; redirects are followed automatically unless the request
// asks for `redirect: 'manual'`, in which case a 'redirect' event and followRedirect() as in Electron.
class NetRequest extends EventEmitter {
  constructor(options) { super(); this.options = options; this.pending = null; this.current = null }
  target(options) {
    const local = options.hostname === 'github.com' || options.host === 'github.com'
    return { protocol: 'http:', hostname: '127.0.0.1', port: local ? githubPort : options.port, path: options.path, method: options.method ?? 'GET', headers: options.headers }
  }
  send(options, hops = 0) {
    this.current = httpRequest(this.target(options), response => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        response.resume()
        const next = new URL(response.headers.location, `http://${options.hostname ?? options.host}${options.port ? `:${options.port}` : ''}`)
        const moved = { ...options, protocol: next.protocol, hostname: next.hostname, host: next.hostname, port: next.port, path: next.pathname + next.search }
        if (options.redirect === 'manual') { this.pending = moved; this.emit('redirect', response.statusCode, options.method ?? 'GET', next.href); return }
        if (hops > 10) { this.emit('error', new Error('too many redirects')); return }
        this.send(moved, hops + 1)
        return
      }
      this.emit('response', response)
    })
    this.current.on('error', error => this.emit('error', error))
    this.current.end()
  }
  end() { this.send(this.options) }
  followRedirect() { const next = this.pending; this.pending = null; this.send(next) }
  abort() { this.current?.destroy(); this.emit('abort') }
}
class NodeNetExecutor extends runtime.HttpExecutor {
  createRequest(options, callback) {
    const request = new NetRequest(options)
    request.on('response', callback)
    return request
  }
  // As ElectronHttpExecutor does for `redirect: 'manual'` downloads (yml, blockmaps, full download).
  addRedirectHandlers(request, options, reject, redirectCount, handler) {
    request.on('redirect', (statusCode, method, redirectUrl) => {
      request.abort()
      if (redirectCount > this.maxRedirects) reject(this.createMaxRedirectError())
      else handler(runtime.HttpExecutor.prepareRedirectUrlOptions(redirectUrl, options))
    })
  }
}
const executor = new NodeNetExecutor()
const logs = []
const logger = { info: m => logs.push(String(m)), warn: m => logs.push(`warn: ${m}`), error: m => logs.push(`error: ${m}`) }

// ── 1. The feed through the official provider ───────────────────────────────────────────────────
step("seeding rollouts")
await admin('POST', '/app-releases', { version: '0.8.0' })
await admin('PATCH', '/app-releases/0.8.0', { status: 'full' })
await admin('POST', '/app-releases', { version: '0.8.1' })
await admin('PATCH', '/app-releases/0.8.1', { status: 'rolling', percent: 50 })
const device = async inside => { for (;;) { const id = randomUUID(); if ((await rolloutBucket(id, '0.8.1') < 50) === inside) return id } }
const providerFor = (deviceId, current) => new DesktopUpdateProvider(
  { provider: 'generic', url: `http://127.0.0.1:${marketPort}/dsh-desk/feeds/win-x64` },
  { channel: 'stable', isAddNoCacheQuery: false },
  { isUseMultipleRangeRequest: true, platform: 'win32', executor },
  () => ({ configVersion: '1', channel: 'stable', channelSource: 'default', clientVersion: current, bundledDshVersion: '0.2.3-alpha.4', platform: 'win32', arch: 'x64' }),
  async () => deviceId,
)
const check = async (deviceId, current) => {
  const provider = providerFor(deviceId, current)
  const info = await provider.getLatestVersion()
  return { provider, info, available: semver.gt(info.version, current) && info.stagingPercentage == null }
}
const inside = await device(true), outside = await device(false)
step("checking the feed")
const offered = await check(inside, '0.8.0')
const notOffered = await check(outside, '0.8.0')
const report = {
  electronUpdater: updaterVersion,
  feed: {
    inside: { device: inside, version: offered.info.version, available: offered.available, stagingPercentage: offered.info.stagingPercentage ?? null,
      files: offered.info.files, releaseNotes: offered.info.releaseNotes },
    outside: { device: outside, version: notOffered.info.version, available: notOffered.available },
    installations: db.prepare('SELECT installation_id,version,platform,arch,offered_version FROM app_installations ORDER BY offered_version').all().map(row => ({ ...row })),
  },
}
if (!offered.available || notOffered.available) throw new Error('the feed did not follow the rollout')

// ── 2. The differential download the updater would run ─────────────────────────────────────────
step("feed checked; reading blockmaps")
const [fileInfo] = offered.provider.resolveFiles(offered.info)
const [oldMapUrl, newMapUrl] = await offered.provider.getBlockMapFiles(fileInfo.url, '0.8.0', offered.info.version)
const blockmap = async url => JSON.parse(gunzipSync(await executor.downloadToBuffer(url, { headers: null, cancellationToken: new runtime.CancellationToken() })).toString())
const [oldMap, newMap] = await Promise.all([blockmap(oldMapUrl), blockmap(newMapUrl)])
const plan = (a, b) => {
  const operations = computeOperations(a, b, logger)
  let download = 0, copy = 0, downloads = 0
  for (const op of operations) if (op.kind === OperationKind.DOWNLOAD) { download += op.end - op.start; downloads++ } else copy += op.end - op.start
  return { download, copy, total: download + copy, ranges: downloads, percent: +(100 * download / (download + copy)).toFixed(2) }
}
report.blockmaps = { old: oldMapUrl.pathname, new: newMapUrl.pathname }
report.plan = plan(oldMap, newMap)
const work = mkdtempSync(join(tmpdir(), 't0127-e2e-'))
const runs = []
step("differential downloads")
for (const [label, mode, multi] of [
  ['official client (multi-range) vs GitHub', 'refuse', true],
  ['official client (multi-range) vs multipart-capable host', 'multipart', true],
  ['single-range client vs GitHub', 'refuse', false],
]) {
  multiRange = mode
  Object.assign(served, { requests: 0, ranges: 0, bytes: 0, refused: 0, redirects: 0 })
  logs.length = 0
  const target = join(work, `${runs.length}.exe`)
  const started = Date.now()
  let error = null
  try {
    await new GenericDifferentialDownloader(fileInfo.info, executor, {
      newUrl: fileInfo.url, oldFile: oldInstaller, newFile: target, logger, isUseMultipleRangeRequest: multi,
      requestHeaders: null, cancellationToken: new runtime.CancellationToken(),
    }).download(oldMap, newMap)
  } catch (failure) { error = String(failure?.message ?? failure).split('\n')[0] }
  const ok = !error && (await sha512(target)) === offered.info.files[0].sha512
  runs.push({ label, ok, error, fallsBackToFullDownload: !ok, servedBytes: served.bytes, requests: served.requests, redirects: served.redirects,
    ranges: served.ranges, refusedMultiRange: served.refused, ms: Date.now() - started, log: logs.filter(line => /To download|Redirect|Differential/u.test(line)).slice(0, 3) })
  rmSync(target, { force: true })
}
rmSync(work, { recursive: true, force: true })
report.downloads = runs
report.otherPlans = plans.map(([a, b]) => ({ old: a, new: b, ...plan(JSON.parse(gunzipSync(readFileSync(a))), JSON.parse(gunzipSync(readFileSync(b)))) }))
report.installer = { size: releases[0].size }
github.close(); market.close()
const text = JSON.stringify(report, null, 2)
if (out) writeFileSync(out, text)
console.log(text)
