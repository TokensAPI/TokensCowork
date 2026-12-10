#!/usr/bin/env node
/* ====================================================================
 * 更新链路端到端（不启动应用）
 *   node build/pipeline/update-feed-e2e.mjs --harness <staging> --market <market/server 目录>
 *     --old <演练产物目录 win-x64> --new <演练产物目录 win-x64> [--out report.json] [--real-identity]
 *
 * - 安装包：两次演练的真实 Windows 产物，经本仓库 release-assets.mjs 组装成 Release v0.8.0 / v0.8.1 的附件
 *   （正式文件名 + TokensCowork-<版本>-win-x64.yml）；字节是真实构建的，版本号是 Release 的。
 * - 市场：T0127 分支的市场服务（进程内、内存库），回答 /dsh-desk/feeds/win-x64/stable.yml；GitHub 用本地
 *   模拟：302 到存储域名、单段 Range 206、多段 Range 按实测回 501。
 * - 客户端：staging 里产品改过的官方 provider（provider.ts + tokenscowork-feed.ts）经
 *   installDesktopUpdateProvider 装到一个仿 AppUpdater 上（与官方用例同样的形状），electron-updater 6.8.9 的
 *   GenericDifferentialDownloader 按 provider 的 isUseMultipleRangeRequest 下载差分。Key 由 provider 从
 *   DSH_HOME/.credentials.yaml 读取（夹具，或 --real-identity 时为 ~/.dsh 只读）。
 * 灰度：0.8.0 全量；0.8.1 发布中 0%，只给账号先发名单里的用户。
 *   默认：市场的 TokensAPI 身份查询用桩（夹具 Key → 用户 4242）。
 *   --real-identity：市场向真实 TokensAPI 查一次 Key 的账号（只在 20:00 后用），名单是该账号。
 * Key 不打印；报告里只有「带了 / 没带」。
 * ==================================================================== */
import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createReadStream, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { gunzipSync } from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'

if (!process.execArgv.includes('--experimental-transform-types')) {
  const run = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', ...process.argv.slice(1)], { stdio: 'inherit' })
  process.exit(run.status ?? 1)
}

const { values } = parseArgs({ options: {
  harness: { type: 'string' }, market: { type: 'string' }, old: { type: 'string' }, new: { type: 'string' }, out: { type: 'string' },
  'real-identity': { type: 'boolean', default: false },
} })
for (const name of ['harness', 'market', 'old', 'new']) if (!values[name]) throw new Error(`--${name} is required`)
const step = message => console.error(`[e2e] ${message}`)
const { assembleRelease, parseFeed } = await import(pathToFileURL(resolve(import.meta.dirname, 'release-assets.mjs')).href)

// ── 官方客户端代码（产品覆盖后的 staging） ─────────────────────────────────────────────────────
const desktop = resolve(values.harness, 'apps/desktop')
const requireDesktop = createRequire(join(desktop, 'package.json'))
const updaterRoot = resolve(requireDesktop.resolve('electron-updater/package.json'), '..')
const requireUpdater = createRequire(join(updaterRoot, 'package.json'))
const runtime = requireUpdater('builder-util-runtime')
const { GenericDifferentialDownloader } = requireUpdater('./out/differentialDownloader/GenericDifferentialDownloader.js')
const { computeOperations, OperationKind } = requireUpdater('./out/differentialDownloader/downloadPlanBuilder.js')
const providerModule = await import(pathToFileURL(join(desktop, 'src/updates/electron-updater/provider.ts')).href)
const feedModule = await import(pathToFileURL(join(desktop, 'src/updates/electron-updater/tokenscowork-feed.ts')).href)
const { releaseNotesText } = feedModule
const updaterVersion = JSON.parse(readFileSync(join(updaterRoot, 'package.json'), 'utf8')).version

