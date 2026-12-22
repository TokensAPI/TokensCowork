/**
 * Screenshots of every console page, for looking at a layout before anyone else does.
 *
 * Starts the local QA server (ops/market-dev.mjs --offline: fictional fixtures, network blocked,
 * memory only) on a free loopback port, adds one fictional documentation page with an image,
 * then drives the Edge or Chrome already installed here, headless, over the DevTools protocol
 * (Node's own WebSocket; no npm dependency). It signs in as the platform administrator and
 * captures each page light, dark and narrow (400 px). Nothing outside this machine is contacted
 * and nothing in the repository is written: the pictures go to a temporary folder, printed at
 * the end. The browser and the server it started are stopped by their process ids.
 *
 * The console is the build in admin/console/ (npm --prefix admin-web run build). `-menu`, `-dialog`
 * and the like are a page with a menu or dialog open. The local server sends the real security
 * headers, so every page is also checked for Content-Security-Policy violations and uncaught
 * errors; any one fails the run.
 *
 * Usage: node ops/market-screenshots.mjs [--out <folder>] [--only keys,session-logs] [--variants wide-light,wide-dark,light,dark,narrow]
 * Browser: MARKET_SCREENSHOT_BROWSER, else Edge, else Chrome at their usual Windows paths.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { crc32, deflateSync, gzipSync } from 'node:zlib'
import { randomBytes, randomUUID } from 'node:crypto'
import { DEMO_PARENT } from './session-log-demo.mjs'

// A fictional session with a gap: 400 events stored with seq 0-449, seq 100-149 never arrived.
const GAP_SESSION = 'session-00000000-0000-4000-8000-0000000000a1'

const root = resolve(import.meta.dirname, '..')
const argument = name => { const at = process.argv.indexOf(name); return at === -1 ? '' : process.argv[at + 1] ?? '' }
const stamp = new Date().toISOString().replace(/[-:]/gu, '').replace(/\..*$/u, '').replace('T', '-')
const out = resolve(argument('--out') || join(tmpdir(), `market-screenshots-${stamp}`))
const only = new Set(argument('--only').split(',').filter(Boolean))
const TOKEN = 'screenshots-' + randomBytes(12).toString('hex')
const sleep = ms => new Promise(done => setTimeout(done, ms))

// The default three, plus a wide screen (1920 px) on request: --variants wide-light,wide-dark,light,…
const ALL_VARIANTS = [
  { name: 'wide-light', width: 1920, height: 1080, scheme: 'light', mobile: false },
  { name: 'wide-dark', width: 1920, height: 1080, scheme: 'dark', mobile: false },
  { name: 'light', width: 1440, height: 900, scheme: 'light', mobile: false },
  { name: 'dark', width: 1440, height: 900, scheme: 'dark', mobile: false },
  { name: 'narrow', width: 400, height: 860, scheme: 'light', mobile: true },
]
const chosenVariants = new Set(argument('--variants').split(',').filter(Boolean))
const VARIANTS = ALL_VARIANTS.filter(variant => chosenVariants.size ? chosenVariants.has(variant.name) : !variant.name.startsWith('wide-'))
// Each page, and what has to be on screen before it counts as drawn: the console's pages (at /admin/,
// the addresses they have always had), a few of them with a menu or a dialog open (`action`), the
// docs center as the administrator opens it and as TokensCowork opens it (a one-time code), and the
// API reference.
const pageReady = title => `document.querySelector('main .page-title')?.textContent === ${JSON.stringify(title)}`
const rowsReady = title => `${pageReady(title)} && document.querySelectorAll('main tbody tr').length > 0`
const clickFirst = selector => `document.querySelector(${JSON.stringify(selector)}).click()`
// Types into an input as a person would (the picker waits a moment, then searches), and waits for the answer.
const typeInto = (selector, text) => `{ const input = document.querySelector(${JSON.stringify(selector)}); input.value = ${JSON.stringify(text)}
  input.dispatchEvent(new Event('input', { bubbles: true })); await new Promise(done => setTimeout(done, 900)) }`
// Clicks the visible button that reads `text`.
const clickText = text => `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)} && b.offsetParent).click()`
const detailReady = `document.querySelectorAll('main .log-turn').length > 0`
const releaseReady = `!!document.querySelector(".scope-early") && !document.querySelector("section[aria-labelledby=release-info-title] [role=status]")`
const switchReady = `!!document.querySelector("section[aria-labelledby=rollout-switch-title]")`
function pages(origin, docs, rollout, lists) {
  const admin = `${origin}/admin/`
  // A row's action: its button, or the item of its 「更多」 menu (kept in the row; clicked directly).
  const row = label => clickFirst(`main tbody [aria-label$=" ${label}"]`)
  return [
    { name: 'plugins', url: `${admin}#plugins`, ready: rowsReady('插件列表') },
    { name: 'plugins-access', url: `${admin}#plugins`, ready: rowsReady('插件列表'), action: row('访问范围') },
    // The same dialog on its Key tab: each Key by its note and masked value.
    { name: 'plugins-access-keys', url: `${admin}#plugins`, ready: rowsReady('插件列表'), action: `(async () => { ${row('访问范围')}
      await new Promise(done => setTimeout(done, 500)); document.querySelectorAll('[data-dialog=plugin] .picker-tabs .el-tabs__item')[1].click() })()` },
    { name: 'plugins-catalog', url: `${admin}#plugins`, ready: rowsReady('插件列表'), action: row('编辑资料') },
    // A new plugin saved empty: every mistake under its own field.
    { name: 'plugins-catalog-errors', url: `${admin}#plugins`, ready: rowsReady('插件列表'), action: `(async () => { ${clickFirst('.page-header .page-primary')}
      await new Promise(done => setTimeout(done, 500)); document.querySelector('[data-dialog=catalog] .dialog-submit').click() })()` },
    // The same, closed with 取消 and opened again: the messages from last time are gone.
    { name: 'plugins-catalog-reopened', url: `${admin}#plugins`, ready: rowsReady('插件列表'), action: `(async () => { ${clickFirst('.page-header .page-primary')}
      await new Promise(done => setTimeout(done, 500)); document.querySelector('[data-dialog=catalog] .dialog-submit').click()
      await new Promise(done => setTimeout(done, 300)); document.querySelector('[data-dialog=catalog] .dialog-cancel').click()
      await new Promise(done => setTimeout(done, 600)); ${clickFirst('.page-header .page-primary')} })()` },
    { name: 'plugins-icon', url: `${admin}#plugins`, ready: rowsReady('插件列表'), action: row('图标') },
    { name: 'plugins-lifecycle', url: `${admin}#plugins`, ready: rowsReady('插件列表'), action: row('下架') },
    { name: 'plugins-menu', url: `${admin}#plugins`, ready: rowsReady('插件列表'), action: clickFirst('main tbody tr button[aria-label$="更多操作"]') },
    { name: 'plugins-notes', url: `${admin}#plugins`, ready: rowsReady('插件列表'), action: row('更新说明') },
    // The same dialog on the version before the newest, which the seed gave the console's own Chinese text.
    { name: 'plugins-notes-edit', url: `${admin}#plugins`, ready: rowsReady('插件列表'), action: `(async () => { ${row('更新说明')}
      const wait = async test => { for (let i = 0; i < 40 && !test(); i++) await new Promise(done => setTimeout(done, 100)) }
      await wait(() => document.querySelector('[data-dialog=notes] .el-select__wrapper'))
      document.querySelector('[data-dialog=notes] .el-select__wrapper').click()
      const options = () => [...document.querySelectorAll('.el-select-dropdown__item')].filter(item => item.offsetParent)
      await wait(() => options().length > 1)
      options()[1].click() })()` },
    { name: 'plugin-releases-overview', url: `${admin}#plugin-releases`, ready: rowsReady('版本发布') },
    { name: 'plugin-grants', url: `${admin}#plugin-grants`, ready: rowsReady('授权') },
    { name: 'plugin-grants-organizations', url: `${admin}#plugin-grants`, ready: rowsReady('授权'), action: clickFirst('.grants-tabs #tab-organizations') },
    { name: 'plugin-notes', url: `${admin}#plugin-notes`, ready: rowsReady('更新说明') },
    { name: 'plugin-notes-plugin', url: `${admin}#plugin-notes`, ready: rowsReady('更新说明'), action: `(async () => {
      document.querySelector('main .notes-plugin .el-select__wrapper').click(); await new Promise(done => setTimeout(done, 800)) })()` },
    // A plugin granted to many: each list folds past twelve.
    { name: 'plugin-detail-grants-many', url: `${admin}#plugins/${lists.firstId}/grants`, ready: `!!document.querySelector('.grant-names')` },
    { name: 'organizations', url: `${admin}#organizations`, ready: rowsReady('组织') },
    // 「按人看」: an organization and a user with their plugins, rollout lists and recent changes (the seeds put both on lists).
    { name: 'organization-detail', url: `${admin}#organizations/101`, ready: `document.querySelectorAll('section[aria-label="灰度发布"] tbody tr').length > 1` },
    // The plugin list cannot be read (the browser refuses that one request): the error, 重试, and 授权插件 off.
    { name: 'organization-detail-index-failed', url: `${admin}#organizations/101`, block: ['*/api/v1/plugins?view=index*'],
      ready: `!!document.querySelector('.plugin-index-error')` },
    // 指定成员 of a plugin granted to the organization, searching its members.
    { name: 'organization-members', url: `${admin}#organizations/101`, ready: `!!document.querySelector('main [aria-label$=" 指定成员"]')`, action: `(async () => {
      ${clickFirst('main [aria-label$=" 指定成员"]')}; await new Promise(done => setTimeout(done, 400))
      ${typeInto('[data-dialog=members] .picker-search input', '演示')} })()` },
    { name: 'user-detail', url: `${admin}#users/6001`, ready: `document.querySelectorAll('section[aria-label="灰度发布"] tbody tr').length > 1` },
    { name: 'users', url: `${admin}#users`, ready: rowsReady('用户') },
    // 添加用户: TokensAPI searched a page at a time; the pick fills the ID and the name.
    { name: 'users-dialog', url: `${admin}#users`, ready: rowsReady('用户'), action: `(async () => { ${clickFirst('.page-header .page-primary')}
      await new Promise(done => setTimeout(done, 500)); ${typeInto('[data-dialog=user-dialog] .user-lookup input', '演示成员')}
      await new Promise(done => setTimeout(done, 300)) })()` },
    { name: 'organizations-dialog', url: `${admin}#organizations`, ready: rowsReady('组织'), action: clickText('手动登记') },
    { name: 'keys', url: `${admin}#keys`, ready: rowsReady('Key') },
    // The second page of a long list, through the pager.
    { name: 'keys-page-2', url: `${admin}#keys`, ready: `${rowsReady('Key')} && !!document.querySelector('.data-pager')`,
      action: `[...document.querySelectorAll('.data-pager .el-pager li.number')].find(item => item.textContent.trim() === '2').click()` },
    { name: 'keys-menu', url: `${admin}#keys`, ready: rowsReady('Key'), action: clickFirst('main tbody tr button[aria-label$="更多操作"]') },
    { name: 'keys-dialog', url: `${admin}#keys`, ready: rowsReady('Key'), action: clickFirst('.page-header .page-primary') },
    { name: 'keys-dialog-errors', url: `${admin}#keys`, ready: rowsReady('Key'), action: `(async () => { ${clickFirst('.page-header .page-primary')}
      await new Promise(done => setTimeout(done, 500)); document.querySelector('[data-dialog=key-dialog] .dialog-submit').click() })()` },
    { name: 'keys-grants', url: `${admin}#keys`, ready: rowsReady('Key'), action: row('授权插件') },
    { name: 'docs', url: `${admin}#docs`, ready: rowsReady('使用文档') },
    { name: 'docs-plugin', url: `${admin}#docs`, ready: rowsReady('使用文档'), action: `(async () => {
      document.querySelector('main .remote-select .el-select__wrapper').click(); await new Promise(done => setTimeout(done, 800)) })()` },
    { name: 'session-logs', url: `${admin}#session-logs`, ready: rowsReady('会话日志') },
    // The organization filter opened: the market's organizations, a page at a time.
    { name: 'session-logs-organizations', url: `${admin}#session-logs`, ready: rowsReady('会话日志'), action: `(async () => {
      document.querySelector('.log-filters .remote-select .el-select__wrapper').click(); await new Promise(done => setTimeout(done, 800)) })()` },
    { name: 'session-log-note', url: `${admin}#session-logs`, ready: rowsReady('会话日志'), action: row('编辑备注与标签') },
    { name: 'session-log-settings', url: `${admin}#session-logs`, ready: rowsReady('会话日志'), action: clickFirst('.log-settings') },
    { name: 'session-logs-menu', url: `${admin}#session-logs`, ready: rowsReady('会话日志'), action: clickFirst('main tbody tr button[aria-label$="更多操作"]') },
    { name: 'session-log-detail', url: `${admin}#session-logs/${DEMO_PARENT}/4`, ready: detailReady },
    { name: 'session-log-detail-open', url: `${admin}#session-logs/${DEMO_PARENT}/4`, ready: detailReady, action: clickText('全部展开') },
    { name: 'session-log-raw', url: `${admin}#session-logs/${DEMO_PARENT}/4`, ready: detailReady, action: clickText('原始 JSON') },
    // A long session with a gap in its seq: page 2 opens mid-turn (「接上页」); the last page reaches seq 449.
    { name: 'session-log-gap-page2', url: `${admin}#session-logs/${GAP_SESSION}/4`, ready: detailReady, action: `(async () => {
      [...document.querySelectorAll('.log-pager .el-pager li.number')].find(item => item.textContent.trim() === '2').click()
      await new Promise(done => setTimeout(done, 800)) })()` },
    { name: 'session-log-gap-last', url: `${admin}#session-logs/${GAP_SESSION}/4`, ready: detailReady, action: `(async () => {
      document.querySelector('.log-pager .pager-last').click(); await new Promise(done => setTimeout(done, 800)) })()` },
    { name: 'app-releases', url: `${admin}#app-releases`, ready: rowsReady('版本发布') },
    { name: 'app-release-rolling', url: `${admin}#app-releases/0.8.0`, ready: releaseReady },
    { name: 'app-release-draft', url: `${admin}#app-releases/0.8.1`, ready: releaseReady },
    { name: 'app-release-add', url: `${admin}#app-releases/0.8.0`, ready: releaseReady, action: clickFirst('.scope-hold button') },
    // The same picker on its 用户 tab: the market's own users before anything is typed, then a keyword
    // that lists the market's two matches first and the one only TokensAPI knows (测试用户丙) after them.
    { name: 'app-release-add-users-empty', url: `${admin}#app-releases/0.8.0`, ready: releaseReady, action: `(async () => { ${clickFirst('.scope-early button')}
      await new Promise(done => setTimeout(done, 400)); document.querySelectorAll('[data-dialog=release-adder] .picker-tabs .el-tabs__item')[1].click()
      await new Promise(done => setTimeout(done, 600)) })()` },
    { name: 'app-release-add-users', url: `${admin}#app-releases/0.8.0`, ready: releaseReady, action: `(async () => { ${clickFirst('.scope-early button')}
      await new Promise(done => setTimeout(done, 400)); document.querySelectorAll('[data-dialog=release-adder] .picker-tabs .el-tabs__item')[1].click()
      await new Promise(done => setTimeout(done, 200)); ${typeInto('[data-dialog=release-adder] .picker-search input', '测试用户')} })()` },
    { name: 'app-release-confirm', url: `${admin}#app-releases/0.8.1`, ready: releaseReady, action: clickText('开始发布') },
    { name: 'app-releases-create', url: `${admin}#app-releases`, ready: rowsReady('版本发布'), action: clickFirst('.page-header .page-primary') },
    // A plugin's 版本发布: its switch and versions, the two switch confirmations, a version rolling and one still a draft.
    { name: 'plugin-releases', url: `${admin}#plugins/${rollout.pluginId}/releases`, ready: `${switchReady} && document.querySelectorAll('main tbody tr').length > 1` },
    { name: 'plugin-releases-off', url: `${admin}#plugins/${rollout.pluginId}/releases`, ready: `${switchReady} && document.querySelectorAll('main tbody tr').length > 1`, action: clickText('关闭灰度发布') },
    { name: 'plugin-releases-on', url: `${admin}#plugins/${rollout.otherId}/releases`, ready: switchReady, action: clickText('打开灰度发布') },
    { name: 'plugin-release-rolling', url: `${admin}#plugins/${rollout.pluginId}/releases/${rollout.rolling}`, ready: releaseReady },
    { name: 'plugin-release-draft', url: `${admin}#plugins/${rollout.pluginId}/releases/${rollout.draft}`, ready: releaseReady },
    // One plugin from every angle: its detail's tabs (the rollout plugin, which has something on each).
    { name: 'plugin-detail', url: `${admin}#plugins/${rollout.pluginId}`, ready: `!!document.querySelector('.plugin-facts')` },
    { name: 'plugin-detail-grants', url: `${admin}#plugins/${rollout.pluginId}/grants`, ready: `!!document.querySelector('.grant-names, #plugin-grants-title')` },
    { name: 'plugin-detail-releases', url: `${admin}#plugins/${rollout.pluginId}/releases`, ready: `${switchReady} && document.querySelectorAll('main tbody tr').length > 1` },
    { name: 'plugin-detail-notes', url: `${admin}#plugins/${rollout.pluginId}/notes`, ready: `!!document.querySelector('.plugin-detail-tabs') && document.querySelectorAll('main tbody tr').length > 0` },
    { name: 'plugin-detail-docs', url: `${admin}#plugins/${docs.pluginId}/docs`, ready: `!!document.querySelector('.plugin-detail-tabs') && document.querySelectorAll('main tbody tr').length > 0` },
    // The Key the model list is read with: saved in the console (a fictional sk-demo Key), a Key the
    // fictional TokensAPI refuses, and none at all (cleared through 清除). The first one
    // saves the Key again (it comes first), so each variant's pages start from it.
    { name: 'models-key', url: `${admin}#model-policy`, ready: `${rowsReady('模型管理')} && !!document.querySelector('.models-key')`, action: `(async () => {
      if (document.querySelector('.models-key-clear')) return
      const input = document.querySelector('#models-key'); input.value = 'sk-demo-screenshot-7f3a'; input.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(done => setTimeout(done, 200)); document.querySelector('.models-key-save').click(); await new Promise(done => setTimeout(done, 1200)) })()` },
    // 模型管理: the global rules and every fictional model, then organization 101's own rules (chosen in
    // the scope picker), and the new-rule dialog.
    { name: 'model-policy', url: `${admin}#model-policy`, ready: `${rowsReady('模型管理')} && document.querySelectorAll('main section tbody').length > 1` },
    { name: 'model-policy-organization', url: `${admin}#model-policy`, ready: `${rowsReady('模型管理')} && document.querySelectorAll('main section tbody').length > 1`, action: `(async () => {
      document.querySelector('.policy-scope .el-select__wrapper').click()
      const options = () => [...document.querySelectorAll('.el-select-dropdown__item')].filter(item => item.offsetParent && item.textContent.includes('北辰研发'))
      for (let i = 0; i < 40 && !options().length; i++) await new Promise(done => setTimeout(done, 100))
      options()[0].click(); await new Promise(done => setTimeout(done, 800)) })()` },
    { name: 'model-policy-dialog', url: `${admin}#model-policy`, ready: rowsReady('模型管理'), action: clickFirst('.page-header .page-primary') },
    { name: 'model-reasoning-dialog', url: `${admin}#model-policy`, ready: rowsReady('模型管理'), action: clickFirst('.reasoning-add') },
    { name: 'models-key-refused', url: `${admin}#model-policy`, ready: rowsReady('模型管理'), action: `(async () => {
      const input = document.querySelector('#models-key'); input.value = 'sk-wrong-key-0000'; input.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(done => setTimeout(done, 200)); document.querySelector('.models-key-save').click(); await new Promise(done => setTimeout(done, 800)) })()` },
    { name: 'models-key-unset', url: `${admin}#model-policy`, ready: `${rowsReady('模型管理')} && !!document.querySelector('.models-key-clear')`, action: `(async () => {
      document.querySelector('.models-key-clear').click(); await new Promise(done => setTimeout(done, 400))
      document.querySelector('.confirm-ok').click(); await new Promise(done => setTimeout(done, 1200)) })()` },
    { name: 'activity', url: `${admin}#activity`, ready: rowsReady('操作记录') },
    { name: 'api-docs', url: `${origin}/admin/api-docs.html`, ready: `document.querySelectorAll('.swagger-ui .opblock').length > 0` },
    // As TokensCowork opens it: a one-time code made with the reader's own Key (the fixture's sk-test-direct).
    { name: 'docs-center-code', url: async () => {
      const response = await fetch(`${origin}/v1/docs/codes`, { method: 'POST', headers: { Authorization: 'Bearer sk-test-direct' } })
      const { code } = await response.json()
      return `${origin}/docs?code=${code}#/${encodeURIComponent(docs.pluginId)}/${docs.docId}`
    }, ready: `document.getElementById('docs-article')?.children.length > 0 && !location.search.includes('code=')` },
    { name: 'docs-center', url: `${origin}/docs?admin#/${encodeURIComponent(docs.pluginId)}/${docs.docId}`,
      ready: `document.getElementById('docs-article')?.children.length > 0 && !document.querySelector('#docs-article img.md-image:not([src])')` },
  ].filter(page => !only.size || only.has(page.name))
}

