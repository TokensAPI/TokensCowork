#!/usr/bin/env node
/* ====================================================================
 * 无头冒烟：真实 `dsh web` 宿主（staging 构建产物）+ 无头 Chromium，不启动桌面应用。
 * 用法：node build/pipeline/web-smoke.mjs --home <夹具 Harness 目录> --shots <截图目录>
 *         [--key-file <含 TOKENSAPI_API_KEY 的 credentials.yaml>] [--extra-tgz <插件 tarball> ...] [--chat]
 * --chat：另跑一轮真实对话（看图、运行中、思考、会话日志上传；只在 20:00 后用）。
 * 先 `node build/build.mjs check`。夹具目录会被重建；profile「web」装入与桌面端相同的
 * 内置插件（产品 bundle、登录、模型管理、市场，打成 tarball 安装），另装一个旧版连接中心
 * （npmjs 公开版本）并写入 0.7.x 迁移记录夹具。
 * 流程：登录网关（无 DeepSeek 欢迎 / 预览说明）→ 粘贴 API Key 进工作区 → 模型选择器 → 删除夹具会话
 * → 只有一个侧栏「插件」= 市场自己的页面（发现 / 已安装 / 来源）；官方插件页只从设置进入、没有「添加插件」、内置插件锁定
 * →「发现」（带 Key 的受限插件）→ 0.7 迁移提示一键重装 → 连接中心「可更新 → 更新」；关键画面浅 / 深色各一张。
 * Key 只在页面输入框里使用，从不打印；请求目录、模型列表与市场插件下载（经市场 Host），
 * 不发对话。结果打印为 JSON 行，截图存档。
 * --extra-tgz：再装入尚未内置的插件（插件分支 pnpm pack 的产物），一并进 profile bundles；与内置插件同名时
 * 换成该 tarball（验证尚未重新 stage 的插件分支）。品牌插件 dsh-tokensapi-ui（npm-tgz 导入）、联网搜索与会话日志
 * 已内置（T0129），不再用 --extra-tgz 装；装了品牌插件多走一段品牌检查（侧栏品牌、首页 hero、无鲸鱼 / dsh 版本角标），
 * 装了联网搜索多走设置桥与真搜一次。市场「已安装」清单须列出全部内置插件且无加载错误。
 * ==================================================================== */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { builtinPackageDirs, builtinPackages, PRODUCT_PACKAGES, readProduct, stageDir } from './paths.mjs'

