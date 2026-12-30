#!/usr/bin/env node
/* ====================================================================
 * 桌面插件真实宿主回归。CI 先 fetch，再分别运行 contracts 和 cases --pinned。
 *
 *   node build/pipeline/plugin-gate.mjs contracts [--only id,...] [--kind builtin|market] [--plan]   各插件 npm run check:host
 *   node build/pipeline/plugin-gate.mjs cases     [--only id,...] [--plan]   各内置插件 npm run test:cases（或 test）
 *   node build/pipeline/plugin-gate.mjs host-root                            只生成宿主根并打印路径
 *
 * 宿主 = 先 `node build/build.mjs check`（或 dev-desktop.ps1）构建好的 staging（.build/official）。插件的宿主用例按
 * DSH_HOST_ROOT/node_modules/@deepseek-ai/<包>。每轮单独生成宿主目录：package.json +
 * node_modules/@deepseek-ai/* 逐个 junction 到 staging 工作区的包（依赖随各包自己的 node_modules 解析），
 * dsh 命令行即 staging 的 apps/cli。插件源码按 product.json 的 pin（内置）或 plugin-gate.json 列的仓库（市场）
 * 只读导出到独立目录，在那里安装依赖并逐个执行。报告保存在 .build/plugin-gate/。
 * 没有 check:host 的内置插件必须在 plugin-gate.json 的 exempt 里写明原因。
 * ==================================================================== */
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { readProduct, root, stageDir } from './paths.mjs'
import { createRequire } from 'node:module'
import { prepareModelFixture } from './model-contract-fixture.mjs'
import { prepareSearchFixture } from './search-contract-fixture.mjs'
import { prepareSessionLogFixture, prepareWindowsHelper } from './session-log-contract-fixture.mjs'
import { prepareFixture as prepareMeetingFixture } from './meeting-contract-fixture.mjs'
import { prepareFixture as prepareReportFixture } from './report-contract-fixture.mjs'
import { prepareFlightCases } from './flight-contract-fixture.mjs'

const CONFIG = join(root, 'build', 'pipeline', 'plugin-gate.json')
export const HOST_ROOT = resolve(root, '.build', 'official-host')

