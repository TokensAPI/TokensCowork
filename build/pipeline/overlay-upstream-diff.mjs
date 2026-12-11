/* ====================================================================
 * 候选上游提交的覆盖预检（yarn product:overlays --upstream-diff …）
 *
 * 不改 product.json、不装配：把被覆盖文件在「当前 pin」与「候选提交」两个版本
 * 取进临时目录，逐条执行源码覆盖，输出：
 *   1. 候选提交上每条覆盖的结果：✔ 仍生效 / ○ 无变化（上游可能已实现）/ ✖ 锚点失配
 *   2. 每个被覆盖文件的上游 diff 片段：落在覆盖改动处附近的片段标 ⚠ 并完整列出，
 *      这是覆盖可能盖住上游新功能、或上游已经实现同一行为的地方
 * installed 阶段改的是已编译 npm 包，这里没有可试跑的源码：DSH 包只列包源码目录的
 * 改动统计，第三方包给出 npm diff 命令；以安装后的 --doctor 为准。
 *   3. 与该输入相关的配置差异与插件绕行（不能试跑）：登记的上游依据文件（watch）或
 *      插件文件在两次提交之间有改动时标 △
 * 每一项都给出 docs/upstream-differences.html 里对应条目的链接。
 * ==================================================================== */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { phases, runOverlays } from './overlay-engine.mjs'
import { overlayTargets, targetLocation } from './overlay-registry.mjs'
import { entryLink, watchPath } from './upstream-differences.mjs'

const root = resolve(import.meta.dirname, '..', '..')

/** 片段离覆盖改动处多少行以内算“附近”。 */
export const NEAR_LINES = 5

/** desktop=<提交> / dsh=<提交> / plugin:<id>=<提交>；只写提交时视为 desktop。 */
export function parseCandidates(values) {
  const candidates = {}
  for (const value of values) {
    const match = /^(?:(desktop|dsh|plugin:[a-z0-9-]+)=)?([^=\s]+)$/u.exec(value)
    if (!match) throw new Error(`无法识别 ${value}：用 desktop=<提交>、dsh=<提交> 或 plugin:<id>=<提交>`)
    candidates[match[1] ?? 'desktop'] = match[2]
  }
  if (!Object.keys(candidates).length) throw new Error('--upstream-diff 需要候选提交，如 desktop=<提交>')
  return candidates
}

/* ----------------------------- git ----------------------------- */

function git(repo, args, { encoding = 'utf8' } = {}) {
  const result = spawnSync('git', ['-C', repo, ...args], { encoding, windowsHide: true, maxBuffer: 512 * 1024 * 1024 })
  return { ok: result.status === 0, stdout: result.stdout, stderr: String(result.stderr ?? '').trim() }
}

function resolveCommit(repo, rev) {
  const result = git(repo, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])
  return result.ok ? result.stdout.trim() : undefined
}

/** 按提交读文件，带缓存；不存在为 undefined。 */
function revisionReader(repo, rev) {
  const cache = new Map()
  return file => {
    if (!cache.has(file)) {
      const result = git(repo, ['show', `${rev}:${file}`], { encoding: 'buffer' })
      cache.set(file, result.ok ? result.stdout : undefined)
    }
    return cache.get(file)
  }
}

/** 与 createStageFiles 同形的只读文件集，供动态目标（files 为函数）解析路径。 */
function revisionStageFiles(read, toFile) {
  const content = path => { const file = toFile(path); return file === undefined ? undefined : read(file) }
  return {
    has: path => content(path) !== undefined,
    read(path, spec = {}) {
      const buffer = content(path)
      if (buffer === undefined) {
        if (spec.optional) return undefined
        throw new Error(`目标文件不存在：${path}`)
      }
      let text = buffer.toString('utf8')
      if (spec.read) text = spec.read(text)
      return spec.json ? JSON.parse(text) : text
    },
  }
}

