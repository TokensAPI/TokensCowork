/* ====================================================================
 * 覆盖登记数据：读取登记表、检查脚本、review.json 与需求目录，解析覆盖的
 * staging 目标及其上游来源，并做登记完整性校验。
 * overlay-doctor（命令行）、upstream-differences（文档生成）与 overlay-upstream-diff
 * （候选提交预检）共用；本文件不含命令行入口，避免互相 import 时的顶层等待。
 * ==================================================================== */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createStageFiles, loadOverlays, modules } from './overlay-engine.mjs'

const root = resolve(import.meta.dirname, '..', '..')

/* ----------------------------- 登记数据 ----------------------------- */

/** 需求目录：编号 → 用户看得到的需求，分类 → 名称。 */
export function loadRequirements(base = root) {
  return JSON.parse(readFileSync(resolve(base, 'build/modules/requirements.json'), 'utf8'))
}

export function loadReviews(base = root) {
  return Object.fromEntries(modules.map(module => [module,
    JSON.parse(readFileSync(resolve(base, 'build/modules', module, 'review.json'), 'utf8'))]))
}

export async function loadChecks(base = root) {
  const checks = []
  for (const module of modules) {
    const registry = await import(pathToFileURL(resolve(base, 'build/modules', module, 'overlays.mjs')).href)
    for (const check of registry.checks ?? []) checks.push({ ...check, module })
  }
  return checks
}

/**
 * 覆盖修改的 staging 路径；动态目标按上游源码解析。
 * @param stageFiles - 解析动态目标用的文件读取器，默认读 desktop/ 工作树。
 */
export function overlayTargets(overlay, product, base = root, stageFiles = undefined) {
  if (overlay.copy !== undefined) {
    const copies = typeof overlay.copy === 'function' ? overlay.copy({ product }) : overlay.copy
    return copies.map(([, target]) => target)
  }
  if (overlay.run !== undefined) return overlay.targets ?? []
  const files = typeof overlay.files === 'function'
    ? overlay.files({ product, files: stageFiles ?? createStageFiles(resolve(base, 'desktop')) })
    : overlay.files
  return Object.values(files).map(spec => typeof spec === 'string' ? spec : spec.path)
}

/**
 * staging 路径来自哪里：
 * - package：已安装的 npm 包（@deepseek-ai/dsh-* 属于 DSH，其余是第三方）
 * - plugin：产品插件副本，对应插件仓库内的文件
 * - dsh：从 DSH 仓库复制进 staging 的文件
 * - desktop：Desktop 仓库内同一路径
 */
export function targetLocation(path, product) {
  const installed = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)(?:\/(.*))?$/u.exec(path)
  if (installed) {
    const name = installed[1]
    return { kind: 'package', package: name, file: installed[2] ?? '', input: /^@deepseek-ai\/\{?dsh-/u.test(name) ? 'dsh' : 'package' }
  }
  const plugin = /^dsh-plugin-desktop\/product-plugins\/([^/]+)\/(.+)$/u.exec(path)
  if (plugin) {
    const declared = product.plugins.find(item => item.id === plugin[1])
    return { kind: 'plugin', plugin: plugin[1], repo: declared?.artifact === undefined ? declared?.path : undefined, file: plugin[2], input: `plugin:${plugin[1]}` }
  }
  const harness = /^deepseek-harness\/(.+)$/u.exec(path)
  if (harness) return { kind: 'dsh', repo: 'desktop/deepseek-harness', file: harness[1], input: 'dsh' }
  return { kind: 'desktop', repo: 'desktop', file: path, input: 'desktop' }
}

/** 模块目录内文件的静态 import（相对路径），用于发现未接入的历史代码。 */
function localImports(path) {
  const source = readFileSync(path, 'utf8')
  return [...source.matchAll(/\bfrom\s+['"](\.\/[^'"]+)['"]|import\(\s*['"](\.\/[^'"]+)['"]\s*\)/gu)]
    .map(match => resolve(dirname(path), match[1] ?? match[2]))
}

/**
 * 登记完整性：每个覆盖结构合法；模块里的实现文件都能从登记表到达（被引用、
 * 被复制或登记为检查脚本）；验证证据只引用存在的覆盖。
 */
export async function validateRegistry(base = root) {
  const overlays = await loadOverlays(base)
  const checks = await loadChecks(base)
  const reviews = loadReviews(base)
  const ids = new Set(overlays.map(overlay => overlay.id))
  const { requirements } = loadRequirements(base)
  for (const overlay of overlays) {
    for (const id of overlay.requirements) assert.ok(requirements[id], `${overlay.id}: 需求编号 ${id} 不在 build/modules/requirements.json`)
  }
  for (const module of modules) {
    const directory = resolve(base, 'build/modules', module)
    const registryPath = resolve(directory, 'overlays.mjs')
    const registrySource = readFileSync(registryPath, 'utf8')
    const reached = new Set([registryPath])
    const queue = [registryPath]
    while (queue.length) {
      for (const path of localImports(queue.pop())) {
        if (!reached.has(path) && existsSync(path)) { reached.add(path); queue.push(path) }
      }
    }
    for (const check of checks.filter(item => item.module === module)) {
      const path = resolve(directory, check.file)
      assert.ok(existsSync(path), `${module}: 检查脚本不存在 ${check.file}`)
      reached.add(path)
    }
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      if (item.isDirectory()) {
        assert.equal(item.name, 'assets', `${module}: 只允许 assets/ 子目录，发现 ${item.name}/`)
        continue
      }
      if (['overlays.mjs', 'review.json', 'README.md'].includes(item.name) || item.name.endsWith('.test.mjs')) continue
      const path = resolve(directory, item.name)
      // 复制或拼接进 staging 的模板（.spec.ts / .inc / .ts）由登记表按文件名引用。
      const referenced = reached.has(path) || registrySource.includes(`'${item.name}'`)
      assert.ok(referenced, `${module}: ${item.name} 没有被登记表引用，也不是检查脚本——未接入的代码应删除或登记`)
    }
    const review = reviews[module]
    assert.ok(review, `${module}: 缺少 review.json`)
    assert.equal(review.schemaVersion, 2, `${module}: review.json schemaVersion 应为 2`)
    for (const item of review.evidence) {
      for (const id of item.overlays) assert.ok(ids.has(id), `${module}: review.json 引用了不存在的覆盖 ${id}`)
    }
  }
  // 本地开发脚本按需先 configure 再编译插件，正式构建相反；两阶段不得改同一文件，顺序才无关。
  const product = JSON.parse(readFileSync(resolve(base, 'product.json'), 'utf8'))
  const targetsOf = phase => new Map(overlays.filter(overlay => overlay.phase === phase)
    .flatMap(overlay => overlayTargets(overlay, product, base).map(path => [path, overlay.id])))
  const configured = targetsOf('configure')
  for (const [path, id] of targetsOf('plugins')) {
    assert.ok(!configured.has(path), `${id} 与 ${configured.get(path)} 都修改 ${path}；plugins 与 configure 阶段的目标必须互不重叠`)
  }
  return { overlays, checks, reviews }
}