/** 失败命令输出的末尾若干行。 */
export function outputTail(output, lines = 30) {
  const tail = output.replace(/\x1b\[[0-9;]*m/gu, '').split(/\r?\n/u).filter(line => line.trim() !== '').slice(-lines)
  return tail.length === 0 ? '' : `\n--- 末尾输出 ---\n${tail.join('\n')}`
}

function sh(command, args, cwd, env = process.env) {
  // Windows package managers are cmd shims. Only fixed script names and flags
  // are accepted. Paths and Git arguments are passed directly, without cmd.
  if (process.platform === 'win32' && ['npm', 'corepack', 'pnpm'].includes(command)) {
    if (args.some(arg => !/^[a-zA-Z0-9@+:=._-]+$/u.test(arg))) throw new Error('Unexpected package manager argument')
    args = ['/d', '/c', command, ...args]
    command = 'cmd.exe'
  }
  const result = spawnSync(command, args, { cwd, env, stdio: 'pipe', encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 30 * 60_000 })
  return { ...result, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}` }
}

function must(result, label) {
  if (result.error || result.status !== 0) throw new Error(`${label} failed (${result.status ?? result.error?.code})${outputTail(result.output)}`)
  return result
}

/** 有锁文件按锁安装；不跑安装脚本。 */
export function installCommand(directory, manifest) {
  if (existsSync(join(directory, 'package-lock.json'))) return ['npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund']]
  if (existsSync(join(directory, 'pnpm-lock.yaml'))) {
    const manager = manifest.packageManager?.startsWith('pnpm@') ? manifest.packageManager : 'pnpm@11.28.5'
    if (!/^pnpm@\d+\.\d+\.\d+(?:\+sha\d+\.[a-f0-9]+)?$/u.test(manager)) throw new Error('Invalid pnpm version')
    return ['corepack', [manager, 'install', '--frozen-lockfile', '--ignore-scripts']]
  }
  return ['npm', ['install', '--ignore-scripts', '--no-package-lock', '--no-audit', '--no-fund']]
}

/** 功能回归入口：test:cases 优先，其次 test；都没有时不伪造通过。 */
export function testScript(manifest) {
  if (manifest.scripts?.['test:cases']) return 'test:cases'
  return manifest.scripts?.test ? 'test' : undefined
}

/** Windows：插件用例里的 `bash` 要解析为 Git Bash（否则先命中 System32 的 WSL bash）。 */
export function withGitBash(environment, platform = process.platform, locateGit = () => spawnSync('where', ['git'], { encoding: 'utf8' }).stdout) {
  if (platform !== 'win32') return environment
  const roots = (locateGit() ?? '').split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
    .flatMap(gitExe => [1, 2, 3].map(levels => resolve(dirname(gitExe), ...Array(levels).fill('..'))))
  const gitRoot = roots.find(item => existsSync(join(item, 'bin', 'bash.exe')))
  if (!gitRoot) return environment
  const pathKey = Object.keys(environment).find(key => key.toUpperCase() === 'PATH') ?? 'Path'
  return { ...environment, [pathKey]: [join(gitRoot, 'bin'), environment[pathKey] ?? ''].join(';') }
}

/** staging 工作区里所有带名字的包：包名 → 目录。 */
export function workspacePackages(stage) {
  const found = new Map()
  const consider = dir => {
    const manifest = join(dir, 'package.json')
    if (!existsSync(manifest)) return
    const { name } = JSON.parse(readFileSync(manifest, 'utf8'))
    if (typeof name === 'string' && !found.has(name)) found.set(name, dir)
  }
  const children = dir => existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory() && entry.name !== 'node_modules').map(entry => join(dir, entry.name)) : []
  for (const group of children(join(stage, 'packages'))) for (const dir of children(group)) consider(dir)
  for (const dir of [...children(join(stage, 'apps')), ...children(join(stage, 'vendor')), ...children(join(stage, 'vendor', 'im'))]) consider(dir)
  return found
}

/**
 * 生成宿主根：package.json + node_modules/@deepseek-ai/<包> junction 到 staging 的工作区包。
 * 先删旧链接（只删链接本身，不进 staging）。staging 没构建（apps/cli/lib/bin.js 不在）时报错。
 */
export function buildHostRoot(stage = stageDir(), target = HOST_ROOT) {
  if (!existsSync(join(stage, 'apps', 'cli', 'lib', 'bin.js'))) {
    throw new Error(`plugin-gate: ${stage} is not built; run node build/build.mjs check first`)
  }
  const scope = join(target, 'node_modules', '@deepseek-ai')
  if (existsSync(scope)) for (const name of readdirSync(scope)) rmSync(join(scope, name), { recursive: false, force: true })
  mkdirSync(scope, { recursive: true })
  const packages = workspacePackages(stage)
  let linked = 0
  for (const [name, dir] of packages) {
    if (!name.startsWith('@deepseek-ai/')) continue
    symlinkSync(dir, join(scope, name.slice('@deepseek-ai/'.length)), process.platform === 'win32' ? 'junction' : 'dir')
    linked++
  }
  const cli = JSON.parse(readFileSync(join(stage, 'apps', 'cli', 'package.json'), 'utf8'))
  writeFileSync(join(target, 'package.json'), `${JSON.stringify({
    name: 'tokenscowork-plugin-gate-host', private: true, type: 'module',
    description: `DSH ${cli.version} from ${stage} (generated by build/pipeline/plugin-gate.mjs)`,
  }, undefined, 2)}\n`)
  return { target, linked, version: cli.version }
}

function git(args, cwd = root) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
}

/** 只读 Git 对象导出固定源码，不碰插件工作树。 */
function snapshot(source, commit, target) {
  mkdirSync(dirname(target), { recursive: true })
  must(sh('git', ['clone', '--shared', '--no-checkout', '--config', 'core.autocrlf=false', source, target], root), 'git clone')
  if (git(['cat-file', '-e', `${commit}^{commit}`], target).status !== 0) must(sh('git', ['fetch', '--no-tags', 'origin', commit], target), 'git fetch')
  must(sh('git', [...process.platform === 'win32' ? ['-c', 'core.symlinks=false'] : [], 'checkout', '--detach', commit], target), 'git checkout')
}

// CI only authenticates this fetch step. Never run package scripts with a release token.
export function pinnedSource({ id, repository, commit }) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/u.test(id) || typeof repository !== 'string' || !/^(TokensAPI|sobermh)\/[\w-]+$/u.test(repository) || typeof commit !== 'string' || !/^[a-f0-9]{40}$/u.test(commit)) {
    throw new Error(`invalid plugin pin: ${id}`)
  }
  return { source: join(root, '.build', 'plugin-sources', id), origin: repository, commit }
}

function fetchSource(entry) {
  const { source, origin, commit } = pinnedSource(entry)
  mkdirSync(source, { recursive: true })
  must(sh('git', ['init', '--bare', '--quiet'], source), 'git init')
  if (git(['cat-file', '-e', `${commit}^{commit}`], source).status !== 0) {
    const credentials = process.env.GH_TOKEN ? ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential'] : []
    must(sh('git', [...credentials, 'fetch', '--no-tags', '--depth=1', `https://github.com/${origin}.git`, commit], source), origin)
  }
  must(sh('git', ['update-ref', 'HEAD', commit], source), origin)
  console.log(`plugin-gate: ${origin} @ ${commit}`)
}