/** 两段文本的差异在旧文本中的行区间（1 起，闭区间）。 */
export function changedRanges(before, after) {
  if (before === after) return []
  const directory = mkdtempSync(resolve(tmpdir(), 'overlay-ranges-'))
  try {
    writeFileSync(resolve(directory, 'a'), before ?? '')
    writeFileSync(resolve(directory, 'b'), after ?? '')
    const result = git(directory, ['diff', '--no-index', '--no-color', '-U0', '--', 'a', 'b'])
    return parseHunks(result.stdout).map(hunk => hunk.old)
  } finally { rmSync(directory, { recursive: true, force: true }) }
}

/** 解析 unified diff 的片段：旧文件行区间、新增 / 删除行数与原文。 */
export function parseHunks(diff) {
  const hunks = []
  for (const line of String(diff ?? '').split(/\r?\n/u)) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line)
    if (header) {
      const start = Number(header[1])
      const count = header[2] === undefined ? 1 : Number(header[2])
      // 纯插入（count 0）落在第 start 行之后，按该行计。
      hunks.push({ header: line, old: [Math.max(start, 1), Math.max(start + count - 1, start, 1)], lines: [], added: 0, removed: 0 })
      continue
    }
    const hunk = hunks.at(-1)
    if (!hunk || line.startsWith('\\')) continue
    hunk.lines.push(line)
    if (line.startsWith('+')) hunk.added++
    if (line.startsWith('-')) hunk.removed++
  }
  return hunks
}

const near = ([start, end], [from, to], margin) => start <= to + margin && end >= from - margin

/* ----------------------------- 试跑 ----------------------------- */

/** 在只含给定文件的临时 staging 中按阶段执行覆盖（审计模式，单条失败不中断）。 */
async function trial({ overlays, files, product }) {
  const stage = mkdtempSync(resolve(tmpdir(), 'overlay-upstream-'))
  try {
    for (const [path, content] of files) {
      if (content === undefined) continue
      mkdirSync(dirname(resolve(stage, path)), { recursive: true })
      writeFileSync(resolve(stage, path), content)
    }
    const results = []
    for (const phase of phases) {
      results.push(...await runOverlays(phase, { stage, product, overlays, audit: true, options: { packagingTarget: 'default' } }))
    }
    const after = new Map([...files.keys()].map(path => {
      const full = resolve(stage, path)
      return [path, existsSync(full) ? readFileSync(full, 'utf8') : undefined]
    }))
    return { results, after }
  } finally { rmSync(stage, { recursive: true, force: true }) }
}

/** 一个上游输入（desktop / dsh / plugin:<id>）对应的仓库与当前 pin。 */
function inputRepository(input, product, base) {
  if (input === 'desktop') return { repo: resolve(base, product.desktop.path), pin: product.desktop.commit }
  if (input === 'dsh') return { repo: resolve(base, product.desktop.path, 'deepseek-harness'), pin: product.desktop.deepseekHarnessCommit }
  const plugin = product.plugins.find(item => `plugin:${item.id}` === input)
  if (!plugin) throw new Error(`product.json 没有插件 ${input.slice('plugin:'.length)}`)
  if (plugin.artifact !== undefined) throw new Error(`${plugin.id} 以产物导入，没有源码可比较`)
  return { repo: resolve(base, plugin.path), pin: plugin.commit }
}

/**
 * 分析一个上游输入从当前 pin 到候选提交的变化。
 * @returns { files, results, wholeFile, untried, packages, from, to }；files 每项含上游片段与附近的覆盖。
 */