const { values } = parseArgs({ options: {
  home: { type: 'string' }, shots: { type: 'string' }, 'key-file': { type: 'string' }, 'extra-tgz': { type: 'string', multiple: true },
  chat: { type: 'boolean', default: false },
} })
const product = readProduct()
const stage = stageDir()
const home = resolve(values.home)
const shots = resolve(values.shots)
const results = []
const log = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`)
}
const shell = process.platform === 'win32'
const pnpm = (args, cwd) => {
  const result = spawnSync('pnpm', args, { cwd, stdio: 'inherit', shell, env: { ...process.env, CI: 'true' } })
  if (result.status !== 0) throw new Error(`pnpm ${args.join(' ')} failed in ${cwd}`)
}

function readKey(path) {
  if (path === undefined) return undefined
  const match = /^\s+TOKENSAPI_API_KEY:\s*(\S+)\s*$/mu.exec(readFileSync(path, 'utf8'))
  if (!match) throw new Error('TOKENSAPI_API_KEY not found in the key file')
  const value = match[1].replace(/^(["'])(.*)\1$/u, '$2')
  if (!/^sk-\S+$/u.test(value)) throw new Error('unexpected key shape')
  return value
}

/* 1. 夹具 Harness 目录与 profile */
rmSync(home, { recursive: true, force: true })
const tarballs = join(home, '..', `${home.split(/[\\/]/u).pop()}-tarballs`)
rmSync(tarballs, { recursive: true, force: true })
mkdirSync(tarballs, { recursive: true })
for (const dir of builtinPackageDirs(product)) pnpm(['pack', '--pack-destination', tarballs], join(stage, PRODUCT_PACKAGES, dir))
const packed = readdirSync(tarballs)
const dependencies = {}
for (const name of builtinPackages(product)) {
  const prefix = name.replace(/^@/u, '').replace('/', '-')
  const file = packed.find(item => item.startsWith(`${prefix}-`) && item.endsWith('.tgz'))
  if (file === undefined) throw new Error(`no tarball for ${name}`)
  dependencies[name] = `file:${join(tarballs, file).replaceAll('\\', '/')}`
}
// 额外插件 tarball：包名从 tarball 自己的 package.json 读（相对路径解包：Git 的 GNU tar 把 C:\ 当远程主机）。
const extraPackages = []
for (const file of values['extra-tgz'] ?? []) {
  const tgz = resolve(file)
  const manifest = spawnSync('tar', ['-xOzf', basename(tgz), 'package/package.json'], { cwd: dirname(tgz), encoding: 'utf8' })
  if (manifest.status !== 0) throw new Error(`cannot read package.json from ${tgz}: ${manifest.stderr}`)
  const { name } = JSON.parse(manifest.stdout)
  dependencies[name] = `file:${tgz.replaceAll('\\', '/')}`
  extraPackages.push(name)
}
const profilePackages = [...new Set([...builtinPackages(product), ...extraPackages])]
const withBrand = profilePackages.includes('dsh-tokensapi-ui')
// 市场夹具：连接中心装一个比市场当前答案旧的公开版本（npmjs，无需 Key），用来走「可更新 → 更新」。
const OUTDATED = { name: '@tokensapi/dsh-connect', version: '2.7.0', title: '连接中心' }
dependencies[OUTDATED.name] = OUTDATED.version
const profile = join(home, 'profiles', 'web')
mkdirSync(profile, { recursive: true })
writeFileSync(join(profile, 'package.json'), `${JSON.stringify({
  name: 'dsh-profile-web', private: true, dependencies,
  dsh: { profile: { bundles: [...new Set(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', ...builtinPackages(product), ...extraPackages, OUTDATED.name])] } },
}, undefined, 2)}\n`)
// 0.7.x 迁移记录夹具（格式同 build/modules/migration）：旧 profile 里有连接中心（现已装，不提示）、
// 智能图像编辑（带 Key 才可见，应提示重装）、已退役的版本更新插件（目录里没有，不提示）。
const LEGACY_MISSING = { name: '@tokensapi/dsh-dark-image-edit', title: '智能图像编辑' }
writeFileSync(join(home, 'tokenscowork-migration.json'), `${JSON.stringify({
  schemaVersion: 1, migratedAt: '2026-12-10T00:00:00.000Z', from: 'fixture', copied: [], skipped: {},
  legacyProfile: { found: true, name: 'desktop', archived: ['package.json'], dependencies: {
    '@deepseek-ai/dsh-base': '0.2.1-rc.2', [OUTDATED.name]: '2.6.1', [LEGACY_MISSING.name]: '0.1.9', '@tokens/dsh-version-updates': '0.2.1',
  } },
}, undefined, 2)}\n`)
writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
// --force: the product tarballs keep one name per version, and pnpm would otherwise reuse an earlier pack's content.
pnpm(['install', '--no-frozen-lockfile', '--force'], profile)

/*
 * 1b. 删除会话的夹具：用上游 JSONL 后端（staging 源码，tsx 运行）在夹具 Harness 目录里写三个会话——
 * 要删的顶层会话、它的子智能体会话、一个保留会话；cwd 是一个夹具项目目录，首次启动时工作区注册表
 * 按会话头把它们归到这个项目的工作区。全程不调用模型。
 */
const FIXTURE = { remove: 'session-tcw-delete-fixture', child: 'session-tcw-delete-fixture-sub', keep: 'session-tcw-keep-fixture' }
const FIXTURE_TITLE = { remove: 'TCW 删除夹具', keep: 'TCW 保留夹具' }
const fixtureProject = join(home, '..', `${home.split(/[\\/]/u).pop()}-project`)
rmSync(fixtureProject, { recursive: true, force: true })
mkdirSync(fixtureProject, { recursive: true })
const jsonlPackage = join(stage, 'packages/session/session-persistence-jsonl')
const fixtureScript = join(jsonlPackage, 'tokenscowork-web-smoke-fixture.ts')
writeFileSync(fixtureScript, `
import { Context } from '@deepseek-ai/cordis'
import * as Jsonl from './src/index.ts'
import { meta, oneTurnLog } from '../session-persistence/tests/contract.ts'
const [root, cwd] = process.argv.slice(2)
const sessions = JSON.parse(process.env.TCW_FIXTURE_SESSIONS ?? '[]')
const ctx = new Context()
const fiber = await ctx.plugin(Jsonl, { root })
for (const { id, title, parent } of sessions) {
  const header = { ...meta(id, cwd), createdAt: Date.now(), ...parent ? { origin: 'subagent', parentSession: parent, delegationDepth: 1 } : {} }
  const handle = await ctx.sessionPersistence.create(header)
  const log = structuredClone(oneTurnLog())
  log[1].data.content[0].text = title
  log.push({ type: 'session/title', seq: log.length, time: 7, data: { title, messageSeqs: [], source: { kind: 'user' } } })
  await handle.append(log)
  await handle.close()
}
await fiber.dispose()
console.log('fixture sessions written')
`)
try {
  const tsx = join(stage, 'node_modules/.bin', process.platform === 'win32' ? 'tsx.CMD' : 'tsx')
  const fixtureSessions = JSON.stringify([
    { id: FIXTURE.remove, title: FIXTURE_TITLE.remove },
    { id: FIXTURE.child, title: `${FIXTURE_TITLE.remove} 子任务`, parent: FIXTURE.remove },
    { id: FIXTURE.keep, title: FIXTURE_TITLE.keep },
  ])
  // JSON goes through the environment: Windows shell quoting would mangle it as an argument.
  const written = spawnSync(tsx, [fixtureScript, join(home, 'sessions'), fixtureProject],
    { cwd: jsonlPackage, stdio: 'inherit', shell, env: { ...process.env, TCW_FIXTURE_SESSIONS: fixtureSessions } })
  if (written.status !== 0) throw new Error('writing the session fixture failed')
} finally {
  rmSync(fixtureScript, { force: true })
}
/** 会话目录 = sessions/<项目>/<id>；返回仍在磁盘上的夹具 id。 */
const storedFixtures = () => {
  const root = join(home, 'sessions')
  const found = new Set()
  for (const project of existsSync(root) ? readdirSync(root) : []) {
    for (const id of readdirSync(join(root, project))) if (Object.values(FIXTURE).includes(id)) found.add(id)
  }
  return [...found].sort()
}
/** storages 下工作区注册表的文件里是否还提到某个 id（投影缓存等派生数据不算）。 */
const registryMentions = (id) => {
  const hits = []
  const walk = (dir) => {
    for (const entry of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (/workspace/iu.test(path) && readFileSync(path, 'utf8').includes(id)) hits.push(path.slice(home.length + 1))
    }
  }
  walk(join(home, 'storages'))
  return hits
}

/* 2. dsh web 宿主 */
const cli = join(stage, 'apps/cli/lib/bin.js')
const host = spawn(process.execPath, [cli, '--profile', 'web', '--no-open', '--port', '0'], {
  // TOKENSCOWORK_VERSION: what the desktop shell hands its Host (product.version-to-host); the web host stands in for it.
  cwd: home, env: { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', TOKENSCOWORK_VERSION: product.product.version },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let hostLog = ''
const url = await new Promise((resolveUrl, reject) => {
  const timer = setTimeout(() => reject(new Error(`dsh web printed no URL in 180 s:\n${hostLog.slice(-2000)}`)), 180_000)
  const read = chunk => {
    hostLog += chunk
    const match = /(https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/\S*)/u.exec(hostLog)
    if (match) { clearTimeout(timer); resolveUrl(match[1]) }
  }
  host.stdout.on('data', read)
  host.stderr.on('data', read)
  host.on('exit', code => { clearTimeout(timer); reject(new Error(`dsh web exited ${code}:\n${hostLog.slice(-2000)}`)) })
})
const stopHost = () => {
  // 只按本进程 PID 结束（含它启动的子进程），不按进程名。
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(host.pid), '/T', '/F'], { stdio: 'ignore' })
  else host.kill('SIGTERM')
}

/* 3. 无头浏览器 */
const pnpmStore = join(stage, 'node_modules/.pnpm')
// 稳定版 playwright-core（预发布版的浏览器通常没下载）。
const playwrightDir = readdirSync(pnpmStore).filter(name => /^playwright-core@\d+\.\d+\.\d+$/u.test(name)).sort().pop()
const { chromium } = await import(pathToFileURL(join(pnpmStore, playwrightDir, 'node_modules/playwright-core/index.mjs')).href)
mkdirSync(shots, { recursive: true })
let browser
try {
  browser = await chromium.launch({ headless: true })
} catch (error) {
  stopHost()
  throw error
}
const page = await browser.newPage({ viewport: { width: 1360, height: 860 }, locale: 'zh-CN' })
const pageErrors = []
page.on('pageerror', error => pageErrors.push(String(error).slice(0, 300)))
page.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text().slice(0, 300)) })
page.on('response', response => { if (response.status() >= 400) pageErrors.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`) })
const text = async () => (await page.locator('body').innerText().catch(() => '')).replace(/\s+/gu, ' ')
const shot = name => page.screenshot({ path: join(shots, `${name}.png`) })
const key = readKey(values['key-file'])

/** 同一画面浅色 / 深色各截一张（界面跟随系统配色）。 */
async function shotBoth(name) {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.waitForTimeout(400)
  await shot(`${name}-light`)
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(600)
  await shot(`${name}-dark`)
  await page.emulateMedia({ colorScheme: 'light' })
  await page.waitForTimeout(300)
}

const visible = (locator, timeout = 30_000) => locator.waitFor({ state: 'visible', timeout }).then(() => true).catch(() => false)
const marketInstallations = () => page.evaluate(async () =>
  (await (await fetch('/api/community-market/installations', { cache: 'no-store' })).json()).installations ?? [])

/**
 * 真实对话一轮（--chat，只在 20:00 后用，量很小）：新会话里贴一张页面画的小图（写着 TCW 4729）并问图里的数字，
 * 看「运行中」状态（截图）、回复里有没有这个数字（看图）、回复里有没有思考块，以及会话日志插件把这次会话
 * 上传后在 <home>/tokens-session-log/watermarks.json 记下的水位。
 */
async function chatFlow() {
  const SECRET = '4729'
  // 市场流程停在插件页（没有输入框）：先关掉可能还开着的弹窗，再用侧栏按钮新建会话回到对话。
  // 0.2.3 侧栏按钮显示「新会话」，可访问名是「新建会话」（aria-label）。
  await page.keyboard.press('Escape')
  const newChat = page.getByRole('button', { name: /^(?:新建会话|新会话|New session|New chat)$/u }).first()
  const newChatShown = await visible(newChat, 10_000)
  if (newChatShown) await newChat.click()
  log('sidebar "新会话" opens a new conversation', newChatShown)
  // 输入框是 ComposerContentEditable（data-composer-input），选定工作区后才可编辑。
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
  const composerShown = await visible(composer, 30_000)
  log('chat composer found', composerShown)
  if (!composerShown) { await shot('20-chat-no-composer'); return }
  await composer.click()
  const pasted = await composer.evaluate(async (element, secret) => {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 120
    const g = canvas.getContext('2d')
    g.fillStyle = '#ffffff'
    g.fillRect(0, 0, 320, 120)
    g.fillStyle = '#000000'
    g.font = 'bold 64px sans-serif'
    g.fillText(`TCW ${secret}`, 12, 84)
    const blob = await new Promise(done => canvas.toBlob(done, 'image/png'))
    const data = new DataTransfer()
    data.items.add(new File([blob], 'tcw-secret.png', { type: 'image/png' }))
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    return true
  }, SECRET).catch(error => String(error))
  await page.waitForTimeout(1500)
  const attached = await page.locator('img[src^="blob:"], img[src^="data:"], [data-attachment], [class*="ttachment"]').count()
  log('image pasted into the composer', pasted === true && attached > 0, { attached })
  await page.keyboard.type('图片里 TCW 后面的四位数字是多少？先想一想，再只回答这四位数字。')
  await page.keyboard.press('Enter')
  const running = page.locator('[data-chat-running]').first()
  const runningShown = await visible(running, 30_000)
  const status = runningShown ? (await running.innerText().catch(() => '')).replace(/\s+/gu, ' ').trim() : ''
  log('running status shows while the model answers', runningShown, status)
  if (runningShown) await shot('20-chat-running')
  await running.waitFor({ state: 'detached', timeout: 240_000 }).catch(() => running.waitFor({ state: 'hidden', timeout: 1_000 }).catch(() => {}))
  await page.waitForTimeout(1500)
  const kinds = await page.locator('[data-chat-flow-kind]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-chat-flow-kind')))
  const transcript = (await page.locator('main').innerText().catch(() => '')).replace(/\s+/gu, ' ')
  log('the reply reads the number in the image', transcript.split('先想一想').slice(1).join(' ').includes(SECRET), transcript.slice(-200))
  log('the reply carries a thinking block', kinds.some(kind => /reason|think/iu.test(kind ?? '')) || /思考|Thought|Thinking/u.test(transcript),
    [...new Set(kinds)])
  await shotBoth('21-chat-reply')
  // 会话日志：插件在回合结束后上传，上传成功后写水位。
  const watermarks = join(home, 'tokens-session-log', 'watermarks.json')
  let uploaded = 0
  for (let i = 0; i < 24 && uploaded === 0; i++) {
    await page.waitForTimeout(5_000)
    try {
      const state = JSON.parse(readFileSync(watermarks, 'utf8'))
      uploaded = Object.values(state.endpoints ?? {}).reduce((sum, sessions) => sum + Object.keys(sessions ?? {}).length, 0)
    } catch { /* not written yet */ }
  }
  log('session log uploaded (watermark recorded)', uploaded > 0, `${uploaded} session(s)`)
}