/** Local development may still target sibling checkouts. Release checks never follow a branch. */
function marketSource(entry, pinned) {
  if (pinned) return pinnedSource(entry)
  const local = resolve(root, entry.local)
  if (!existsSync(join(local, '.git'))) throw new Error(`no local checkout at ${local}`)
  const branch = entry.branch ?? (() => {
    const head = git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], local)
    return head.status === 0 ? head.stdout.trim() : 'origin/main'
  })()
  const commit = must(sh('git', ['rev-parse', '--verify', `${branch}^{commit}`], local), `git rev-parse ${entry.id}`).stdout.trim()
  return { source: local, commit, origin: `${entry.local} (${branch})` }
}

export function buildPlan({ product, config, mode, only, kind, pinned = false }) {
  const plan = []
  for (const plugin of product.plugins.filter(item => item.officialBase === 'builtin')) {
    plan.push({ id: plugin.id, kind: 'builtin', source: join(root, plugin.path), commit: plugin.commit, package: plugin.package })
  }
  if (pinned || mode === 'contracts' || kind === 'market') {
    for (const entry of config.market ?? []) plan.push({ id: entry.id, kind: 'market', entry, package: entry.package, commit: pinned ? entry.commit : undefined })
  }
  const selected = plan.filter(item => (only === undefined || only.has(item.id)) && (kind === undefined || item.kind === kind))
  if (pinned) for (const item of selected) if (item.entry) pinnedSource(item.entry)
  if (new Set(selected.map(item => item.id)).size !== selected.length) throw new Error('Duplicate plugin id in plan')
  if (only) for (const id of only) if (!selected.some(item => item.id === id)) throw new Error('Unknown plugin in plan: ' + id)
  return selected
}

export function pluginEnvironment(base) {
  return Object.fromEntries(Object.entries(base).filter(([key]) =>
    !/(?:^|_)(?:TOKEN|API_KEY|PASSWORD|SECRET|PRIVATE_KEY)$|^(?:GIT_ASKPASS|GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)|GITHUB_(?:ENV|PATH|OUTPUT|STEP_SUMMARY|STATE))$/iu.test(key)))
}

export function ciSummary(mode, results, incompatible = {}) {
  const lines = [`### 插件检查 · ${mode}`, '', '| 插件 | 固定提交 | 结果 |', '| --- | --- | --- |']
  for (const item of results) {
    const detail = item.caseId ?? item.reason
    lines.push(`| ${item.id} | ${item.commit?.slice(0, 12) ?? '-'} | ${item.status}${detail ? ' · ' + detail : ''} |`)
  }
  for (const [id, reason] of Object.entries(incompatible)) lines.push('', `未纳入支持范围 · ${id} — ${reason}`)
  return lines.join('\n') + '\n'
}