/* ── A tiny PNG, so the sample documentation page has a real image to show ── */
function samplePng(width = 640, height = 220) {
  const rows = []
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3)
    for (let x = 0; x < width; x++) row.set([30 + (x * 160) / width, 110 + (y * 80) / height, 200 - (x * 90) / width].map(Math.round), 1 + x * 3)
    rows.push(row)
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, crc])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
}

/* ── The local QA server ─────────────────────────────── */
async function startServer() {
  const child = spawn(process.execPath, ['ops/market-dev.mjs', '--offline'], {
    cwd: root, env: { ...process.env, MARKET_DEV_PORT: '0', MARKET_DEV_ADMIN_TOKEN: TOKEN, MARKET_DEV_DATA_DIR: '', MARKET_DEV_PLUGIN_ROLLOUT_DEMO: '1', MARKET_DEV_USER_CROWD_DEMO: '1' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  let output = ''
  const origin = await new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error('the local QA server did not start:\n' + output)), 30000)
    const read = chunk => {
      output += chunk
      const found = /Local market QA ready: (http:\/\/127\.0\.0\.1:\d+)\/admin\//u.exec(output)
      if (found) { clearTimeout(timer); done(found[1]) }
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.once('exit', code => { clearTimeout(timer); fail(new Error(`the local QA server exited (${code}):\n${output}`)) })
  })
  return { child, origin }
}
// Three fictional app versions in rollout, and fictional installations that checked for updates
// through the real endpoint (random installation ids; sk-test-org belongs to organization 101).
async function seedReleases(origin) {
  const api = (path, method, data) => fetch(origin + '/api/v1' + path, { method, headers: { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(data) })
  for (const version of ['0.7.19', '0.8.0', '0.8.1']) await api('/app-releases', 'POST', { version, note: version === '0.8.0' ? '先给北辰研发试用一周' : '' })
  await api('/app-releases/0.7.19', 'PATCH', { status: 'full' })
  // 先发 names more organizations than the card shows at once (registered by seedLongLists, which runs first).
  await api('/app-releases/0.8.0', 'PATCH', { status: 'rolling', percent: 20, early: [101, ...Array.from({ length: 14 }, (_, i) => 9001 + i)], hold: [102], earlyUsers: [6001], holdUsers: [6003] })
  await api('/app-releases/0.8.1', 'PATCH', { percent: 10, early: [101], earlyUsers: [6002] })
  const check = (version, key) => fetch(`${origin}/v1/app/update?version=${version}&platform=win32&arch=x64`, { headers: { 'X-Installation-Id': randomUUID(), ...(key ? { Authorization: `Bearer ${key}` } : {}) } })
  for (const [version, count, key] of [['0.7.19', 26], ['0.7.18', 9], ['0.7.16', 5], ['0.8.0', 4, 'sk-test-org'], ['0.7.19', 3, 'sk-test-org']])
    for (let i = 0; i < count; i++) await check(version, key)
}

// A plugin's staged rollout (the local server turned its switch on, with two versions published
// after the baseline): the older version rolling to 20 % with lists, the newer a draft with an
// early organization, and the catalog read with a few fictional Keys so 已提供 has counts.
async function seedPluginReleases(origin) {
  const api = (path, method, data) => fetch(origin + '/api/v1' + path, { method, headers: { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }) }).then(response => response.json())
  const { items } = await api('/plugins?page=1&pageSize=100&kind=market')
  let pluginId = '', otherId = '', list = null
  for (const item of items.filter(entry => entry.npm && entry.state === 'published')) {
    const answer = await api(`/plugins/${item.id}/releases`)
    if (answer.enabled && !pluginId) { pluginId = item.id; list = answer } else if (answer.eligible && !answer.enabled && !otherId) otherId = item.id
  }
  if (!list || list.items.length < 2 || !otherId) throw new Error('the local server has no plugin rollout demo')
  const [draft, rolling] = list.items.map(item => item.version)
  await api(`/plugins/${pluginId}/releases/${rolling}`, 'PATCH', { status: 'rolling', percent: 20, note: '先给北辰研发试用一周', early: [101], earlyUsers: [6001], holdUsers: [6003] })
  await api(`/plugins/${pluginId}/releases/${draft}`, 'PATCH', { early: [101] })
  for (const key of ['sk-test-org', 'sk-test-org-2', 'sk-test-personal', 'sk-test-other'])
    await fetch(origin + '/v1/plugins', { headers: { Authorization: `Bearer ${key}`, 'X-Dsh-Catalog-Registries': 'tokenscowork' } })
  return { pluginId, otherId, rolling, draft }
}