/**
 * 品牌插件（T0126，dsh-tokensapi-ui）：占用官方品牌插槽——侧栏是 TokensCowork 字标 + 产品版本，没有鲸鱼与
 * dsh 版本角标；首页 hero 是我们的标志，没有「探索未至之境 · 预览版」。浅 / 深色各一张。
 */
async function brandFlow() {
  const version = page.locator('[data-tokens-product-version]').first()
  const versionShown = await visible(version, 20_000)
  // The wordmark shows major.minor.patch; the full version is the tooltip.
  const shown = versionShown ? (await version.innerText()).trim() : 'absent'
  log('sidebar wordmark shows the product version', versionShown && await version.getAttribute('title') === product.product.version
    && shown === /^\d+\.\d+\.\d+/u.exec(product.product.version)?.[0], shown)
  const brand = page.locator('[class*="_brandIdentity"]').first()
  const brandText = (await brand.innerText().catch(() => '')).replace(/\s+/gu, ' ').trim()
  log('sidebar brand is TokensCowork, no whale / dsh build badge', /^Tokens Cowork/u.test(brandText)
    && await page.locator('[data-copy-version]').count() === 0, brandText)
  const heroMark = page.locator('[data-tokens-hero-brand="base"]').first()
  const heroShown = await visible(heroMark, 20_000)
  const main = (await page.locator('main').innerText().catch(() => '') || await text()).replace(/\s+/gu, ' ')
  log('home hero has our mark and no official headline / preview badge', heroShown
    && !/探索未至之境|Into the Unknown|预览版/u.test(main), main.match(/.{0,20}(?:探索未至之境|Into the Unknown|预览版).{0,20}/u)?.[0] ?? '')
  await shotBoth('04-brand-home')
}