// ── 两个 Release：真实构建字节，经 release-assets.mjs 组装 ─────────────────────────────────────
const work = mkdtempSync(join(tmpdir(), 't0129-e2e-'))
const REPO = '/TokensAPI/TokensCowork/releases/download'
const assets = new Map() // release path -> local file
const releases = []
const body = version => `# TokensCowork v${version}\n\n端到端演练版本 ${version}。\n\n## 本次更新\n\n### ✨ 新功能\n\n- 增量更新只下载变化的部分。\n\n`
  + `<a name="release-notes-en"></a>\n\n## What's New\n\n### ✨ Features\n\n- Updates download only the changed blocks.\n`
for (const [version, dir] of [['0.8.0', values.old], ['0.8.1', values.new]]) {
  const source = resolve(dir)
  let feedName = readdirSync(source).find(name => /^(?:stable|latest)\.yml$/u.test(name))
  let feedText
  if (feedName) feedText = readFileSync(join(source, feedName), 'utf8')
  else {
    // 早于 updates.unsigned-windows-feed 的演练（如 T0127 用过的 .76）没有 stable.yml：按安装包补一份 electron-builder 格式的清单。
    const exe = readdirSync(source).find(name => name.endsWith('.exe'))
    const build = /^TokensCowork-(.+)-win-x64(?:-unsigned)?\.exe$/u.exec(exe ?? '')?.[1]
    if (!build) throw new Error(`${source}: no Windows installer`)
    const sha = createHash('sha512').update(readFileSync(join(source, exe))).digest('base64')
    feedName = 'stable.yml'
    feedText = `version: ${build}\nfiles:\n  - url: ${exe}\n    sha512: ${sha}\n    size: ${statSync(join(source, exe)).size}\npath: ${exe}\nsha512: ${sha}\nreleaseDate: '2026-12-09T18:15:00.000Z'\n`
  }
  const build = parseFeed(feedText).version
  // 同一份字节按 Release 版本号命名（硬链接，不复制 300 MB）。
  const staged = join(work, `in-${version}`, 'rehearsal-win-x64')
  mkdirSync(staged, { recursive: true })
  for (const name of readdirSync(source)) {
    if (!/\.(?:exe|blockmap)$/u.test(name)) continue
    linkSync(join(source, name), join(staged, name.replaceAll(build, version)))
  }
  writeFileSync(join(staged, feedName), feedText.replaceAll(build, version))
  const out = join(work, `release-${version}`)
  const files = await assembleRelease({ product: 'TokensCowork', version, from: join(work, `in-${version}`), out, targets: ['win-x64'] })
  for (const name of files) assets.set(`${REPO}/v${version}/${name}`, join(out, name))
  let id = releases.length * 100
  releases.unshift({ tag_name: `v${version}`, draft: false, prerelease: true, published_at: '2026-12-10T00:00:00Z', body: body(version),
    assets: files.map(name => ({ id: ++id, name, updated_at: '2026-12-10T00:00:00Z', browser_download_url: `https://github.com${REPO}/v${version}/${name}` })),
    build, files })
  step(`release v${version} from build ${build}: ${files.join(', ')}`)
}

// ── 市场（进程内） ────────────────────────────────────────────────────────────────────────────
const server = resolve(values.market)
const { default: worker } = await import(pathToFileURL(join(server, '_worker.js')).href)
const { APP_RELEASES_URL } = await import(pathToFileURL(join(server, 'services/app-release-notes.js')).href)
const db = new DatabaseSync(':memory:')
for (const file of readdirSync(join(server, 'database/migrations')).filter(name => name.endsWith('.sql')).sort()) db.exec(readFileSync(join(server, 'database/migrations', file), 'utf8'))
const wrap = (sql, bound = []) => ({ bind: (...v) => wrap(sql, v), first: async () => db.prepare(sql).get(...bound) ?? null,
  all: async () => ({ results: db.prepare(sql).all(...bound) }), run: async () => db.prepare(sql).run(...bound) })
const FIXTURE_KEY = 'sk-t0129-e2e-fixture-key'
const FIXTURE_USER = 4242
const identityCalls = { stub: 0 }
const env = { MARKET_ADMIN_TOKEN: 'e2e-admin', MARKET_HMAC_SECRET: 'e2e-hmac', MARKET_DB: { prepare: wrap,
  batch: async statements => { db.exec('BEGIN'); try { for (const s of statements) await s.run(); db.exec('COMMIT') } catch (e) { db.exec('ROLLBACK'); throw e } } } }