// 模型管理: a fictional model-list Key, one global exact rule beside the three seeded prefixes, and organization 101's own rules.
async function seedModelPolicy(origin) {
  const api = data => fetch(origin + '/api/v1/model-policy/rules', { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(data) })
  const key = await fetch(origin + '/api/v1/model-policy/key', { method: 'PUT', headers: { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ key: 'sk-demo-screenshot-7f3a' }) })
  if (!key.ok) throw new Error('saving the fictional model-list Key failed')
  for (const data of [
    { pattern: 'claude-sonnet-5-5', visible: true, note: '开放试用（示例）' },
    { pattern: 'claude-*', visible: true, organizationId: 101, note: '北辰研发可用 Claude（示例）' },
    { pattern: 'deepseek-v4-flash', visible: false, organizationId: 101 },
  ]) if (!(await api(data)).ok) throw new Error('seeding a model rule failed')
  // 思考规则: beside the seeded glm-5.3*, a global exact rule with one level left unsent, and organization 101's own.
  const reasoning = data => fetch(origin + '/api/v1/model-policy/reasoning-rules', { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(data) })
  for (const data of [
    { pattern: 'qwen3-max', efforts: { off: 'none', low: 'minimal', high: 'high', max: null }, note: 'Max 不发（示例）' },
    { pattern: 'glm-5.3*', efforts: { off: null, low: 'low', high: 'high', max: 'xhigh' }, organizationId: 101, note: '北辰研发（示例）' },
  ]) if (!(await reasoning(data)).ok) throw new Error('seeding a reasoning rule failed')
}

