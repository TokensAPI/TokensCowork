#!/usr/bin/env node
/* ====================================================================
 * 插件真实宿主回归门禁（0.7.x 的 product:host-contracts + test:plugins，搬到 0.8 / DSH 0.2.3）
 * 发版前每个内置插件和市场插件在装配好的真实宿主上跑契约用例（check:host）与功能回归（test:cases），
 * 防止「连接中心坏了四个版本」重演（T0047 / J1）。
 *
 *   node build/pipeline/plugin-gate.mjs contracts [--only id,...] [--kind builtin|market] [--plan]   各插件 npm run check:host
 *   node build/pipeline/plugin-gate.mjs cases     [--only id,...] [--plan]   各内置插件 npm run test:cases（或 test）
 *   node build/pipeline/plugin-gate.mjs host-root                            只生成宿主根并打印路径
 *
 * 宿主 = 先 `node build/build.mjs check`（或 dev-desktop.ps1）构建好的 staging（.build/official）。插件的宿主用例按
 * 0.7.x 的布局找宿主：DSH_HOST_ROOT/node_modules/@deepseek-ai/<包>。这里生成 .build/official-host：package.json +
 * node_modules/@deepseek-ai/* 逐个 junction 到 staging 工作区的包（依赖随各包自己的 node_modules 解析），
 * dsh 命令行即 staging 的 apps/cli。插件源码按 product.json 的 pin（内置）或 plugin-gate.json 列的仓库（市场）
 * 只读导出到 .build/plugin-gate/run-*，在那里安装依赖、跑用例；一次一个插件，--test-concurrency=1。
 * 没有 check:host 的内置插件必须在 plugin-gate.json 的 exempt 里写明原因。
 * ==================================================================== */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readProduct, root, stageDir } from './paths.mjs'

const CONFIG = join(root, 'build', 'pipeline', 'plugin-gate.json')
export const HOST_ROOT = resolve(root, '.build', 'official-host')

/** 失败命令输出的末尾若干行。 */
export function outputTail(output, lines = 30) {
  const tail = output.replace(/\x1b\[[0-9;]*m/gu, '').split(/\r?\n/u).filter(line => line.trim() !== '').slice(-lines)
  return tail.length === 0 ? '' : `\n--- 末尾输出 ---\n${tail.join('\n')}`
}

function sh(command, args, cwd, env = process.env) {
  // Windows 的 npm / corepack 是 cmd shim；参数由本脚本生成，不拼接外部输入。
  const shell = process.platform === 'win32' && ['npm', 'corepack', 'pnpm'].includes(command)
  const result = spawnSync(command, args, { cwd, env, stdio: 'pipe', encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell, timeout: 30 * 60_000 })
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
  must(sh('git', ['clone', '--shared', '--no-checkout', source, target], root), 'git clone')
  if (git(['cat-file', '-e', `${commit}^{commit}`], target).status !== 0) must(sh('git', ['fetch', '--no-tags', 'origin', commit], target), 'git fetch')
  must(sh('git', [...process.platform === 'win32' ? ['-c', 'core.symlinks=false'] : [], 'checkout', '--detach', commit], target), 'git checkout')
}

/** 市场插件：本机同级检出的指定分支（默认远端默认分支）最新提交。 */
function marketSource(entry) {
  const local = resolve(root, entry.local)
  if (!existsSync(join(local, '.git'))) throw new Error(`no local checkout at ${local}`)
  const branch = entry.branch ?? (() => {
    const head = git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], local)
    return head.status === 0 ? head.stdout.trim() : 'origin/main'
  })()
  const commit = must(sh('git', ['rev-parse', '--verify', `${branch}^{commit}`], local), `git rev-parse ${entry.id}`).stdout.trim()
  return { source: local, commit, origin: `${entry.local} (${branch})` }
}

export function buildPlan({ product, config, mode, only, kind }) {
  const plan = []
  for (const plugin of product.plugins.filter(item => item.officialBase === 'builtin')) {
    plan.push({ id: plugin.id, kind: 'builtin', source: join(root, plugin.path), commit: plugin.commit, package: plugin.package })
  }
  if (mode === 'contracts') for (const entry of config.market ?? []) plan.push({ id: entry.id, kind: 'market', entry, package: entry.package })
  return plan.filter(item => (only === undefined || only.has(item.id)) && (kind === undefined || item.kind === kind))
}

