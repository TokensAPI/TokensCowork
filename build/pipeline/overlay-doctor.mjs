/* ====================================================================
 * 覆盖清单与升级体检（yarn product:overlays）
 *
 *   yarn product:overlays [模块]          列出覆盖：阶段、目标文件、原因、删除条件、验证证据
 *   yarn product:overlays [模块] --check  校验登记完整性，并报告固定输入（pin）变化；CI 使用
 *   yarn product:overlays --file <路径>   反查哪些覆盖修改了这个 staging 文件、按什么顺序
 *   yarn product:overlays --doctor        在临时 staging 中逐条执行覆盖，判定可删 / 要改，
 *                                         并列出 pin 变化后被覆盖文件的上游改动
 *   yarn product:overlays --upstream-diff desktop=<提交> [dsh=<提交>] [plugin:<id>=<提交>] [--all-hunks]
 *                                         不改 pin，对候选上游提交逐条试跑源码覆盖，并列出
 *                                         被覆盖文件的上游改动片段，标出落在覆盖改动处附近的
 *
 * 覆盖登记在 modules/<模块>/overlays.mjs；pin 基线与验证证据在同目录 review.json；
 * 需求编号在 modules/requirements.json；docs/upstream-differences.html 由 upstream-differences.mjs
 * 从这些与 modules/config-differences.json、modules/plugin-workarounds.json 生成。
 * ==================================================================== */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { modules, phases, runOverlays } from './overlay-engine.mjs'
import { overlayTargets, targetLocation, validateRegistry } from './overlay-registry.mjs'
import { productStage } from './paths.mjs'

const root = resolve(import.meta.dirname, '..', '..')

/* ----------------------------- 固定输入 ----------------------------- */

const pin = plugin => plugin ? { commit: plugin.commit, version: plugin.version, artifact: plugin.artifact?.sha256 ?? null } : null

/** 当前 product.json 的固定输入，与 review.json 的 baseline 同结构。 */
export function currentPins(product) {
  return {
    desktop: product.desktop.commit,
    dsh: { commit: product.desktop.deepseekHarnessCommit, version: product.desktop.runtimeVersion },
    plugins: Object.fromEntries(product.plugins.map(plugin => [plugin.id, pin(plugin)])),
  }
}

/** 覆盖的哪些固定输入相对基线变了；market-server / product 没有独立 pin。 */
export function pinChanges(overlay, baseline, current) {
  const changed = []
  for (const input of overlay.upstream) {
    if (input === 'desktop' && baseline.desktop !== current.desktop) changed.push(input)
    if (input === 'dsh' && JSON.stringify(baseline.dsh) !== JSON.stringify(current.dsh)) changed.push(input)
    if (input.startsWith('plugin:')) {
      const id = input.slice('plugin:'.length)
      if (JSON.stringify(baseline.plugins?.[id] ?? null) !== JSON.stringify(current.plugins[id] ?? null)) changed.push(input)
    }
  }
  return changed
}

export { loadRequirements, loadReviews, overlayTargets, targetLocation, validateRegistry } from './overlay-registry.mjs'

/* ----------------------------- 上游改动 ----------------------------- */

/** staging 路径 → 上游仓库与仓库内路径；已安装依赖与产物插件返回 undefined。 */
function upstreamLocation(path, product) {
  const location = targetLocation(path, product)
  return location.repo === undefined ? undefined : location
}

function upstreamDiff(repo, from, to, files) {
  if (!from || !to || from === to) return ''
  const result = spawnSync('git', ['-C', resolve(root, repo), 'diff', '--stat', `${from}..${to}`, '--', ...files], { encoding: 'utf8', windowsHide: true })
  return result.status === 0 ? result.stdout.trim() : `（无法比较 ${from.slice(0, 10)}..${to.slice(0, 10)}：${result.stderr.trim().split('\n')[0]}）`
}

/* ----------------------------- 输出 ----------------------------- */

const marks = {
  changed: '✔ 生效',
  unchanged: '○ 无变化——上游可能已修复，候选删除',
  fallback: '◌ 读取已装配副本，可能已加工，无法判定',
  failed: '✖ 失败——锚点或上游结构变了，需要修改',
  skipped: '– 未启用（条件不满足）',
  unchecked: '· 未体检（生成型步骤，需完整构建验证）',
}