async function seedDocs(origin) {
  const api = (path, init = {}) => fetch(origin + path, { ...init, headers: { Authorization: `Bearer ${TOKEN}`, ...init.headers } })
  const { items } = await (await api('/api/v1/plugins?view=index')).json()
  const plugin = items.find(item => item.category !== 'builtin' && item.state === 'published')
  if (!plugin) throw new Error('no published fixture plugin to document')
  // Two fictional users in the user directory (the fixture's TokensAPI knows them), so the users
  // page has rows to draw.
  for (const [id, name] of [[6001, '测试用户甲'], [6002, '测试用户乙']])
    await api(`/api/v1/users/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) })
  const image = await (await api(`/api/v1/plugins/${plugin.id}/docs/images?name=sample.png`, { method: 'POST', body: samplePng(),
    headers: { 'content-type': 'application/octet-stream' } })).json()
  const body = ['# 快速开始（示例文档）', '', '这是截图脚本写进本地测试环境的虚构文档，用来看文档中心的版式。', '',
    '## 安装', '', '1. 在插件市场找到插件。', '2. 点击「安装」，等待完成。', '', '> [!NOTE]', '> 安装后需要重启一次。', '',
    `![示例截图](${image.url})`, '', '## 配置', '', '| 选项 | 说明 |', '| --- | --- |', '| 地址 | 服务地址 |', '| 密钥 | 你的 Key |', '',
    '```bash', 'npm run dev', '```'].join('\n')
  const doc = await (await api(`/api/v1/plugins/${plugin.id}/docs`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: '快速开始', body }) })).json()
  return { pluginId: plugin.id, docId: doc.id }
}

// The console's own Chinese text for the version before the newest of the first market plugin on
// the plugin page, so the notes dialog shows both of its sources.
async function seedNotes(origin) {
  const api = (path, init = {}) => fetch(origin + '/api/v1' + path, { ...init, headers: { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...init.headers } })
  const { items } = await (await api('/plugins?page=1&pageSize=20')).json()
  const plugin = items.find(item => item.category !== 'builtin')
  if (!plugin) throw new Error('no market fixture plugin for the release notes')
  const notes = await (await api(`/plugins/${plugin.id}/notes`)).json()
  const version = notes.items[1]?.version
  if (version) await api(`/plugins/${plugin.id}/notes/${version}`, { method: 'PUT', body: JSON.stringify({ zh: '- 后台补写的说明（示例数据）\n- 新增 **批量导出**，旧版本也能看到' }) })
}

// Enough fictional organizations, Keys and users that their lists (and 授权's 按组织 / 按 Key) run past
// one page and the pickers page on: 64 organizations, 52 Keys, 210 users in the directory. The first
// plugin on the plugin page is then restricted to many of each (its 访问范围 folds its chips), and the
// first restricted plugin is granted to organization 101 with a few named members (指定成员).
async function seedLongLists(origin) {
  const api = (path, method, data) => fetch(origin + '/api/v1' + path, { method, headers: { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }) }).then(response => response.json())
  for (let i = 1; i <= 64; i++) await api(`/organizations/${9000 + i}`, 'PUT', { name: `演示组织 ${String(i).padStart(2, '0')}（虚构）`, enabled: i % 7 !== 0 })
  const keys = []
  for (let i = 1; i <= 52; i++) keys.push((await api('/keys', 'POST', { key: `sk-demo-${randomBytes(12).toString('hex')}`, label: i % 6 ? `演示 Key ${String(i).padStart(2, '0')}` : '' })).fingerprint)
  for (let i = 1; i <= 210; i++) await api(`/users/${7000 + i}`, 'PUT', { name: `演示成员 ${String(i).padStart(3, '0')}（虚构）` })
  const { items } = await api('/plugins?page=1&pageSize=20')
  const first = items.find(item => item.category !== 'builtin')
  if (!first) throw new Error('no market fixture plugin to grant')
  await api(`/plugins/${first.id}/access`, 'PUT', { visibility: 'restricted', revision: first.revision,
    organizations: [101, ...Array.from({ length: 17 }, (_, i) => 9001 + i * 3)], keys: keys.slice(0, 6), users: Array.from({ length: 24 }, (_, i) => 7001 + i * 5) })
  const { items: index } = await api('/plugins?view=index')
  const restricted = index.find(item => item.category !== 'builtin' && item.visibility === 'restricted' && item.state === 'published')
  if (restricted) {
    const held = (await api('/organizations/101/grants')).plugins ?? []
    await api('/organizations/101/grants', 'PUT', { plugins: [...new Set([...held, restricted.id])] })
    await api(`/organizations/101/plugins/${restricted.id}`, 'PUT', { members: [7001, 7002, 7004, 7005] })
  }
  return { firstId: first.id }
}

// The gap session (GAP_SESSION), uploaded anonymously through the real endpoint in two batches with
// seq 100-149 left out. Each made-up turn: start, the question, a tool call and its result, the answer, end.
async function seedGapSession(origin) {
  const created = Date.now() - 3 * 60 * 60 * 1000
  const events = []
  for (let turn = 1; events.length < 450; turn++) {
    const call = `call-${turn}`
    for (const [type, data] of [
      ['turn/start', { turn }],
      ['step/start', { turn, step: 1 }],
      ['user/message', { id: `u-${turn}`, role: 'user', content: [{ type: 'text', text: `第 ${turn} 个问题：看看 demo 模块 ${turn} 的测试（虚构）` }], source: { kind: 'user' } }],
      ['assistant/message', { turn, step: 1, message: { id: `m-${turn}-1`, role: 'assistant', content: [{ type: 'tool-call', id: call, name: 'run_tests', arguments: `{"module":${turn}}` }], source: { kind: 'model', provider: 'demo', model: 'demo-model' } } }],
      ['tool/call', { turn, step: 1, callId: call, name: 'run_tests', arguments: `{"module":${turn}}` }],
      ['tool/result', { turn, step: 1, message: { id: `r-${call}`, role: 'tool', toolCallId: call, isError: false, content: [{ type: 'text', text: `模块 ${turn}：12 个测试全部通过（虚构）` }], source: { kind: 'tool', callId: call } } }],
      ['assistant/message', { turn, step: 2, message: { id: `m-${turn}-2`, role: 'assistant', content: [{ type: 'text', text: `模块 ${turn} 的测试都通过了（虚构数据）。` }], source: { kind: 'model', provider: 'demo', model: 'demo-model' } } }],
      ['step/end', { turn, step: 1 }],
      ['turn/end', { turn, reason: { kind: 'completed' } }],
    ]) events.push({ seq: events.length, time: created + events.length * 3000, type, data })
  }
  const kept = events.slice(0, 450).filter(event => event.seq < 100 || event.seq >= 150)
  const session = { id: GAP_SESSION, createdAt: created, cwd: 'C:\\demo\\gap', delegationDepth: 0 }
  for (const [part, afterSeq] of [[kept.filter(event => event.seq < 100), -1], [kept.filter(event => event.seq >= 150), 149]]) {
    const body = { version: 1, sessionFormatVersion: 4, session, afterSeq, throughSeq: part.at(-1).seq, events: part,
      client: { product: 'TokensCowork', version: '0.7.20', platform: 'win32' }, account: { id: '5001' } }
    const response = await fetch(origin + '/v1/session-logs', { method: 'POST', body: gzipSync(JSON.stringify(body)),
      headers: { 'content-encoding': 'gzip', 'content-type': 'application/json' } })
    if (!response.ok) throw new Error(`seeding the gap session failed: ${response.status}`)
  }
}

/* ── The browser, over the DevTools protocol ─────────── */
function browserPath() {
  const candidates = [process.env.MARKET_SCREENSHOT_BROWSER, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean)
  const found = candidates.find(path => existsSync(path))
  if (!found) throw new Error('no Edge or Chrome found; set MARKET_SCREENSHOT_BROWSER')
  return found
}
async function startBrowser() {
  const profile = mkdtempSync(join(tmpdir(), 'market-screenshots-profile-'))
  const child = spawn(browserPath(), ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--disable-sync', '--hide-scrollbars', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
  { stdio: 'ignore' })
  const portFile = join(profile, 'DevToolsActivePort')
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100)
  if (!existsSync(portFile)) throw Object.assign(new Error('the browser did not open its DevTools port'), { child, profile })
  const [port, path] = readFileSync(portFile, 'utf8').trim().split(/\r?\n/u)
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`)
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error('DevTools connection failed')) })
  let next = 0
  const waiting = new Map(), listeners = []
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.id && waiting.has(message.id)) {
      const { done, fail } = waiting.get(message.id)
      waiting.delete(message.id)
      message.error ? fail(new Error(`${message.error.message}`)) : done(message.result)
    } else if (message.method) for (const listener of listeners) listener(message)
  }
  const send = (method, params = {}, sessionId) => new Promise((done, fail) => {
    const id = ++next
    waiting.set(id, { done, fail })
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
  })
  return { child, profile, socket, send, on: listener => listeners.push(listener) }
}