let earlyUser = FIXTURE_USER
let keyHome
if (values['real-identity']) {
  // 真实 TokensAPI：市场按 Key 查一次账号。Key 与账号 id 只由脚本从 ~/.dsh 读，不打印。
  env.MARKET_ORGANIZATIONS_BASE_URL = 'https://tokensapi.ai'
  keyHome = join(homedir(), '.dsh')
  const refs = readFileSync(join(keyHome, '.credentials.yaml'), 'utf8')
  const user = /^ {2}TOKENSAPI_USER_ID: ['"]?(\d+)['"]?\s*$/mu.exec(refs)?.[1]
  if (!user || !feedModule.keyFromCredentials(refs)) throw new Error('~/.dsh/.credentials.yaml has no TokensAPI Key / user id')
  earlyUser = Number(user)
} else {
  env.MARKET_ORGANIZATIONS = {
    resolveOrganization: async () => null,
    resolveIdentity: async key => { identityCalls.stub++; return key === FIXTURE_KEY ? { organization: null, user: { id: FIXTURE_USER, name: 'E2E' } } : { organization: null, user: null } },
  }
  keyHome = join(work, 'home-with-key')
  mkdirSync(keyHome)
  writeFileSync(join(keyHome, '.credentials.yaml'), `version: 1\nrefs:\n  TOKENSAPI_API_KEY: "${FIXTURE_KEY}"\n`)
}
const emptyHome = join(work, 'home-without-key')
mkdirSync(emptyHome)
const admin = async (method, path, data) => {
  const response = await worker.fetch(new Request(`https://market.e2e/api/v1${path}`, { method, headers: { Authorization: 'Bearer e2e-admin', Origin: 'https://market.e2e' },
    ...(data ? { body: JSON.stringify(data) } : {}) }), env, {})
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
}

// ── 本地 GitHub：302 → 存储；单段 Range 206；多段 501 ─────────────────────────────────────────────
const served = { requests: 0, ranges: 0, bytes: 0, refused: 0, authorization: 0 }
const sendRange = (res, file, start, end) => new Promise((done, fail) => {
  const stream = createReadStream(file, { start, end })
  stream.on('data', chunk => { served.bytes += chunk.length })
  stream.on('error', fail).on('end', done)
  stream.pipe(res, { end: false })
})
const github = createServer(async (req, res) => {
  served.requests++
  if (req.headers.authorization) served.authorization++
  const url = new URL(req.url, 'http://local')
  if (url.pathname.startsWith(REPO)) { res.writeHead(302, { location: `/blob${url.pathname}?sig=e2e` }).end(); return }
  const file = url.pathname.startsWith('/blob/') ? assets.get(url.pathname.slice(5)) : undefined
  if (!file) { res.writeHead(404).end('not found'); return }
  const size = statSync(file).size
  const ranges = /^bytes=(.+)$/u.exec(req.headers.range ?? '')?.[1].split(',').map(part => part.trim().split('-').map(Number)) ?? null
  if (!ranges) { res.writeHead(200, { 'content-length': size, 'accept-ranges': 'bytes' }); await sendRange(res, file, 0, size - 1); res.end(); return }
  served.ranges += ranges.length
  if (ranges.length > 1) { served.refused++; res.writeHead(501).end('Unsupported client range'); return }
  const [[start, end]] = ranges
  res.writeHead(206, { 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes' })
  await sendRange(res, file, start, end); res.end()
})
const feedRequests = []
const market = createServer(async (req, res) => {
  feedRequests.push({ path: req.url, authorization: Boolean(req.headers.authorization), locale: req.headers['x-client-locale'] ?? null })
  const response = await worker.fetch(new Request(`http://download.e2e${req.url}`, { method: req.method, headers: req.headers }), env, {})
  res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()))
})
await Promise.all([github, market].map(s => new Promise(done => s.listen(0, '127.0.0.1', done))))
const githubPort = github.address().port, marketPort = market.address().port
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = String(input)
  if (url === APP_RELEASES_URL) return Response.json(releases.map(({ build: _b, files: _f, ...release }) => release))
  if (url.startsWith('https://github.com/')) return realFetch(url.replace('https://github.com', `http://127.0.0.1:${githubPort}`), init)
  if (values['real-identity'] && url.startsWith('https://tokensapi.ai/')) { identityCalls.real = (identityCalls.real ?? 0) + 1; return realFetch(input, init) }
  throw new Error(`unexpected fetch ${url}`)
}