/**
 * 0.7 对齐（T0132）：设置里没有「远程连接」、没有「个性化推荐」；模型清单只有 TokensAPI 一组（没有官方 DeepSeek 提供方）。
 */
async function parityFlow() {
  await page.keyboard.press('Escape')
  // The footer 「··· 更多」 (settings / account), the last 「更多」 on the page; the one at the top is the plugin menu.
  const more = page.getByText(/^(?:···\s*)?更多$/u).last()
  if (await visible(more, 10_000)) await more.click()
  const item = page.getByRole('menuitem', { name: /设置/u }).first()
  if (await visible(item, 5_000)) await item.click()
  await page.waitForTimeout(3000)
  const settings = await text()
  const opened = settings.includes('通用设置')
  log('settings opened', opened)
  log('no remote connection settings section', opened && !settings.includes('远程连接'))
  log('no personalized recommendations setting', opened && !/个性化推荐|个性化需求/u.test(settings))
  await shot('08-settings-general')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)
}

/**
 * 联网搜索（T0126 回归）：插件在 0.2.3 宿主上挂出设置桥，并经它自己的 provider 真搜一次（必应 / DuckDuckGo，
 * 不经 TokensAPI）。
 */
async function webSearchFlow() {
  const post = (path, body) => page.evaluate(async ({ path, body }) => {
    const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: response.status, body: await response.json().catch(() => null) }
  }, { path, body })
  const describe = await post('/api/tokens-dsh-web-search-settings/describe', {})
  log('web search settings bridge answers on the 0.2.3 host', describe.status === 200, describe.status)
  const search = await post('/api/tokens-dsh-web-search-settings/raw-search', { query: 'DeepSeek Harness', maxResults: 3 })
  const sources = search.body?.value?.sources ?? []
  log('web search provider returns results', search.status === 200 && search.body?.ok === true && sources.length > 0,
    search.body?.ok === true ? `${search.body.value.provider}: ${sources.length} sources` : search.body)
}