async function openTab(browser) {
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true })
  const send = (method, params) => browser.send(method, params, sessionId)
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Network.enable')
  // Every page records what its Content-Security-Policy refused (DevTools' own script is exempt).
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__cspViolations = []
    document.addEventListener('securitypolicyviolation', event => window.__cspViolations.push(
      event.violatedDirective + ' ' + (event.blockedURI || 'inline') + (event.sourceFile ? ' at ' + event.sourceFile + ':' + event.lineNumber : '')), true)` })
  const exceptions = []
  browser.on(message => {
    if (message.sessionId === sessionId && message.method === 'Runtime.exceptionThrown')
      exceptions.push(message.params.exceptionDetails.exception?.description?.split('\n')[0] || message.params.exceptionDetails.text)
  })
  const evaluate = async expression => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value
  async function visit(url, ready, action, block = []) {
    await send('Page.navigate', { url: 'about:blank' })
    // Requests a page is shown failing (by URL pattern); none for every other page.
    await send('Network.setBlockedURLs', { urls: block })
    exceptions.length = 0
    await send('Page.navigate', { url })
    const deadline = Date.now() + 15000
    let drawn = false
    while (Date.now() < deadline) {
      try { if (await evaluate(`Boolean(document.readyState === 'complete' && (${ready}))`)) { drawn = true; break } } catch {}
      await sleep(150)
    }
    // The names, organizations and images that arrive after the page has drawn.
    await sleep(700)
    if (drawn && action) {
      await evaluate(action)
      await sleep(500)
    }
    const violations = (await evaluate('window.__cspViolations')) ?? []
    return { drawn, problems: [...violations.map(text => 'CSP refused ' + text), ...exceptions.map(text => 'uncaught ' + text)] }
  }
  return { send, evaluate, visit }
}

// The whole page: the window is made as tall as the content (so fixed and full-height parts such
// as the sidebar are laid out as they would be in a tall window), captured, and put back.
async function capture(tab, file, variant) {
  const metrics = { width: variant.width, deviceScaleFactor: 1, mobile: variant.mobile }
  const { cssContentSize } = await tab.send('Page.getLayoutMetrics')
  const height = Math.min(Math.max(variant.height, Math.ceil(cssContentSize.height)), 6000)
  await tab.send('Emulation.setDeviceMetricsOverride', { ...metrics, height })
  await sleep(250)
  const { data } = await tab.send('Page.captureScreenshot', { format: 'png' })
  await tab.send('Emulation.setDeviceMetricsOverride', { ...metrics, height: variant.height })
  writeFileSync(file, Buffer.from(data, 'base64'))
}

async function stopBrowser(browser) {
  if (!browser) return
  try { await Promise.race([browser.send('Browser.close'), sleep(3000)]) } catch {}
  for (let i = 0; i < 30 && browser.child.exitCode === null; i++) await sleep(100)
  // Only the process this script started, by its id, with whatever it started under it.
  if (browser.child.exitCode === null && process.platform === 'win32') spawnSync('taskkill', ['/PID', String(browser.child.pid), '/T', '/F'], { stdio: 'ignore' })
  else if (browser.child.exitCode === null) browser.child.kill('SIGKILL')
  for (let i = 0; i < 20; i++) { try { rmSync(browser.profile, { recursive: true, force: true }); break } catch { await sleep(250) } }
}
async function stopServer(server) {
  if (!server || server.child.exitCode !== null) return
  // A clean stop first, so the server removes its temporary folders; then by process id.
  try { server.child.send('shutdown') } catch {}
  for (let i = 0; i < 50 && server.child.exitCode === null; i++) await sleep(100)
  if (server.child.exitCode === null) server.child.kill()
  for (let i = 0; i < 30 && server.child.exitCode === null; i++) await sleep(100)
  if (server.child.exitCode === null && process.platform === 'win32') spawnSync('taskkill', ['/PID', String(server.child.pid), '/T', '/F'], { stdio: 'ignore' })
}

let server, browser
const shots = []

if (!existsSync(join(root, 'admin/console/index.html')))
  throw new Error('The console is not built: run `npm --prefix admin-web ci --ignore-scripts && npm --prefix admin-web run build` in market/server first.')
try {
  mkdirSync(out, { recursive: true })
  server = await startServer()
  const docs = await seedDocs(server.origin)
  const lists = await seedLongLists(server.origin)
  await seedReleases(server.origin)
  await seedNotes(server.origin)
  const rollout = await seedPluginReleases(server.origin)
  await seedGapSession(server.origin)
  await seedModelPolicy(server.origin)
  browser = await startBrowser()
  const tab = await openTab(browser)
  // Sign in once: the console session is a cookie this browser keeps for every page after.
  await tab.visit(`${server.origin}/admin/`, `document.body && !document.body.classList.contains('session-pending')`)
  const status = await tab.evaluate(`fetch('/api/v1/session', { method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: ${JSON.stringify(TOKEN)} }) }).then(response => response.status)`)
  if (status !== 200) throw new Error(`console sign-in failed (${status})`)
  for (const variant of VARIANTS) {
    await tab.send('Emulation.setDeviceMetricsOverride', { width: variant.width, height: variant.height, deviceScaleFactor: 1, mobile: variant.mobile })
    await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: variant.scheme }] })
    for (const page of pages(server.origin, docs, rollout, lists)) {
      const url = typeof page.url === 'function' ? await page.url() : page.url
      const { drawn, problems } = await tab.visit(url, page.ready, page.action, page.block)
      const file = join(out, `${page.name}-${variant.name}.png`)
      await capture(tab, file, variant)
      shots.push({ file, drawn, problems })
      if (!drawn) process.stderr.write(`warning: ${page.name} (${variant.name}) did not finish drawing within 15 s; captured as it was\n`)
      for (const problem of problems) process.stderr.write(`error: ${page.name} (${variant.name}): ${problem}\n`)
    }
  }
} finally {
  await stopBrowser(browser)
  await stopServer(server)
}
process.stdout.write(`Screenshots (${shots.length}) in ${out}\n${shots.map(shot => '  ' + shot.file.slice(out.length + 1)
  + (shot.drawn ? '' : '  (not fully drawn)') + (shot.problems.length ? `  (${shot.problems.length} CSP/script errors)` : '')).join('\n')}\n`)
const failed = shots.filter(shot => shot.problems.length).length
process.stdout.write(failed ? `${failed} page(s) hit CSP violations or uncaught errors; see above.\n` : 'No CSP violations or uncaught errors on any page.\n')
if (failed) process.exitCode = 1
