#!/usr/bin/env node
/* ====================================================================
 * TokensCowork 构建入口（官方 DeepSeek Harness 桌面端底座）
 *
 *   node build/build.mjs plan                 打印步骤，不做任何事
 *   node build/build.mjs stage                重置 staging 并执行全部产品覆盖 + 产品锁文件
 *   node build/build.mjs doctor               升级体检：逐条执行覆盖，列出 生效 / 无变化 / 失败
 *   node build/build.mjs refresh-lock         重新生成 build/pipeline/product-lock.patch
 *   node build/build.mjs check                stage + 安装 + 上游构建 + 市场检查 + 产品用例（不打包）
 *   node build/build.mjs market               stage + 安装 + 上游构建 + 市场包 @tokensapi/dsh-market 的类型检查、构建与用例
 *   node build/build.mjs package --target win-x64|mac-arm64|mac-x64 [--build-version v] [--unsigned]
 *                                             stage + 安装 + 官方打包脚本 + 安装包核对
 *
 * staging 默认 .build/official（TOKENSCOWORK_STAGE 可改）；安装包与核对报告收在
 * .build/artifacts/<target>/。一次只跑一个大构建。
 * ==================================================================== */
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { writePackageEnvironment } from './pipeline/package-env.mjs'
import { prepareMacCuaHelper } from './pipeline/mac-cua-helper.mjs'
import { verifyStagedBuiltins } from './pipeline/builtin-compatibility.mjs'
import { verifyPackage } from './pipeline/packaged-verify.mjs'
import { readProduct, root, stageDir } from './pipeline/paths.mjs'
import { prepareStage, refreshLockPatch } from './pipeline/stage.mjs'

const TARGETS = {
  'win-x64': { platform: 'win32', script: 'package:desktop:win:x64' },
  'mac-arm64': { platform: 'darwin', script: 'package:desktop:mac:arm64' },
  'mac-x64': { platform: 'darwin', script: 'package:desktop:mac:x64' },
}

/** 覆盖复制进 staging、随 check 运行的产品用例（输出上限、系统代理、删除会话、市场重启通道、更新源、浏览器登录通道、压缩摘要闸门）。 */
const PRODUCT_SPECS = [
  'packages/llm/llm-pi-ai/tests/tokenscowork-output-limit.spec.ts',
  'packages/util/http-proxy/tests/tokenscowork-system-proxy.spec.ts',
  'packages/session/session-persistence-jsonl/tests/tokenscowork-session-delete.spec.ts',
  'packages/workspace/workspace/tests/deletion.spec.ts',
  'packages/session-search/session-search-sqlite/tests/tokenscowork-partial.spec.ts',
  'packages/llm/auxiliary-model/tests/tokenscowork-auxiliary.spec.ts',
  'packages/client/ui-sidebar-right/tests/tokenscowork-sidebar.client.spec.ts',
  'apps/desktop/tests/tokenscowork-restart.spec.ts',
  'apps/desktop/tests/tokenscowork-update-feed.spec.ts',
  'apps/desktop/tests/tokenscowork-open-external.spec.ts',
  'apps/desktop/tests/tokenscowork-update-prompt.spec.ts',
  'packages/compaction/compaction-basic/tests/tokenscowork-summary-gate.spec.ts',
]

const PLAN = [
  'stage      git worktree of deepseek-harness at product.json harness.commit → .build/official (reset each run)',
  'overlays   build/modules/{platform,product,brand,builtins,migration,runtime,session,market,updates,plugins}/overlays.mjs, anchors fail loudly',
  'lock       git apply build/pipeline/product-lock.patch onto the pinned pnpm-lock.yaml',
  'install    pnpm install --frozen-lockfile',
  'check      pnpm run build --profile local; market typecheck + build + specs; product specs (vitest)',
  'market     the same up to the market: packages/dsh-market typecheck + build + specs on the pinned DSH',
  'package    write apps/desktop/.env.<platform>; pnpm run package:desktop:<target> --build-version <product version>',
  'verify     build/pipeline/packaged-verify.mjs on the artifacts; copy installers, blockmaps, zips, feeds + SHA256SUMS',
]

