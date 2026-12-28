#!/usr/bin/env node
/* ====================================================================
 * scripts/dev-desktop.ps1 的辅助：判断 staging 要不要重新装配 / 构建，记录本次装配的输入指纹，同步市场包源码。不启动应用。
 *
 *   node build/pipeline/dev-desktop.mjs status                     JSON：staging 状态、是否需要装配 / 构建
 *   node build/pipeline/dev-desktop.mjs stamp                      装配 + 构建成功后记录输入指纹
 *   node build/pipeline/dev-desktop.mjs sync-market                只把市场包源码同步进 staging（只改了市场时，不重新装配）
 * ==================================================================== */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { PRODUCT_PACKAGES, readProduct, root, stageDir } from './paths.mjs'

/** 指纹记录放在 staging 旁边：stage 会 git clean 整个 staging。 */
export const stampPath = (stage = stageDir()) => `${stage}.dev-stamp.json`

/** 市场包源码里不进 staging 的目录（依赖与构建产物）。 */
const MARKET_SKIP = new Set(['node_modules', 'lib', '.turbo'])

/** 市场包源码目录（相对仓库根，正斜杠）。 */
const marketSource = (product = readProduct()) => product.officialBase.market.source.replaceAll('\\', '/').replace(/\/+$/u, '')

/**
 * 输入分两类：market = 市场包源码（package.json 除外：依赖变了要重新安装，算 core）；core = 其余全部。
 * 只有 market 变化时开发脚本只同步源码、重建市场包，不重新装配整个 staging。
 */
export function inputScope(file, base = root, product = readProduct()) {
  const path = relative(base, file).replaceAll('\\', '/')
  const market = marketSource(product)
  return path.startsWith(`${market}/`) && path !== `${market}/package.json` ? 'market' : 'core'
}

/** 决定 staging 内容的输入：product.json、覆盖与流水线（不含用例与说明）、市场包源码。 */
export function fingerprintInputs(base = root) {
  const files = [resolve(base, 'product.json')]
  const walk = (dir, skip) => {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) { if (!skip.has(entry.name)) walk(path, skip) }
      else if (!/\.test\.mjs$|\.md$/u.test(entry.name)) files.push(path)
    }
  }
  walk(resolve(base, 'build/modules'), new Set())
  walk(resolve(base, 'build/pipeline'), new Set())
  walk(resolve(base, 'packages'), new Set(['node_modules', 'lib', '.turbo']))
  // 只排除明确不参与运行时装配的输入。覆盖引用的 assets（含装配用例）仍须同步。
  return files.filter(path => {
    const name = relative(base, path).replaceAll('\\', '/')
    if (/^build\/modules\/(desktop-capabilities|differences-by-feature|requirements)\.json$/u.test(name)) return false
    if (name === 'build/pipeline/plugin-gate.json') return true
    if (/^build\/pipeline\/(market-entry-contract|connect-workspace-fixture|dev-desktop|desktop-capabilities|upstream-differences(-html)?|plugin-gate|[\w-]+-contract-fixture|web-smoke|update-feed-e2e)\.(mjs|json)$/u.test(name)) return false
    return !/^packages\/dsh-market\/((tests|docs)\/|vitest\.config\.ts$|tsconfig\.tests\.json$)/u.test(name)
  }).sort()
}

/** scope：all（默认）/ core / market，见 inputScope。 */
export function fingerprint(base = root, scope = 'all', product = readProduct()) {
  const hash = createHash('sha256')
  for (const path of fingerprintInputs(base)) {
    if (scope !== 'all' && inputScope(path, base, product) !== scope) continue
    hash.update(relative(base, path).replaceAll('\\', '/'))
    hash.update('\0')
    if (relative(base, path).replaceAll('\\', '/') === 'build/pipeline/plugin-gate.json') {
      // 运行时只装配已验证的兼容记录。测试清单和用例说明不影响已有客户端。
      const { verifiedHost, market } = JSON.parse(readFileSync(path, 'utf8'))
      hash.update(JSON.stringify([verifiedHost, market.filter(item => item.verified)
        .map(item => [item.package, item.commit, item.verified])]))
    } else {
      hash.update(readFileSync(path))
    }
    hash.update('\0')
  }
  return hash.digest('hex')
}

/** 开发启动必需的构建产物（官方 dev.ts 启动前也检查前两项）。 */
export function requiredOutputs(stage = stageDir(), product = readProduct()) {
  return [
    join(stage, 'apps/desktop/lib/main.js'),
    join(stage, 'apps/desktop-host/lib/index.js'),
    join(stage, PRODUCT_PACKAGES, product.officialBase.market.directory, 'lib/index.js'),
    join(stage, PRODUCT_PACKAGES, product.officialBase.market.directory, 'lib/client.js'),
  ]
}