function evidenceFor(review, id) {
  return review.evidence.filter(item => item.overlays.includes(id)).map(item => item.verified)
}

function printOverlay(overlay, { product, reviews, current }) {
  const review = reviews[overlay.module]
  const changed = pinChanges(overlay, review.baseline, current)
  const unpinned = overlay.upstream.filter(input => ['market-server', 'product'].includes(input))
  const status = changed.length ? `需复查：${changed.join(', ')} 已变化`
    : unpinned.length === overlay.upstream.length ? '无独立 pin' : 'pin 与基线一致'
  console.log(`\n${overlay.id}  [${overlay.phase} · ${overlay.kind}]  ${status}`)
  console.log(`  目标: ${overlayTargets(overlay, product).join(', ')}`)
  console.log(`  改动: ${overlay.changes}`)
  console.log(`  需求: ${overlay.requirements.join(' ')}`)
  console.log(`  原因: ${overlay.why}`)
  console.log(`  删除: ${overlay.retireWhen}`)
  for (const text of evidenceFor(review, overlay.id)) console.log(`  验证: ${text}`)
  return changed
}

async function doctor({ product, overlays, fallbackName }) {
  const stageName = 'desktop-overlay-doctor'
  const stage = resolve(root, '.build', stageName)
  const report = resolve(root, '.build', `${stageName}.json`)
  // 每次从空目录开始，避免上一轮写入的已安装文件被当成未加工的输入。
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(resolve(root, '.build'), { recursive: true })
  console.log(`==> 在 .build/${stageName} 中复制上游并执行 prepare / assemble 覆盖`)
  const prepared = spawnSync(process.execPath, [resolve(import.meta.dirname, 'staging-prepare.mjs')], {
    cwd: root, stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, PRODUCT_STAGE_NAME: stageName, PRODUCT_OVERLAY_AUDIT: report },
  })
  if (prepared.status !== 0) throw new Error('体检装配失败：先运行 yarn product:prepare 所需的插件产物获取')
  const results = JSON.parse(readFileSync(report, 'utf8'))
  const fallback = resolve(root, '.build', fallbackName)
  console.log(`==> installed / plugins / configure 覆盖：缺少的已安装文件从 .build/${fallbackName} 读取`)
  for (const phase of phases.filter(item => !['prepare', 'assemble'].includes(item))) {
    results.push(...await runOverlays(phase, {
      stage, product, overlays, audit: true, fallback, options: { packagingTarget: 'default' },
    }))
  }
  const byStatus = result => result.status === 'unchanged' && result.fromFallback ? 'fallback' : result.status
  for (const status of Object.keys(marks)) {
    const items = results.filter(result => byStatus(result) === status)
    if (!items.length) continue
    console.log(`\n${marks[status]}（${items.length}）`)
    if (status === 'changed') {
      console.log(`  ${items.map(item => item.id).join('、')}`)
      continue
    }
    for (const item of items) console.log(`  ${item.id.padEnd(36)} ${item.error ?? (item.files ?? []).join(', ')}`)
  }
  return results
}