// ── 仿 Electron net 的执行器（跟随重定向；manual 时发 redirect 事件） ──────────────────────────────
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
  createRequest(options, callback) { const request = new NetRequest(options); request.on('response', callback); return request }
  addRedirectHandlers(request, options, reject, redirectCount, handler) {
    request.on('redirect', (statusCode, method, redirectUrl) => {
      request.abort()
      if (redirectCount > this.maxRedirects) reject(this.createMaxRedirectError())
      else handler(runtime.HttpExecutor.prepareRedirectUrlOptions(redirectUrl, options))
    })
  }
}
const executor = new NodeNetExecutor()

// ── 客户端：产品 provider 装在仿 AppUpdater 上（官方用例的形状） ───────────────────────────────────
const DEVICE = randomUUID()
async function check({ home, locale, current = '0.8.0' }) {
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  feedModule.setTokensCoworkFeedLocale(() => locale)
  try {
    const updater = {
      channel: 'stable', isAddNoCacheQuery: false,
      app: { whenReady: async () => {} },
      clientPromise: null,
      configOnDisk: { value: Promise.resolve({ provider: 'generic', url: `http://127.0.0.1:${marketPort}/dsh-desk/feeds/win-x64/` }) },
      stagingUserIdPromise: { value: Promise.resolve(DEVICE) },
      // 官方 AppUpdater 给的是多段模式；产品覆盖应把它改成单段。
      createProviderRuntimeOptions: () => ({ isUseMultipleRangeRequest: true, platform: 'win32', executor }),
      async getUpdateInfoAndProvider() {
        const provider = await this.clientPromise
        return { info: await provider.getLatestVersion(), provider }
      },
    }
    providerModule.installDesktopUpdateProvider(updater, () => ({ configVersion: '1', channel: 'stable', channelSource: 'default',
      clientVersion: current, bundledDshVersion: '0.2.3-alpha.4', platform: 'win32', arch: 'x64' }))
    return await updater.getUpdateInfoAndProvider()
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    feedModule.setTokensCoworkFeedLocale(() => undefined)
  }
}

step('seeding rollouts: 0.8.0 full; 0.8.1 rolling 0 % with one account on its early list')
await admin('POST', '/app-releases', { version: '0.8.0' })
await admin('PATCH', '/app-releases/0.8.0', { status: 'full' })
// 名单上的人须在市场的「用户」名录里（后台先授权过的人）；这里直接放进名录，免得为核对再查 TokensAPI。
db.prepare('INSERT INTO market_users (id, name) VALUES (?, ?)').run(earlyUser, 'E2E account')
await admin('POST', '/app-releases', { version: '0.8.1' })
await admin('PATCH', '/app-releases/0.8.1', { status: 'rolling', percent: 0, earlyUsers: [earlyUser] })