/**
 * 插件市场（T0125 / T0135）：与 0.7 一致，侧栏只有一个「插件」，点开就是市场自己的「社区插件市场」页（发现 / 已安装 /
 * 来源），每次打开都是「发现」；官方插件页只从设置「插件管理」进入：没有「添加插件」、没有官方实验性市场与 DeepSeek
 * 服务类附加包、没有 Computer Use，内置插件与产品层的开关锁定 → 带 Key 的受限插件 → 0.7 迁移提示一键重装
 * （夹具迁移记录）→ 连接中心「可更新 → 更新」。
 */
async function marketFlow() {
  const plugins = page.locator('nav, aside').getByText('插件', { exact: true })
  const entries = await plugins.count()
  log('exactly one sidebar "插件" entry', entries === 1, entries)
  const market = page.locator('.dshMarketRoot')
  const pill = name => market.getByRole('button', { name, exact: true })
  const openMarket = async () => {
    await page.locator('nav, aside').getByText('插件', { exact: true }).first().click({ timeout: 30_000 })
    return await visible(pill('发现'), 30_000) && await pill('发现').getAttribute('aria-pressed').catch(() => null) === 'true'
  }
  const onDiscover = await openMarket()
  log('sidebar "插件" is the market page, on Discover', onDiscover && (await text()).includes('社区插件市场'))
  log('the market page has its own Installed and Sources views', await visible(pill('已安装'), 5_000) && await visible(pill('来源'), 5_000))

  // 官方插件页：设置「插件管理」进入。
  const more = page.getByText(/^(?:···\s*)?更多$/u).last()
  if (await visible(more, 10_000)) await more.click()
  const settingsItem = page.getByRole('menuitem', { name: /设置/u }).first()
  if (await visible(settingsItem, 5_000)) await settingsItem.click()
  const manage = page.getByText('插件管理', { exact: true }).first()
  if (await visible(manage, 10_000)) await manage.click()
  await page.waitForTimeout(4000)
  const installedText = await text()
  log('Settings 「插件管理」 opens the official Plugins page', installedText.includes('安装、启用和配置插件'))
  log('no experimental custom-index market on the Plugins page', !/自定义插件索引|Custom plugin indexes/u.test(installedText))
  log('no DeepSeek-service extras or Computer Use on the Plugins page (voice input, read aloud, connectors, chat import)',
    !/语音输入|语音朗读|连接器|DeepSeek 对话|登录 DeepSeek|Computer Use|电脑操控/u.test(installedText),
    installedText.match(/.{0,20}(?:语音输入|语音朗读|连接器|登录 DeepSeek|Computer Use|电脑操控).{0,20}/u)?.[0] ?? '')
  const addButtons = await page.getByRole('button', { name: /添加插件|选择添加插件方式|Choose how to add a plugin/u }).count()
  log('the official Plugins page offers no "添加插件"', addButtons === 0, addButtons)
  log('built-in plugin settings stay reachable there', installedText.includes('内置插件配置'))
  const lockedSwitches = await page.getByRole('switch').evaluateAll(nodes => nodes.map(node => ({
    label: node.getAttribute('aria-label') ?? '', disabled: node.hasAttribute('disabled') || node.getAttribute('aria-disabled') === 'true',
  })))
  const builtinTitles = ['@tokenscowork/desktop-product', '@tokensapi/dsh-login', '@tokens/dsh-model-manager']
  const unlocked = lockedSwitches.filter(item => builtinTitles.some(name => item.label.includes(name)) && !item.disabled)
  log('the product layer and built-in plugins cannot be switched off', unlocked.length === 0,
    unlocked.length === 0 ? `${lockedSwitches.filter(item => item.disabled).length} locked switches` : unlocked)
  await shot('10-plugins-installed')
  // 内置插件（product.json officialBase = builtin）在夹具 profile 里是直接依赖：都应在已安装清单中、已加载且无错误。
  const installedList = await marketInstallations().catch(() => [])
  // 市场自身与产品 bundle 不进清单（市场只列插件），只核对 product.json 的内置插件。
  const builtinPlugins = product.plugins.filter(plugin => plugin.officialBase === 'builtin').map(plugin => plugin.package)
  const missingBuiltins = builtinPlugins.filter(name => !installedList.some(item => item.packageName === name
    && item.installed !== false && item.enabled !== false && item.error === undefined))
  log('installed list has every built-in plugin, loaded without errors', missingBuiltins.length === 0,
    missingBuiltins.length === 0 ? installedList.map(item => `${item.packageName}@${item.version}`) : { missing: missingBuiltins })
  // 看过官方页后再点侧栏「插件」，仍是市场「发现」。
  log('sidebar "插件" opens Discover again after the official page', await openMarket())
  const card = name => page.locator('.dshMarketCard', { hasText: name })
  const t0 = Date.now()
  const loaded = await visible(card(OUTDATED.title), 60_000)
  log('Discover lists catalog cards', loaded, `${Date.now() - t0} ms`)
  log('key-only plugin visible with the key', await visible(card(LEGACY_MISSING.title), 10_000), LEGACY_MISSING.title)

  const flat = async locator => (await locator.innerText().catch(() => '')).replace(/\s+/gu, ' ')
  /** 等市场清单里某个插件满足条件（在 Node 里轮询，页面上的 async 判断会被当成真值）。 */
  const waitInstallations = async (predicate, timeout) => {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      const list = await marketInstallations().catch(() => [])
      if (predicate(list)) return list
      await page.waitForTimeout(3000)
    }
    return undefined
  }
  const detail = page.getByRole('dialog', { name: OUTDATED.title })
  const confirmDialog = title => page.getByRole('dialog', { name: title })

  // 0.7 迁移提示（第一次打开）：当前 profile 已有连接中心，只列缺少的受限插件，不列目录里没有的旧插件。
  const banner = page.locator('.dshMarketMigrationBanner')
  const firstPrompt = await visible(banner, 30_000) ? await flat(banner) : ''
  log('0.7 migration prompt lists only missing catalog plugins', firstPrompt.includes(LEGACY_MISSING.title)
    && !firstPrompt.includes(OUTDATED.title) && !/version-updates/u.test(firstPrompt), firstPrompt.slice(0, 160))

  // 连接中心：装的是旧版，卡片标「可更新」；详情里更新，确认框带中英文更新说明里的当前语言。
  const outdated = card(OUTDATED.title)
  let state = null
  for (const deadline = Date.now() + 60_000; Date.now() < deadline && state !== 'update'; await page.waitForTimeout(1000)) {
    state = await outdated.getAttribute('data-state').catch(() => null)
  }
  log('outdated plugin card marked updatable', state === 'update', state)
  await outdated.click()
  const update = detail.getByRole('button', { name: `更新: ${OUTDATED.name}` })
  const canUpdate = await visible(update, 60_000)
  await page.waitForTimeout(1500)
  await shotBoth('12-detail')
  log('detail offers the update and "manage in Installed"', canUpdate
    && await detail.getByRole('button', { name: '在「已安装」中管理' }).isVisible().catch(() => false))
  if (canUpdate) {
    await update.click()
    const confirm = confirmDialog('确认更新插件')
    const confirmShown = await visible(confirm, 60_000)
    await page.waitForTimeout(2500)
    await shotBoth('13-update-confirm')
    const confirmText = confirmShown ? await flat(confirm) : ''
    const target = /→ v(\d+\.\d+\.\d+)/u.exec(confirmText)?.[1]
    log('update confirmation names the target version and its notes', confirmShown && target !== undefined && confirmText.includes('更新了什么'),
      target ?? confirmText.slice(0, 160))
    if (confirmShown) {
      await confirm.getByRole('button', { name: '确认更新' }).click()
      const list = await waitInstallations(items => items.some(item => item.packageName === OUTDATED.name && /^\d+\.\d+\.\d+/u.test(item.version ?? '') && item.version !== OUTDATED.version), 240_000)
      // The operation has settled once its confirmation dialog closes.
      await confirm.waitFor({ state: 'hidden', timeout: 120_000 }).catch(() => {})
      await page.waitForTimeout(1500)
      await shot('14-after-update')
      const after = list?.find(item => item.packageName === OUTDATED.name)
      log('update installed the market answer', after !== undefined && (target === undefined || after.version === target),
        after === undefined ? `not updated: ${(await flat(confirm)).slice(-240)}` : `${after.packageName}@${after.version}`)
    }
  }
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)
  await page.keyboard.press('Escape')

  // 卸载连接中心后重新打开插件页：迁移提示也列出它（夹具里 0.7 装过），一键重装按当前答案装回。
  await outdated.click()
  const uninstall = detail.getByRole('button', { name: `卸载: ${OUTDATED.name}` })
  if (await visible(uninstall, 30_000)) {
    await uninstall.click()
    const confirm = confirmDialog('确认卸载插件')
    if (await visible(confirm, 30_000)) {
      await confirm.getByRole('button', { name: '确认卸载' }).click()
      await confirm.waitFor({ state: 'hidden', timeout: 120_000 }).catch(() => {})
    }
  }
  const removed = await waitInstallations(items => !items.some(item => item.packageName === OUTDATED.name), 120_000)
  log('market uninstalls a plugin', removed !== undefined)
  await page.reload({ waitUntil: 'load' })
  await openMarket()
  const secondPrompt = await visible(banner, 60_000) ? await flat(banner) : ''
  log('migration prompt now lists both missing plugins', secondPrompt.includes(OUTDATED.title) && secondPrompt.includes(LEGACY_MISSING.title),
    secondPrompt.slice(0, 160))
  await shotBoth('11-discover-migration')
  if (secondPrompt !== '') {
    await banner.getByRole('button', { name: '一键重新安装' }).click()
    const dialog = confirmDialog('重新安装 0.7 的插件')
    const rows = dialog.locator('.dshMarketMigrationList li')
    const statuses = () => rows.evaluateAll(items => Object.fromEntries(items.map(item =>
      [item.getAttribute('data-package'), item.getAttribute('data-status')])))
    const settled = async allowed => {
      const all = Object.values(await statuses())
      return all.length > 0 && all.every(status => allowed.includes(status))
    }
    for (const deadline = Date.now() + 60_000; Date.now() < deadline && !await settled(['ready', 'failed']);) await page.waitForTimeout(500)
    await shotBoth('15-migration-confirm')
    log('migration preview answers a version or a reason for each plugin', await settled(['ready', 'failed']), await flat(dialog))
    if ((Object.values(await statuses())).includes('ready')) {
      await dialog.getByRole('button', { name: '全部安装' }).click()
      for (const deadline = Date.now() + 300_000; Date.now() < deadline && !await settled(['done', 'failed']);) await page.waitForTimeout(1000)
      await shot('16-migration-done')
      const result = await statuses()
      log('one-click reinstall installs every compatible plugin', result[OUTDATED.name] === 'done', await flat(dialog))
      const list = await marketInstallations()
      log('reinstalled plugin is back at the market answer', list.some(item => item.packageName === OUTDATED.name),
        list.map(item => `${item.packageName}@${item.version}`))
      await dialog.getByRole('button', { name: '关闭' }).last().click().catch(() => {})
      // 有失败项时提示保留，可「不再提示」。
      if (Object.values(result).every(status => status === 'done')) {
        log('migration prompt gone once everything is reinstalled', !await visible(banner, 3_000))
      } else {
        const remaining = await flat(banner)
        await banner.getByRole('button', { name: '不再提示' }).click().catch(() => {})
        log('prompt keeps only the failed plugin until dismissed', !remaining.includes(OUTDATED.title)
          && await banner.waitFor({ state: 'hidden', timeout: 10_000 }).then(() => true, () => false), remaining.slice(0, 160))
      }
    }
  }
  await page.keyboard.press('Escape')

}