function run(command, args, options = {}) {
  console.log(`\n$ ${command} ${args.join(' ')}`)
  const result = spawnSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} exited with ${result.status}`)
}

async function stage(options = {}) {
  const results = await prepareStage(options)
  const counts = results.reduce((acc, item) => ({ ...acc, [item.status]: (acc[item.status] ?? 0) + 1 }), {})
  console.log(`stage ${stageDir()}: ${results.length} overlays ${JSON.stringify(counts)}`)
  return results
}

/** 市场包（packages/dsh-market，staging 里在产品工作区）的类型检查、构建与用例；用例逐个文件跑，省内存。 */
function marketChecks(stageRoot, product) {
  const dir = `tokenscowork/packages/${product.officialBase.market.directory}`
  run('pnpm', ['--dir', dir, 'run', 'typecheck'], { cwd: stageRoot })
  run('pnpm', ['--dir', dir, 'run', 'build'], { cwd: stageRoot })
  run('pnpm', ['exec', 'vitest', 'run', '--root', dir, '--no-file-parallelism'], { cwd: stageRoot })
}

// CI=true: the upstream postinstall would install lefthook git hooks into the staging worktree.
function install(cwd, product) {
  run('pnpm', ['install', '--frozen-lockfile'], { cwd, env: { ...process.env, CI: 'true' } })
  verifyStagedBuiltins(cwd, product)
}

/**
 * Windows：官方打包脚本用 `tar -xOzf C:\...` 读 tarball。Git 自带的 GNU tar 排在 PATH 前面时会把
 * 「C:」当成远程主机而失败；把系统的 bsdtar 单独放进一个目录排到最前，不动 PATH 里其他工具的顺序。
 */
function packagingEnvironment(platform) {
  if (platform !== 'win32') return process.env
  const first = resolve(root, '.build/bin-first')
  mkdirSync(first, { recursive: true })
  cpSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), join(first, 'tar.exe'))
  const key = Object.keys(process.env).find(name => name.toLowerCase() === 'path') ?? 'PATH'
  return { ...process.env, [key]: `${first};${process.env[key]}` }
}

function collectArtifacts({ stage: stageRoot, target, unsigned, version }) {
  const output = join(stageRoot, 'apps/desktop/.desktop-build/targets', target, unsigned ? 'unsigned-artifacts' : 'artifacts')
  const checks = verifyPackage({ output, target, version })
  for (const { name, ok, detail } of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
  const destination = resolve(root, '.build/artifacts', target)
  rmSync(destination, { recursive: true, force: true })
  mkdirSync(destination, { recursive: true })
  const kept = readdirSync(output).filter(name => statSync(join(output, name)).isFile()
    && /\.(?:exe|dmg|zip|blockmap|yml)$/u.test(name) && !name.startsWith('builder-'))
  const sums = []
  for (const name of kept) {
    cpSync(join(output, name), join(destination, name))
    sums.push(`${createHash('sha256').update(readFileSync(join(output, name))).digest('hex')}  ${name}`)
  }
  writeFileSync(join(destination, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`)
  writeFileSync(join(destination, 'packaged-verify.json'), `${JSON.stringify(checks, undefined, 2)}\n`)
  const failed = checks.filter(item => !item.ok)
  console.log(`\npackaged-verify: ${checks.length - failed.length}/${checks.length} passed; artifacts in ${destination}`)
  if (failed.length) throw new Error(`packaged-verify failed: ${failed.map(item => item.name).join('; ')}`)
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    target: { type: 'string' }, 'build-version': { type: 'string' }, unsigned: { type: 'boolean', default: false },
    // 只给开发脚本用：装配时保留各包编译产物，增量编译。
    'keep-build-cache': { type: 'boolean', default: false },
  } })
  const [command = 'plan'] = positionals
  const product = readProduct()
  const stageRoot = stageDir()
  switch (command) {
    case 'plan':
      console.log(`TokensCowork ${product.product.version} on ${product.harness.tag} (${product.harness.commit.slice(0, 10)})\n`)
      for (const line of PLAN) console.log(`  ${line}`)
      return
    case 'stage':
      await stage({ keepBuildCache: values['keep-build-cache'] })
      return
    case 'doctor': {
      // 体检用独立 staging，不重置已构建的 .build/official。
      const results = await prepareStage({ audit: true, lock: false, stage: `${stageRoot}-doctor` })
      const mark = { changed: '✔ 生效', unchanged: '○ 无变化', failed: '✖ 失败', skipped: '· 跳过' }
      for (const result of results) console.log(`${(mark[result.status] ?? result.status).padEnd(6)} ${result.id}${result.error ? `\n        ${result.error}` : ''}`)
      process.exitCode = results.some(result => result.status === 'failed') ? 1 : 0
      return
    }
    case 'refresh-lock': {
      const { bytes, lines } = await refreshLockPatch()
      console.log(`product-lock.patch: ${lines} lines, ${bytes} bytes`)
      return
    }
    case 'market':
      await stage()
      install(stageRoot, product)
      run('pnpm', ['run', 'build', '--profile', 'local'], { cwd: stageRoot })
      marketChecks(stageRoot, product)
      return
    case 'check':
      await stage()
      install(stageRoot, product)
      // Avoid overlapping the two memory-intensive aggregate typechecks on Actions.
      run('pnpm', ['run', 'build', '--profile', 'local', ...(process.env.GITHUB_ACTIONS === 'true' ? ['--serial'] : [])], { cwd: stageRoot })
      marketChecks(stageRoot, product)
      // Keep desktop integration tests isolated. Windows DNS on the DIRECT proxy
      // probe can take longer than Vitest's default five-second test timeout.
      run('pnpm', ['exec', 'vitest', 'run', '--no-file-parallelism', '--testTimeout=30000', 'apps/desktop/tests/builtin-plugins.spec.ts',
        'packages/boot/app-boot/tests/tokenscowork-builtin-override.spec.ts',
        ...PRODUCT_SPECS], { cwd: stageRoot })
      return
    case 'package': {
      const target = TARGETS[values.target]
      if (target === undefined) throw new Error(`--target must be one of ${Object.keys(TARGETS).join(', ')}`)
      if (target.platform !== process.platform) throw new Error(`${values.target} packages on ${target.platform} only`)
      const version = values['build-version'] ?? product.product.version
      await stage()
      install(stageRoot, product)
      const env = writePackageEnvironment({ product, stage: stageRoot, platform: target.platform })
      const unsigned = values.unsigned || env.signing === 'unsigned'
      try {
        prepareMacCuaHelper({ stage: stageRoot, target: values.target, unsigned, run })
        run('pnpm', ['run', target.script, '--build-version', version, ...unsigned ? ['--unsigned'] : []],
          { cwd: stageRoot, env: packagingEnvironment(target.platform) })
      } finally {
        env.cleanup()
      }
      collectArtifacts({ stage: stageRoot, target: values.target, unsigned, version })
      return
    }
    default:
      throw new Error(`unknown command ${command}; run node build/build.mjs plan`)
  }
}

await main()