function stageHead(stage) {
  try {
    return execFileSync('git', ['-C', stage, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return undefined
  }
}

function readStamp(stage) {
  try { return JSON.parse(readFileSync(stampPath(stage), 'utf8')) } catch { return undefined }
}

/** staging 是否要重新装配、安装、构建；只读。 */
export function status({ stage = stageDir(), product = readProduct(), base = root } = {}) {
  const exists = existsSync(join(stage, '.git'))
  const head = exists ? stageHead(stage) : undefined
  const stamp = readStamp(stage)
  const current = fingerprint(base, 'all', product)
  const core = fingerprint(base, 'core', product)
  const market = fingerprint(base, 'market', product)
  const missing = requiredOutputs(stage, product).filter(path => !existsSync(path))
  const marketDir = join(stage, PRODUCT_PACKAGES, product.officialBase.market.directory) + sep
  const onlyMarketMissing = missing.length > 0 && missing.every(path => path.startsWith(marketDir))
  const reasons = []
  let marketOnly = false
  if (!exists) reasons.push('staging 不存在')
  else if (head !== product.harness.commit) reasons.push(`staging 不在固定提交（${head?.slice(0, 10) ?? '未知'} ≠ ${product.harness.commit.slice(0, 10)}）`)
  if (exists && stamp === undefined) reasons.push('没有开发装配记录（可能由 check / package 装配，或上次装配未完成）')
  else if (stamp !== undefined && stamp.fingerprint !== current) {
    // 旧记录没有分类指纹：按整体变化处理。
    if (stamp.core !== undefined && stamp.core === core && stamp.market !== market) marketOnly = true
    else reasons.push('product.json / 覆盖 / 流水线 / 市场包源码已变化')
  }
  return {
    stage,
    exists,
    head,
    pin: product.harness.commit,
    needsStage: reasons.length > 0,
    reasons,
    // 只有市场包源码变了：同步源码 + 重建市场包即可（约半分钟），不必重新装配；needsStage 为真时以装配为准。
    needsMarket: marketOnly,
    needsInstall: !existsSync(join(stage, 'node_modules')) || !existsSync(join(stage, 'apps/desktop/node_modules')),
    missingOutputs: missing,
    onlyMarketMissing,
    needsBuild: missing.length > 0 && !onlyMarketMissing,
    fingerprint: current,
    stampedAt: stamp?.stampedAt,
  }
}

export function stamp({ stage = stageDir(), base = root, product = readProduct(), now = () => new Date() } = {}) {
  const value = {
    fingerprint: fingerprint(base, 'all', product),
    core: fingerprint(base, 'core', product),
    market: fingerprint(base, 'market', product),
    stampedAt: now().toISOString(),
  }
  writeFileSync(stampPath(stage), `${JSON.stringify(value, undefined, 2)}\n`)
  return value
}

/**
 * 把市场包源码同步进 staging（与覆盖 market.* 的 copy 同一目标），跳过依赖与构建产物；
 * 先删目标里的同名条目，源码里删掉的文件不会留在 staging。
 */
export function syncMarket({ stage = stageDir(), base = root, product = readProduct() } = {}) {
  const source = resolve(base, marketSource(product))
  const target = join(stage, PRODUCT_PACKAGES, product.officialBase.market.directory)
  if (!existsSync(target)) throw new Error(`${target} 不存在：staging 还没装配过`)
  const copied = []
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (MARKET_SKIP.has(entry.name)) continue
    rmSync(join(target, entry.name), { recursive: true, force: true })
    cpSync(join(source, entry.name), join(target, entry.name), { recursive: true })
    copied.push(entry.name)
  }
  return { target, copied }
}

/** JSON with every non-ASCII character escaped as \uXXXX. */
export const asciiJson = value => JSON.stringify(value)
  .replace(/[\u007f-￿]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)

async function main() {
  const { positionals } = parseArgs({ allowPositionals: true })
  const [command] = positionals
  let result
  if (command === 'status') result = status()
  else if (command === 'stamp') result = stamp()
  else if (command === 'sync-market') result = syncMarket()
  else throw new Error('usage: dev-desktop.mjs status | stamp | sync-market')
  // Windows PowerShell 5.1 decodes native output with the console code page (GBK on Chinese Windows), which mangles
  // UTF-8 text and breaks ConvertFrom-Json; ASCII-only JSON reads the same under any code page.
  process.stdout.write(`${asciiJson(result)}\n`)
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try {
    await main()
  } catch (error) {
    console.error(`dev-desktop: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