export async function analyzeInput({ input, candidate, product, overlays, base = root, from: fromOverride, repo: repoOverride }) {
  const located = repoOverride ? { repo: repoOverride, pin: fromOverride } : inputRepository(input, product, base)
  const { repo } = located
  const from = resolveCommit(repo, fromOverride ?? located.pin)
  const to = resolveCommit(repo, candidate)
  if (!from) throw new Error(`${repo} 中找不到当前 pin ${located.pin}`)
  if (!to) throw new Error(`${repo} 中找不到候选提交 ${candidate}：先 git -C ${repo} fetch origin ${candidate}`)
  const readFrom = revisionReader(repo, from)
  const readTo = revisionReader(repo, to)
  const toFile = path => {
    const location = targetLocation(path, product)
    return location.input === input && location.repo !== undefined ? location.file : undefined
  }

  const involved = []
  const packages = new Map()
  for (const overlay of overlays) {
    let targets
    try {
      targets = overlayTargets(overlay, product, base, revisionStageFiles(readFrom, toFile))
    } catch {
      // 动态目标读的是其他仓库的文件：退回按工作树解析。
      try {
        targets = overlayTargets(overlay, product, base)
      } catch (error) {
        if (overlay.upstream.includes(input)) involved.push({ overlay, targets: [], error: error.message })
        continue
      }
    }
    const mine = targets.filter(path => toFile(path) !== undefined)
    for (const path of targets) {
      const location = targetLocation(path, product)
      // 第三方包的版本随 Desktop 锁文件走，归到 desktop。
      if (location.kind === 'package' && (location.input === input || (input === 'desktop' && location.input === 'package'))) {
        packages.set(location.package, [...new Set([...(packages.get(location.package) ?? []), overlay.id])])
      }
    }
    if (mine.length) involved.push({ overlay, targets, mine })
  }

  const runnable = involved.filter(item => item.mine && item.overlay.apply !== undefined && item.mine.length === item.targets.length)
  const wholeFile = involved.filter(item => item.mine && item.overlay.copy !== undefined)
    .flatMap(item => item.mine.map(path => ({ path, id: item.overlay.id, upstream: readTo(toFile(path)) !== undefined || readFrom(toFile(path)) !== undefined })))
    .filter(item => item.upstream)
  const untried = involved.filter(item => !runnable.includes(item) && item.overlay.copy === undefined)
    .map(item => ({ id: item.overlay.id, reason: item.error ?? (item.overlay.run !== undefined ? '生成型步骤' : '目标跨仓库或在已安装依赖中') }))

  const paths = [...new Set(runnable.flatMap(item => item.mine))]
  const fromFiles = new Map(paths.map(path => [path, readFrom(toFile(path))]))
  const toFiles = new Map(paths.map(path => [path, readTo(toFile(path))]))

  // 当前 pin 上整条链执行一次，作为“单独执行失败”时的兜底改动范围。
  const chained = await trial({ overlays: runnable.map(item => item.overlay), files: fromFiles, product })
  const baselineFailed = new Set(chained.results.filter(result => result.status === 'failed').map(result => result.id))
  const touched = new Map(paths.map(path => [path, []]))
  for (const { overlay, mine } of runnable) {
    if (baselineFailed.has(overlay.id)) continue
    const alone = await trial({ overlays: [overlay], files: new Map(mine.map(path => [path, fromFiles.get(path)])), product })
    const ok = alone.results.every(result => result.status !== 'failed')
    for (const path of mine) {
      const before = fromFiles.get(path)?.toString('utf8')
      const after = (ok ? alone.after : chained.after).get(path)
      for (const range of changedRanges(before, after)) touched.get(path).push({ id: overlay.id, range, approximate: !ok })
    }
  }

  const candidateRun = await trial({ overlays: runnable.map(item => item.overlay).filter(overlay => !baselineFailed.has(overlay.id)), files: toFiles, product })
  const results = [
    ...candidateRun.results,
    ...[...baselineFailed].map(id => ({ id, status: 'baseline-failed', error: chained.results.find(result => result.id === id)?.error })),
  ]

  const files = []
  const filePaths = [...new Set([...paths, ...wholeFile.map(item => item.path)])].sort()
  for (const path of filePaths) {
    const file = toFile(path)
    const diff = git(repo, ['diff', '--no-color', '-M', `-U3`, from, to, '--', file])
    const hunks = parseHunks(diff.stdout).map(hunk => ({
      ...hunk,
      // ≈：这条覆盖单独执行会失配（依赖前一条的结果），改动范围按整条链的结果估计。
      near: [...new Set((touched.get(path) ?? []).filter(item => near(hunk.old, item.range, NEAR_LINES))
        .map(item => `${item.id}${item.approximate ? '≈' : ''}`))],
    }))
    const whole = wholeFile.filter(item => item.path === path).map(item => item.id)
    files.push({
      path, file, hunks, whole,
      deleted: readFrom(file) !== undefined && readTo(file) === undefined,
      overlays: [...new Set([...runnable.filter(item => item.mine.includes(path)).map(item => item.overlay.id), ...whole])],
      touched: touched.get(path) ?? [],
    })
  }
  return { input, repo, from, to, files, results, untried, packages }
}