const report = { electronUpdater: updaterVersion, identity: values['real-identity'] ? 'real TokensAPI' : 'stub', builds: releases.map(r => ({ tag: r.tag_name, build: r.build, files: r.files })) }
const zh = await check({ home: keyHome, locale: 'zh-CN' })
const en = await check({ home: keyHome, locale: 'en' })
const anonymous = await check({ home: emptyHome, locale: 'zh-CN' })
report.rollout = {
  withKey: { version: zh.info.version, notes: releaseNotesText(zh.info.releaseNotes) ?? null },
  withKeyEnglish: { version: en.info.version, notes: releaseNotesText(en.info.releaseNotes) ?? null },
  withoutKey: { version: anonymous.info.version, files: anonymous.info.files.length },
  feedRequests: feedRequests.map(({ path, ...rest }) => ({ path: path.replace(/\?.*$/u, ''), ...rest })),
  identityLookups: identityCalls,
  singleRange: zh.provider.isUseMultipleRangeRequest === false,
}
const ok = { rollout: zh.info.version === '0.8.1' && en.info.version === '0.8.1' && anonymous.info.version === '0.8.0' && anonymous.info.files.length === 0,
  locale: /增量更新/u.test(report.rollout.withKey.notes ?? '') && /Updates download only/u.test(report.rollout.withKeyEnglish.notes ?? '')
    && !/增量更新/u.test(report.rollout.withKeyEnglish.notes ?? ''),
  keyOnFeedOnly: feedRequests.slice(0, 2).every(r => r.authorization) && !feedRequests[2].authorization }
step(`rollout: with Key ${zh.info.version}, without Key ${anonymous.info.version}`)

// ── 差分下载：provider 的单段模式 vs 官方多段模式（对照） ─────────────────────────────────────────
const [fileInfo] = zh.provider.resolveFiles(zh.info)
const [oldMapUrl, newMapUrl] = await zh.provider.getBlockMapFiles(fileInfo.url, '0.8.0', zh.info.version)
const blockmap = async url => JSON.parse(gunzipSync(await executor.downloadToBuffer(url, { headers: null, cancellationToken: new runtime.CancellationToken() })).toString())
const [oldMap, newMap] = await Promise.all([blockmap(oldMapUrl), blockmap(newMapUrl)])
let planned = 0, total = 0
for (const op of computeOperations(oldMap, newMap, { info: () => {}, warn: () => {}, error: () => {} })) { total += op.end - op.start; if (op.kind === OperationKind.DOWNLOAD) planned += op.end - op.start }
const oldInstaller = assets.get(`${REPO}/v0.8.0/TokensCowork-0.8.0-win-x64.exe`)
const digest = path => new Promise((done, fail) => { const h = createHash('sha512'); createReadStream(path).on('data', c => h.update(c)).on('end', () => done(h.digest('base64'))).on('error', fail) })
report.blockmaps = { old: oldMapUrl.pathname, new: newMapUrl.pathname }
report.downloads = []
for (const [label, multi] of [['product client (single range) vs GitHub', zh.provider.isUseMultipleRangeRequest], ['official default (multi-range) vs GitHub', true]]) {
  Object.assign(served, { requests: 0, ranges: 0, bytes: 0, refused: 0, authorization: 0 })
  const target = join(work, `download-${report.downloads.length}.exe`)
  let error = null
  const started = Date.now()
  try {
    await new GenericDifferentialDownloader(fileInfo.info, executor, { newUrl: fileInfo.url, oldFile: oldInstaller, newFile: target,
      logger: { info: () => {}, warn: () => {}, error: () => {} }, isUseMultipleRangeRequest: multi, requestHeaders: null,
      cancellationToken: new runtime.CancellationToken() }).download(oldMap, newMap)
  } catch (failure) { error = String(failure?.message ?? failure).split('\n')[0] }
  const verified = !error && (await digest(target)) === zh.info.files[0].sha512
  report.downloads.push({ label, multiRange: multi, ok: verified, error, servedBytes: served.bytes, requests: served.requests, ranges: served.ranges,
    refusedMultiRange: served.refused, downloadsWithAuthorization: served.authorization, ms: Date.now() - started })
  rmSync(target, { force: true })
}
report.plan = { download: planned, total, percent: +(100 * planned / total).toFixed(2) }
ok.differential = report.downloads[0].ok && report.downloads[0].servedBytes < total * 0.2 && !report.downloads[1].ok
ok.noKeyOnDownloads = report.downloads.every(d => d.downloadsWithAuthorization === 0)
report.ok = ok
github.close(); market.close()
rmSync(work, { recursive: true, force: true })
const text = JSON.stringify(report, null, 2)
if (values.out) writeFileSync(values.out, `${text}\n`)
console.log(text)
process.exitCode = Object.values(ok).every(Boolean) ? 0 : 1