try {
  await page.goto(url, { waitUntil: 'load', timeout: 120_000 })
  const gateway = page.getByText('登录 TokensAPI', { exact: true }).first()
  const gatewayShown = await gateway.waitFor({ state: 'visible', timeout: 60_000 }).then(() => true).catch(() => false)
  await shot('01-gateway')
  log('page title', await page.title() === product.product.name, await page.title())
  log('login gateway (TokensAPI) is the first screen', gatewayShown)
  const first = await text()
  log('first screen has no DeepSeek wording', !/DeepSeek/u.test(first), first.match(/.{0,30}DeepSeek.{0,30}/u)?.[0] ?? '')
  log('no DeepSeek welcome / preview notice', !(await page.getByRole('button', { name: '继续', exact: true }).isVisible().catch(() => false))
    && !first.includes('开始使用'))

  if (key === undefined) {
    log('workspace / model / plugins', true, 'skipped: no --key-file')
  } else {
    // 桌面端是「账号登录」在前；网页宿主不支持浏览器登录时直接给出 API Key 表单。
    const useKey = page.getByText('改用 API Key 临时登录', { exact: true })
    if (await useKey.isVisible().catch(() => false)) await useKey.click()
    const input = page.locator('input').last()
    await input.fill(key)
    await page.getByRole('button', { name: '验证并继续' }).click()
    const passed = await gateway.waitFor({ state: 'hidden', timeout: 60_000 }).then(() => true).catch(() => false)
    await page.waitForTimeout(4000)
    await shot('02-workspace')
    log('API key accepted, workspace shown', passed)
    const workspace = await text()
    log('workspace has no DeepSeek Harness wording', !workspace.includes('DeepSeek Harness'))
    if (withBrand) await brandFlow()
    if (profilePackages.includes('tokens-dsh-web-search')) await webSearchFlow()

    // 输入框右下角的模型按钮（model-manager 接管后默认 deepseek-v4.1-flash）。
    const modelButton = page.getByText(/^(?:deepseek|qwen|glm|kimi)[a-z0-9.-]*(?: · TokensAPI)?$/u).last()
    const modelShown = await modelButton.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true).catch(() => false)
    log('model selector shows a TokensAPI model', modelShown, modelShown ? (await modelButton.innerText()).trim() : '')
    if (modelShown) {
      await modelButton.click()
      await page.waitForTimeout(1500)
      // 0.2.3 的选择器先列「模型 / 智能体团队协作」，模型清单在二级菜单。
      const modelRow = page.getByText('模型', { exact: true }).last()
      if (await modelRow.isVisible().catch(() => false)) await modelRow.click()
      await page.waitForTimeout(2500)
      await shot('03-model-selector')
      const listed = (await text()).match(/[a-z0-9.-]+-(?:flash|pro|plus|max|turbo|next)[a-z0-9.-]*/giu) ?? []
      log('model list opened', listed.length > 0, [...new Set(listed)].slice(0, 8))
      const menu = await text()
      log('model list has only TokensAPI models (no official DeepSeek provider)', menu.includes('TokensAPI')
        && !/DeepSeek 官方|DeepSeek 账号|deepseek-official|DeepSeek API/u.test(menu), menu.match(/.{0,20}(?:DeepSeek 官方|DeepSeek 账号|DeepSeek API).{0,20}/u)?.[0] ?? '')
      await page.keyboard.press('Escape')
      await page.waitForTimeout(800)
    }

    /* 删除会话：打开夹具会话（Agent 进入活动状态），右键「删除」→ 确认框「永久删除」→ 磁盘与注册表核对。 */
    log('fixture sessions on disk before delete', storedFixtures().length === 3, storedFixtures())
    // 冷会话的标题投影还没缓存，侧栏先显示「未命名」：逐个打开，按对话内容找到要删的那一行（打开也让它的 Agent 进入活动状态）。
    const fixtureRows = page.getByText(/^(?:未命名|TCW 删除夹具|TCW 保留夹具)$/u)
    await fixtureRows.first().waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {})
    const rowsBefore = await fixtureRows.count()
    let fixtureRow
    for (let index = 0; index < rowsBefore && fixtureRow === undefined; index++) {
      await fixtureRows.nth(index).click()
      await page.waitForTimeout(3000)
      const main = await page.locator('main').innerText().catch(() => '') || await text()
      if (main.includes(FIXTURE_TITLE.remove)) fixtureRow = fixtureRows.nth(index)
    }
    const rowShown = fixtureRow !== undefined
    log('fixture session listed in the sidebar and opened', rowShown, `${rowsBefore} fixture rows`)
    if (rowShown) {
      await fixtureRow.click({ button: 'right' })
      const deleteItem = page.getByRole('menuitem', { name: '删除', exact: true })
      const menuShown = await deleteItem.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true).catch(() => false)
      await shot('05-session-menu')
      log('session context menu offers 删除', menuShown)
      if (menuShown) {
        await deleteItem.click()
        const confirm = page.locator('[data-tokenscowork-action="confirm-session-delete"]')
        const dialogShown = await confirm.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true).catch(() => false)
        await shot('06-session-delete-confirm')
        log('confirmation names the session and says it cannot be undone', dialogShown
          && (await text()).includes(`“${FIXTURE_TITLE.remove}”`) && (await text()).includes('无法恢复'))
        if (dialogShown) {
          await confirm.click()
          const closed = await confirm.waitFor({ state: 'hidden', timeout: 30_000 }).then(() => true).catch(() => false)
          await page.waitForTimeout(2000)
          await shot('07-session-deleted')
          const after = await text()
          log('dialog closed without an error', closed && !after.includes('删除失败'), after.match(/删除失败.{0,80}/u)?.[0] ?? '')
          log('deleted session left the sidebar, the kept one stayed', await fixtureRows.count() === rowsBefore - 1,
            `${rowsBefore} → ${await fixtureRows.count()} rows`)
          log('session and its subagent child removed from disk, kept session intact',
            JSON.stringify(storedFixtures()) === JSON.stringify([FIXTURE.keep]), storedFixtures())
          log('workspace registry no longer names the deleted session',
            registryMentions(FIXTURE.remove).length === 0, registryMentions(FIXTURE.remove))
        }
      }
    }

    await parityFlow()
    await marketFlow()
    if (values.chat) await chatFlow()
  }
} finally {
  // 页面错误单列：已知 model-manager 的 /modlens/paste 在网页宿主上 404（插件适配见 T0126）、连接中心客户端
  // 读的 /api/dsh-im/dsh-im-language 只有桌面宿主提供，不判失败。迁移夹具里不兼容 0.2.3 的插件在执行时
  // 被官方管理器拒绝（operations/execute 502，界面给出原因），只容许这一次。
  const refusals = pageErrors.filter(item => item === 'HTTP 502 /api/community-market/operations/execute')
  const unknownErrors = [
    ...pageErrors.filter(item => !/\/modlens\/paste$|\/api\/dsh-im\/|^Failed to load resource: .* status of \d+|^HTTP 502 \/api\/community-market\/operations\/execute$/u.test(item)),
    ...refusals.slice(1),
  ]
  log('no unexpected page errors', unknownErrors.length === 0, unknownErrors.slice(0, 8))
  await browser.close()
  stopHost()
  writeFileSync(join(shots, 'web-smoke.json'), `${JSON.stringify({ url: url.replace(/[?#].*$/u, ''), results }, undefined, 2)}\n`)
  const warnings = hostLog.split('\n').filter(line => /\b(?:WARN|ERROR|error)\b/u.test(line)).slice(0, 20)
  writeFileSync(join(shots, 'host-warnings.txt'), `${warnings.join('\n')}\n`)
  writeFileSync(join(shots, 'host.log'), hostLog.replace(/sk-[A-Za-z0-9_-]+/gu, 'sk-***'))
  const failed = results.filter(item => !item.ok)
  console.log(`\nweb-smoke: ${results.length - failed.length}/${results.length} passed; screenshots in ${shots}`)
  process.exitCode = failed.length ? 1 : 0
}