/* ----------------------------- DSH 包 ----------------------------- */

/** DSH 仓库里 npm 包名 → 包目录（按候选提交）。 */
function dshPackageDirectories(repo, rev) {
  const listing = git(repo, ['ls-tree', '-r', '--name-only', rev, '--', 'packages', 'apps'])
  const directories = new Map()
  if (!listing.ok) return directories
  for (const file of listing.stdout.split('\n')) {
    if (!file.endsWith('/package.json') || file.includes('node_modules/')) continue
    const result = git(repo, ['show', `${rev}:${file}`])
    if (!result.ok) continue
    try {
      const name = JSON.parse(result.stdout).name
      if (typeof name === 'string') directories.set(name, file.slice(0, -'/package.json'.length))
    } catch { /* 非 JSON 的模板文件 */ }
  }
  return directories
}

/* ----------------------------- 输出 ----------------------------- */

const short = commit => commit.slice(0, 10)

/** 两次提交之间有改动的文件及增删行数。 */
function numstat(repo, from, to, files) {
  if (!files.length) return []
  const result = git(repo, ['diff', '--numstat', '--no-color', from, to, '--', ...files])
  if (!result.ok) return []
  return result.stdout.trim().split('\n').filter(Boolean).map(line => {
    const [added, removed, file] = line.split('\t')
    return `${file} (+${added} −${removed})`
  })
}

/**
 * 配置差异与插件绕行中和这个输入相关的条目：inputs 含该输入，或是该插件的绕行。
 * 依据文件：watch 里属于该输入仓库的上游文件；插件输入时再加条目登记的插件文件。
 */
export function relatedDifferences({ input, differences, repo, from, to }) {
  return differences.filter(entry => entry.inputs.includes(input) || input === `plugin:${entry.plugin}`).map(entry => {
    const files = [
      ...(entry.watch ?? []).map(watchPath).filter(watch => watch?.input === input).map(watch => watch.file),
      ...(input === `plugin:${entry.plugin}` ? entry.files ?? [] : []),
    ]
    return { entry, changed: numstat(repo, from, to, files) }
  })
}

const statusMark = { changed: '✔', unchanged: '○', failed: '✖', skipped: '–', 'baseline-failed': '?' }

/**
 * @param differences - 配置差异与插件绕行登记（config-differences.json / plugin-workarounds.json 的 entries）。
 */