export function parseOptions(args) {
  const [mode, ...rest] = args
  if (!['contracts', 'cases', 'host-root'].includes(mode)) throw new Error('Usage: plugin-gate.mjs contracts|cases|host-root [--only id,...] [--kind builtin|market] [--plan]')
  const options = { mode, plan: false, only: undefined, kind: undefined }
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--plan') options.plan = true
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
  const plan = buildPlan({ product, config, mode: options.mode, only: options.only, kind: options.kind })
  if (options.plan) {
    console.log(JSON.stringify({ hostRoot: HOST_ROOT, mode: options.mode, plan: plan.map(({ id, kind, commit, entry }) => ({ id, kind, commit: commit ?? entry?.branch ?? 'default branch' })) }, undefined, 2))
    return
  }
  const host = buildHostRoot(stage)
  console.log(`plugin-gate: ${options.mode} on DSH ${host.version} (${HOST_ROOT})`)
  const generated = join(root, '.build', 'plugin-gate')
  mkdirSync(generated, { recursive: true })
  const runRoot = mkdtempSync(join(generated, `${options.mode}-`))
  const temporary = join(runRoot, 'tmp')
  mkdirSync(temporary)
  const results = []
  const report = () => writeFileSync(join(runRoot, 'report.json'), `${JSON.stringify({ mode: options.mode, hostRoot: HOST_ROOT, dsh: host.version, results }, undefined, 2)}\n`)
  for (const item of plan) {
    const result = { id: item.id, kind: item.kind, status: 'not-run' }
    results.push(result)
    try {
      const resolved = item.kind === 'market' ? marketSource(item.entry) : { source: item.source, commit: item.commit, origin: item.source }
      Object.assign(result, { commit: resolved.commit, origin: resolved.origin })
      const directory = join(runRoot, item.kind, item.id)
      snapshot(resolved.source, resolved.commit, directory)
      const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
      if (manifest.name !== item.package) throw new Error(`package name ${manifest.name} differs from ${item.package}`)
      const script = options.mode === 'contracts' ? (manifest.scripts?.['check:host'] ? 'check:host' : undefined) : testScript(manifest)
      if (script === undefined) {
        const reason = config.exempt?.[options.mode]?.[item.id]
        if (!reason) throw new Error(`no ${options.mode === 'contracts' ? 'check:host' : 'test:cases / test'} script and not exempt (build/pipeline/plugin-gate.json)`)
        Object.assign(result, { status: 'exempt', reason })
        report()
        continue
      }
      console.log(`\n==> ${item.id} (${item.kind}) ${resolved.commit.slice(0, 7)}: npm run ${script}`)
      const env = withGitBash({
        ...process.env, COREPACK_ENABLE_PROJECT_SPEC: '0', TEMP: temporary, TMP: temporary, TMPDIR: temporary,
        // 插件的 test:cases 读 TOKENS_HOST_ROOT，check:host 读 DSH_HOST_ROOT；同一个宿主根。
        DSH_HOST_ROOT: HOST_ROOT, TOKENS_HOST_ROOT: HOST_ROOT,
        TOKENS_HARNESS_ROOT: stage, DSH_RUNTIME_ROOT: join(stage, 'apps', 'cli'),
      })
      const [command, installArgs] = installCommand(directory, manifest)
      must(sh(command, installArgs, directory, env), `${item.id} install`)
      const run = sh('npm', ['run', script], directory, env)
      process.stdout.write(run.stdout ?? '')
      process.stderr.write(run.stderr ?? '')
      result.summary = summarize(run.output)
      if (run.error || run.status !== 0) throw new Error(`${script} exited ${run.status ?? run.error?.code}${outputTail(run.output, 20)}`)
      result.status = 'passed'
    } catch (error) {
      result.status = 'failed'
      result.error = error.message
    }
    report()
  }
  const failed = results.filter(item => item.status === 'failed')
  console.log(`\nplugin-gate ${options.mode}: ${results.length} plugins, ${results.filter(r => r.status === 'passed').length} passed, `
    + `${results.filter(r => r.status === 'exempt').length} exempt, ${failed.length} failed. Report: ${join(runRoot, 'report.json')}`)
  for (const item of results) console.log(`  ${item.id}: ${item.status}${item.error ? ` — ${item.error.split('\n')[0]}` : ''}`)
  if (failed.length > 0) throw new Error(`plugin gate (${options.mode}) failed: ${failed.map(item => item.id).join(', ')}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exit(1) })
}