// Preserve the plugin checkout, including its package.json. Keep its original
// suites and order, but serialize Node tests on a shared CI runner.
function runConnectCases(directory, env, manifest) {
  assert.equal(manifest.scripts.test, 'npm run build && npm run test:unit && npm run test:browser')
  assert.equal(manifest.scripts['test:unit'], 'node --import ./test/setup.mjs --test-timeout=30000 --test test/*.test.mjs test/channels/*/*.test.mjs')
  must(sh('npm', ['run', 'build'], directory, env), 'connect build')
  const unit = sh(process.execPath, ['--import', './test/setup.mjs', '--test-concurrency=1', '--test-timeout=180000',
    '--test', 'test/*.test.mjs', 'test/channels/*/*.test.mjs'], directory, env)
  if (unit.error || unit.status !== 0) return unit
  const browser = sh('npm', ['run', 'test:browser'], directory, env)
  return { ...browser, stdout: unit.stdout + browser.stdout, stderr: unit.stderr + browser.stderr, output: unit.output + browser.output }
}

async function prepareMarket(context) {
  const { id, directory, env, stage, mode } = context
  if (id === 'tokens-connect' && context.verifiedHost) {
    const fixture = new URL('./connect-workspace-fixture.mjs', import.meta.url)
    env.NODE_OPTIONS = [env.NODE_OPTIONS, '--import=' + fixture.href].filter(Boolean).join(' ')
  }
  if (id === 'tokens-meeting-transcription' || id === 'tokens-plugin-check') await prepareMeetingFixture(context)
  if (id === 'tokens-meeting-transcription' && process.platform === 'linux' && env.GITHUB_ACTIONS === 'true') {
    env.TOKENS_MEETING_FFMPEG = '/usr/bin/ffmpeg'
    env.TOKENS_MEETING_FFPROBE = '/usr/bin/ffprobe'
  }
  if (id === 'tokens-flight-booking') prepareWindowsHelper(directory, stage, id)
  if (id === 'tokens-flight-booking' && mode === 'cases') prepareFlightCases(directory)
  if (id === 'tokens-dark-image-edit' && mode === 'cases') {
    // The plugin accepts an unpacked app directory. Use the exact SDK and
    // schema runtime built by this job instead of a local macOS installation.
    env.TOKENSCOWORK_APP_ASAR = context.hostRoot
    symlinkSync(join(stage, 'node_modules/zod'), join(context.hostRoot, 'node_modules/zod'),
      process.platform === 'win32' ? 'junction' : 'dir')
  }
  if (id === 'tokens-runzhou-report') await prepareReportFixture(context)
  if (mode === 'cases' && ['tokens-connect', 'tokens-dark-image-edit', 'tokens-flight-booking'].includes(id) && env.GITHUB_ACTIONS === 'true') {
    const runner = id === 'tokens-flight-booking' ? 'playwright-core' : 'playwright'
    must(sh(process.execPath, ['node_modules/' + runner + '/cli.js', 'install', 'chromium'], directory, env), id + ' Chromium')
  }
}

export function parseOptions(args) {
  const [mode, ...rest] = args
  if (!['contracts', 'cases', 'fetch', 'host-root'].includes(mode)) throw new Error('Usage: plugin-gate.mjs contracts|cases|fetch|host-root [--pinned] [--only id,...] [--kind builtin|market] [--plan]')
  const options = { mode, plan: false, only: undefined, kind: undefined }
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--plan') options.plan = true
    else if (rest[i] === '--pinned') options.pinned = true
    else if (rest[i] === '--only' && rest[i + 1]) options.only = new Set(rest[++i].split(',').map(item => item.trim()).filter(Boolean))
    else if (rest[i] === '--kind' && ['builtin', 'market'].includes(rest[i + 1])) options.kind = rest[++i]
    else throw new Error(`unknown option ${rest[i]}`)
  }
  return options
}