export async function printUpstreamDiff({ product, overlays, candidates, differences = [], allHunks = false, base = root, log = console.log }) {
  const report = []
  const byId = new Map(overlays.map(overlay => [overlay.id, overlay]))
  for (const [input, candidate] of Object.entries(candidates)) {
    let analysis
    try {
      analysis = await analyzeInput({ input, candidate, product, overlays, base })
    } catch (error) {
      log(`\n==== ${input}：${error.message}`)
      report.push({ input, id: input, status: 'failed' })
      continue
    }
    const { repo, from, to, files, results, untried, packages } = analysis
    const changedFiles = files.filter(file => file.hunks.length || file.deleted)
    log(`\n==== ${input}：${short(from)} → ${short(to)}（${repo}）`)
    log(`被覆盖文件 ${files.length} 个，其中 ${changedFiles.length} 个在候选提交有上游改动。`)
    const counts = Object.fromEntries(Object.keys(statusMark).map(status => [status, results.filter(result => result.status === status)]))
    log(`候选提交上试跑 ${results.length} 条源码覆盖：✔ 仍生效 ${counts.changed.length} · ○ 无变化 ${counts.unchanged.length} · ✖ 失配 ${counts.failed.length} · – 未启用 ${counts.skipped.length}`)
    for (const result of counts.failed) log(`  ✖ ${result.id}  ${result.error}`)
    for (const result of counts.unchanged) {
      log(`  ○ ${result.id}  上游可能已实现同一行为——按删除条件核对：${byId.get(result.id)?.retireWhen ?? ''}`)
    }
    for (const result of counts['baseline-failed']) log(`  ? ${result.id}  当前 pin 上也无法在源码上试跑（依赖装配步骤或其他输入）：${result.error}`)
    if (untried.length) log(`未试跑：${untried.map(item => `${item.id}（${item.reason}）`).join('、')}`)
    for (const result of results) report.push({ input, ...result })

    for (const file of files) {
      const where = `---- ${file.file}（覆盖：${file.overlays.join('、')}）`
      if (file.deleted) { log(`\n${where}\n  ✖ 候选提交删除或移动了此文件`); continue }
      if (!file.hunks.length) continue
      log(`\n${where}`)
      if (file.whole.length) log(`  ⚠ 整文件由产品版本替换（${file.whole.join('、')}）：下面的上游改动都会被盖住`)
      for (const hunk of file.hunks) {
        const flagged = hunk.near.length > 0 || file.whole.length > 0
        const label = hunk.near.length ? `⚠ 靠近 ${hunk.near.join('、')} 的改动处` : file.whole.length ? '⚠ 整文件替换' : '· 离覆盖改动较远'
        log(`  ${label}  ${hunk.header}  (+${hunk.added} −${hunk.removed})`)
        if (flagged || allHunks) log(hunk.lines.map(line => `    ${line}`).join('\n'))
      }
    }
    const unchangedFiles = files.filter(file => !file.hunks.length && !file.deleted)
    if (unchangedFiles.length) log(`\n未改动：${unchangedFiles.map(file => file.file).join('、')}`)

    if (packages.size) {
      log('\n已安装 npm 包（installed 阶段，无源码可试跑；安装候选版本后以 --doctor 为准）：')
      const directories = input === 'dsh' ? dshPackageDirectories(repo, to) : new Map()
      for (const [name, ids] of packages) {
        const directory = directories.get(name)
        if (!directory) {
          log(`  ${name}（${ids.join('、')}）：不在本仓库，用 npm diff --diff=${name}@<旧> --diff=${name}@<新> 比较`)
          continue
        }
        const stat = git(repo, ['diff', '--stat', '--no-color', from, to, '--', directory, `:(exclude)${directory}/lib`, `:(exclude)${directory}/dist`])
        const summary = stat.stdout.trim().split('\n').at(-1) || '无改动'
        log(`  ${name}（${ids.join('、')}）：${directory} ${summary}`)
        if (stat.stdout.trim()) log(`    查看：git -C ${repo} diff ${short(from)} ${short(to)} -- ${directory}/src`)
      }
    }

    const related = relatedDifferences({ input, differences, repo, from, to })
    if (related.length) {
      log(`\n配置差异与插件绕行（${related.length} 条，不能试跑；按条目「上游更新后检查什么」逐条核对，△ 表示上游依据文件有改动）：`)
      for (const { entry, changed } of related) {
        log(`  ${changed.length ? '△' : '·'} ${entry.id}  ${entry.title}  → ${entryLink(entry.id)}`)
        for (const file of changed) log(`      ${file}`)
        report.push({ input, id: entry.id, status: changed.length ? 'watch-changed' : 'recheck' })
      }
    }
    const flagged = [...new Set([
      ...results.filter(result => !['changed', 'skipped'].includes(result.status)).map(result => result.id),
      ...files.flatMap(file => file.hunks.flatMap(hunk => hunk.near.map(id => id.replace(/≈$/u, '')))),
      ...files.filter(file => file.hunks.length || file.deleted).flatMap(file => file.whole),
    ])]
    if (flagged.length) {
      log('\n需要处理的覆盖条目：')
      for (const id of flagged) log(`  ${id}  → ${entryLink(id)}`)
    }
  }
  log('\n处理：✖ 改覆盖；○ 核对删除条件后删除覆盖；⚠ 片段逐个判断上游是否新增了被我们盖住的功能；△ 按条目核对上游默认值 / 行为是否变了。结论记进 review.json 或差异登记的 evidence。')
  return report
}