/* ----------------------------- 命令行 ----------------------------- */

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const flag = name => args.includes(name)
  const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined }
  const selected = args.find(arg => modules.includes(arg))
  const product = JSON.parse(readFileSync(resolve(root, 'product.json'), 'utf8'))
  const current = currentPins(product)
  const { overlays, checks, reviews } = await validateRegistry()
  const scoped = overlays.filter(overlay => !selected || overlay.module === selected)

  if (option('--file') !== undefined) {
    const query = option('--file').replaceAll('\\', '/')
    for (const phase of phases) {
      for (const overlay of scoped.filter(item => item.phase === phase)) {
        const hits = overlayTargets(overlay, product).filter(path => path.includes(query))
        if (hits.length) console.log(`${phase.padEnd(10)} ${overlay.id.padEnd(36)} ${hits.join(', ')}`)
      }
    }
  } else if (flag('--upstream-diff')) {
    const { parseCandidates, printUpstreamDiff } = await import('./overlay-upstream-diff.mjs')
    const { loadDifferenceEntries } = await import('./upstream-differences.mjs')
    const start = args.indexOf('--upstream-diff') + 1
    const values = args.slice(start).filter(arg => !arg.startsWith('--') && !modules.includes(arg))
    const report = await printUpstreamDiff({
      product, overlays: scoped, candidates: parseCandidates(values), allHunks: flag('--all-hunks'),
      differences: selected ? [] : loadDifferenceEntries(),
    })
    if (report.some(item => item.status === 'failed')) process.exitCode = 1
  } else if (flag('--doctor')) {
    const results = await doctor({ product, overlays, fallbackName: option('--fallback') ?? productStage(root).split(/[\\/]/u).pop() })
    const changed = scoped.filter(overlay => pinChanges(overlay, reviews[overlay.module].baseline, current).length)
    if (changed.length) console.log('\n△ 固定输入已变化——以下被覆盖文件在基线与当前 pin 之间的上游改动：')
    for (const overlay of changed) {
      const baseline = reviews[overlay.module].baseline
      const groups = new Map()
      for (const path of overlayTargets(overlay, product)) {
        const location = upstreamLocation(path, product)
        if (!location || !overlay.upstream.includes(location.input)) continue
        groups.set(location.repo, { ...location, files: [...(groups.get(location.repo)?.files ?? []), location.file] })
      }
      for (const { repo, files, input } of groups.values()) {
        const id = input.slice('plugin:'.length)
        const [from, to] = input === 'desktop' ? [baseline.desktop, current.desktop]
          : input === 'dsh' ? [baseline.dsh?.commit, current.dsh.commit]
            : [baseline.plugins?.[id]?.commit, current.plugins[id]?.commit]
        const diff = upstreamDiff(repo, from, to, files)
        console.log(`\n  ${overlay.id}（${repo}：${files.join(', ')}）`)
        console.log(diff
          ? diff.split('\n').map(line => `    ${line}`).join('\n')
          : '    被覆盖文件在两次 pin 之间没有改动；仍需确认覆盖的前提（如插件行为）未变')
      }
      if (overlay.upstream.includes('dsh') && pinChanges(overlay, baseline, current).includes('dsh')) {
        console.log(`\n  ${overlay.id}：DSH ${baseline.dsh?.version ?? '无基线'} → ${current.dsh.version}，已安装文件以上面的执行结果为准`)
      }
    }
    console.log('\n复查完成后：删掉 ○ 的覆盖、修改 ✖ 的覆盖，运行 yarn test:build，再把对应模块 review.json 的 baseline 更新为当前 pin 并补充验证证据。')
    if (results.some(result => result.status === 'failed')) process.exitCode = 1
  } else {
    let changed = 0
    for (const phase of phases) {
      const items = scoped.filter(overlay => overlay.phase === phase)
      if (items.length) console.log(`\n========== ${phase} ==========`)
      for (const overlay of items) if (printOverlay(overlay, { product, reviews, current }).length) changed++
    }
    console.log('\n========== 检查脚本（不修改 staging） ==========')
    for (const check of checks.filter(item => !selected || item.module === selected)) {
      console.log(`  ${check.module}/${check.file}  ${check.runBy}`)
    }
    console.log(`\n${scoped.length} 条覆盖；${changed} 条的固定输入相对基线有变化。用 --doctor 在临时 staging 中实际执行并判定。`)
    if (flag('--check') && changed) process.exitCode = 1
    if (flag('--check')) {
      const { checkDifferences, docsPath, staleWorkarounds, workaroundsPath } = await import('./upstream-differences.mjs')
      const stale = await checkDifferences()
      if (stale) {
        console.error(`\n✖ ${stale}`)
        process.exitCode = 1
      } else console.log(`${docsPath} 与差异登记一致。`)
      const unchecked = await staleWorkarounds()
      for (const item of unchecked) console.error(`✖ ${item.id}：核对于插件 ${item.checkedVersion}，当前 pin 为 ${item.version}——复查后更新 ${workaroundsPath} 的 checkedVersion`)
      if (unchecked.length) process.exitCode = 1
    }
  }
}