/** 用例输出里的 PASS / FAIL / NOT EXECUTED 计数（报告用）。 */
export function summarize(output) {
  const text = output.replace(/\x1b\[[0-9;]*m/gu, '')
  const count = pattern => (text.match(pattern) ?? []).length
  return { pass: count(/\bPASS\b/gu), fail: count(/\bFAIL\b/gu), notExecuted: count(/NOT EXECUTED|未执行/gu) }
}

export async function main(args = process.argv.slice(2)) {
  const options = parseOptions(args)
  const product = readProduct()
  const stage = stageDir()
  if (options.mode === 'host-root') {
    const built = buildHostRoot(stage)
    console.log(`plugin-gate: host root ${built.target} (DSH ${built.version}, ${built.linked} packages)`)
    return
  }
  const config = JSON.parse(readFileSync(CONFIG, 'utf8'))
  if (options.mode === 'fetch') {
    if (args.length !== 1 || !config.market?.length) throw new Error('fetch requires a configured market list and no options')
    for (const entry of config.market) fetchSource(entry)
    return
  }
  const plan = buildPlan({ product, config, ...options })
  if (!plan.length) throw new Error('No matching plugins for regression')
  if (options.plan) {
    console.log(JSON.stringify({ hostRoot: HOST_ROOT, mode: options.mode, plan: plan.map(({ id, kind, commit, entry }) => ({ id, kind, commit: commit ?? entry?.branch ?? 'default branch' })) }, undefined, 2))
    return
  }
  const generated = join(root, '.build', 'plugin-gate')
  mkdirSync(generated, { recursive: true })
  const runRoot = mkdtempSync(join(generated, `${options.mode}-`))
  const host = buildHostRoot(stage, join(runRoot, 'host'))
  assert.equal(host.version, product.harness.runtimeVersion, 'wrong DSH stage')
  console.log(`plugin-gate: ${options.mode} on DSH ${host.version} (${host.target})`)
  const temporary = join(runRoot, 'tmp')
  mkdirSync(temporary)
  const results = []
  const report = () => writeFileSync(join(runRoot, 'report.json'), `${JSON.stringify({ mode: options.mode, hostRoot: host.target, dsh: host.version, results }, undefined, 2)}\n`)
  for (const item of plan) {
    const result = { id: item.id, kind: item.kind, status: 'not-run' }
    let scratch
    results.push(result)
    try {
      const resolved = item.kind === 'market' ? marketSource(item.entry, options.pinned) : { source: item.source, commit: item.commit, origin: item.source }
      Object.assign(result, { commit: resolved.commit, origin: resolved.origin })
      // esbuild searches parent directories for Yarn PnP. A developer's root
      // .pnp.cjs must not override the plugin's own installed dependencies.
      const outsidePnp = existsSync(join(root, '.pnp.cjs')) && ['tokens-connect', 'tokens-dark-image-edit', 'tokens-runzhou-report'].includes(item.id)
      // The workspace menu in Connect truncates labels at 60 characters.
      // Chromium puts its singleton socket under TMPDIR. The full checkout
      // path can exceed the Linux UNIX-domain socket path limit.
      const shortBrowserPath = process.platform === 'linux' && item.id === 'tokens-flight-booking'
      if (outsidePnp || shortBrowserPath || item.id === 'tokens-connect') scratch = mkdtempSync(join(tmpdir(), 'tcw-plugin-'))
      const directory = join(scratch ?? runRoot, item.kind, item.id)
      snapshot(resolved.source, resolved.commit, directory)
      const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
      if (manifest.name !== item.package) throw new Error(`package name ${manifest.name} differs from ${item.package}`)
      if (item.kind === 'builtin' && ['0.3.0-rc.3', '0.4.0-rc.1'].includes(host.version)) {
        if (item.id === 'tokens-model-manager') await prepareModelFixture(directory, stage)
        if (item.id === 'tokens-dsh-web-search') await prepareSearchFixture(directory, stage)
        if (item.id === 'tokens-session-log') prepareSessionLogFixture(directory, stage, options.mode)
      }
      if (item.kind === 'market') {
        const { evaluatePluginCompatibility } = createRequire(import.meta.url)(join(stage, 'packages/boot/app-boot/src/plugin-compatibility.ts'))
        if (item.entry.verified && host.version === config.verifiedHost.version) {
          const { version, requirements } = item.entry.verified
          assert.equal(resolved.commit, item.entry.commit, 'retest the pinned market commit')
          assert.equal(manifest.version, version, 'verified plugin version drift')
          assert.equal(product.harness.commit, config.verifiedHost.commit, 'unexpected DSH pin')
          // Check that the policy actually covered a mismatch and did not mask other versions.
          const changed = { ...manifest, version: version + '-unverified' }
          const original = evaluatePluginCompatibility(changed, {}, host.version)
          assert.deepEqual(original?.requirements, requirements, 'DSH requirements changed, review or retire the record')
          assert.equal(original.exempted, false)
        }
        const issue = evaluatePluginCompatibility(manifest, {}, host.version)
        if (issue) throw new Error(`DSH ${host.version} rejects ${JSON.stringify(issue.requirements)}`)
      }
      const script = options.mode === 'contracts' ? (manifest.scripts?.['check:host'] ? 'check:host' : undefined) : testScript(manifest)
      const entryCheck = options.mode === 'contracts' && item.entry?.verified
      if (script === undefined && !entryCheck) {
        const reason = config.exempt?.[options.mode]?.[item.id]
        if (!reason) throw new Error(`no ${options.mode === 'contracts' ? 'check:host' : 'test:cases / test'} script and not exempt (build/pipeline/plugin-gate.json)`)
        Object.assign(result, { status: 'exempt', reason })
        report()
        continue
      }
      console.log(`\n==> ${item.id} (${item.kind}) ${resolved.commit.slice(0, 7)}: ${script ? 'npm run ' + script : 'entry lifecycle'}`)
      const temp = scratch ? join(scratch, 'tmp') : temporary
      const env = withGitBash({
        ...pluginEnvironment(process.env), COREPACK_ENABLE_PROJECT_SPEC: '0', TEMP: temp, TMP: temp, TMPDIR: temp,
        DSH_HOME: join(temp, item.id, 'home'), DSH_TELEMETRY_DISABLED: '1',
        // 插件的 test:cases 读 TOKENS_HOST_ROOT，check:host 读 DSH_HOST_ROOT；同一个宿主根。
        DSH_HOST_ROOT: host.target, TOKENS_HOST_ROOT: host.target,
        TOKENS_HARNESS_ROOT: stage, DSH_RUNTIME_ROOT: join(stage, 'apps', 'cli'),
      })
      mkdirSync(env.DSH_HOME, { recursive: true })
      const [command, installArgs] = installCommand(directory, manifest)
      must(sh(command, installArgs, directory, env), `${item.id} install`)
      if (item.kind === 'market') await prepareMarket({
        id: item.id, directory, stage, hostRoot: host.target, env, mode: options.mode,
        verifiedHost: host.version === config.verifiedHost.version,
      })
      if (entryCheck) {
        must(sh('npm', ['run', 'build'], directory, env), item.id + ' build')
        const entry = must(sh(process.execPath, [join(root, 'build/pipeline/market-entry-contract.mjs')], directory, env), item.id + ' entry')
        process.stdout.write(entry.stdout)
        result.lifecycle = 'passed'
        if (!script) {
          result.status = 'passed'
          report()
          continue
        }
      }
      const run = item.id === 'tokens-connect' && options.mode === 'cases'
        ? runConnectCases(directory, env, manifest)
        : sh('npm', ['run', script], directory, env)
      process.stdout.write(run.stdout ?? '')
      process.stderr.write(run.stderr ?? '')
      result.summary = summarize(run.output)
      if (run.status !== 0) result.caseId = run.output.match(/(?:✖|FAIL)\s+([A-Z][A-Z0-9-]+-\d+)\b/u)?.[1]
      if (run.error || run.status !== 0) throw new Error(`${script} exited ${run.status ?? run.error?.code}${outputTail(run.output, 20)}`)
      result.status = 'passed'
    } catch (error) {
      result.status = 'failed'
      result.error = error.message
      console.error(`[${item.id}] ${error.message}`)
    } finally {
      if (scratch) rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
    }
    report()
  }
  const failed = results.filter(item => item.status === 'failed')
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    ciSummary(options.mode, results, options.kind === 'builtin' ? {} : config.incompatible))
  console.log(`\nplugin-gate ${options.mode}: ${results.length} plugins, ${results.filter(r => r.status === 'passed').length} passed, `
    + `${results.filter(r => r.status === 'exempt').length} exempt, ${failed.length} failed. Report: ${join(runRoot, 'report.json')}`)
  for (const item of results) console.log(`  ${item.id}: ${item.status}${item.error ? ` — ${item.error.split('\n')[0]}` : ''}`)
  if (failed.length > 0) throw new Error(`plugin gate (${options.mode}) failed: ${failed.map(item => item.id).join(', ')}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exit(1) })
}
