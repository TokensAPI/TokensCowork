/* ====================================================================
 * 「与上游的差异」文档（docs/upstream-differences.html）
 *
 *   node build/pipeline/upstream-differences.mjs           重新生成文档
 *   node build/pipeline/upstream-differences.mjs --check   登记不完整或文档过期时非零退出
 *
 * TokensCowork 与上游 Desktop / DSH 的全部差异分三类，各有一份登记：
 *   a) 改了上游代码      build/modules/<模块>/overlays.mjs（覆盖）+ review.json（证据）
 *   b) 改了上游配置      build/modules/config-differences.json
 *   c) 插件里绕开上游    build/modules/plugin-workarounds.json
 * 文档正文按产品功能分章（build/modules/differences-by-feature.json）：每个差异点用大白话写
 * 上游 / 我们 / 原因 / 上游改了怎么办，并用 refs 指向上面三类登记；三类登记的完整内容在附录 A。
 * 每条登记必须被正文或附录 B 引用。
 * b 类的上游配置行（插件 cordis.patch.yml 里停用 / 改配置 / 新增的行）、固定的上游
 * 版本和产品依赖从 product.json 与插件补丁自动推导；推导出的每一项必须被且只被一条
 * 登记认领，新出现的行没有登记时 --check 失败。文档只从这些生成，不手改；
 * test:build 与 product:overlays --check 都会校验。
 * ==================================================================== */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadOverlays, modules, upstreamInputs } from './overlay-engine.mjs'
import { loadRequirements, loadReviews, overlayTargets, targetLocation } from './overlay-registry.mjs'
import { renderDifferencesHtml } from './upstream-differences-html.mjs'

const root = resolve(import.meta.dirname, '..', '..')
export const docsPath = 'docs/upstream-differences.html'
export const regenerateCommand = 'node build/pipeline/upstream-differences.mjs'
export const configPath = 'build/modules/config-differences.json'
export const workaroundsPath = 'build/modules/plugin-workarounds.json'
export const featuresPath = 'build/modules/differences-by-feature.json'

/** 文档里条目的链接（--upstream-diff 输出也用它指回条目）。 */
export const entryLink = id => `${docsPath}#${id}`

/* ----------------------------- 覆盖（a） ----------------------------- */

/**
 * 删除条件按文字归类：提到上游 / 宿主 / 插件自身等外部变化 → upstream；
 * 只写「随 <覆盖> 一起」→ linked；其余（品牌、商店、产品策略）→ product。
 */
export function classifyRetire(entry, ids) {
  const linked = ids.filter(id => id !== entry.id && entry.retireWhen.includes(id))
  if (/上游|Desktop|DSH|pi-ai|electron-builder|宿主|插件自己|插件自身|插件原生|插件发布|登录插件/u.test(entry.retireWhen)
    && !/仍保留|不单独删除/u.test(entry.retireWhen)) return { type: 'upstream', linked }
  if (linked.length) return { type: 'linked', linked }
  return { type: 'product', linked }
}

/** 不读上游源码的目标解析；目标要按上游文件内容展开时返回 undefined。 */
export function staticTargets(overlay, product, base = root) {
  const unreadable = { has: () => { throw new Error('dynamic') }, read: () => { throw new Error('dynamic') } }
  try {
    return overlayTargets(overlay, product, base, unreadable)
  } catch {
    return undefined
  }
}

/** 目标路径 → 文档里的来源写法；同一 npm 文件的两份已安装副本合并。 */
export function describeTarget(path, product) {
  const location = targetLocation(path, product)
  if (location.kind === 'package') return `npm ${location.package}${location.file ? ` · ${location.file}` : ''}`
  if (location.kind === 'plugin') return `插件 ${location.plugin} · ${location.file}`
  if (location.kind === 'dsh') return `desktop/deepseek-harness/${location.file}`
  return `desktop/${location.file}`
}

/** 登记表源码中一条覆盖的片段：从它的 id 到下一条覆盖的 id。 */
function registryBlocks(source, overlays) {
  const starts = overlays.map(overlay => {
    const short = overlay.id.slice(overlay.module.length + 1)
    const byId = source.indexOf(`'${overlay.id}'`)
    return [overlay.id, byId >= 0 ? byId : source.indexOf(`('${short}'`)]
  }).filter(([, start]) => start >= 0).sort((a, b) => a[1] - b[1])
  return new Map(starts.map(([id, start], index) => [id, source.slice(start, starts[index + 1]?.[1] ?? source.length)]))
}

/** 登记表从模块内文件导入的名字 → 文件名。 */
function registryImports(source) {
  const names = new Map()
  for (const match of source.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]\.\/([^'"]+)['"]/gu)) {
    for (const part of match[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/u).pop()
      if (name) names.set(name, match[2])
    }
  }
  return names
}

/**
 * 覆盖对应的构建测试（模块目录下的 .test.mjs）：
 * - 调用了登记片段所用转换函数的（`函数名(`）；
 * - 直接写到这条覆盖 id 的；
 * - 按 overlay.module / overlay.phase 整体执行本模块某阶段全部覆盖的；
 * - copy 覆盖：引用被复制文件名的，或与被复制脚本同名的 .test.mjs。
 */
function testsFor(overlay, { block, imports, moduleTests, product }) {
  const tests = new Set()
  for (const [name] of imports) {
    if (!new RegExp(`\\b${name}\\b`, 'u').test(block ?? '')) continue
    const call = new RegExp(`\\b${name}\\s*\\(`, 'u')
    for (const item of moduleTests) if (call.test(item.text)) tests.add(item.name)
  }
  for (const item of moduleTests) {
    if (item.text.includes(`'${overlay.id}'`)) tests.add(item.name)
    if (item.text.includes(`overlay.module === '${overlay.module}'`) && item.text.includes(`overlay.phase === '${overlay.phase}'`)) tests.add(item.name)
  }
  if (overlay.copy !== undefined) {
    const copies = typeof overlay.copy === 'function' ? overlay.copy({ product }) : overlay.copy
    for (const [source] of copies) {
      const file = basename(source)
      for (const item of moduleTests) {
        if (item.text.includes(file) || item.name === file.replace(/\.[^.]+$/u, '.test.mjs')) tests.add(item.name)
      }
    }
  }
  return [...tests].sort().map(name => `build/modules/${overlay.module}/${name}`)
}

const evidenceExcerpt = text => {
  const dated = /^(\d{4}-\d{2}-\d{2})[：:]\s*/u.exec(text)
  const body = dated ? text.slice(dated[0].length) : text
  const sentence = body.split(/[。；]/u)[0]
  const excerpt = sentence.length > 90 ? `${sentence.slice(0, 90)}…` : sentence
  return dated ? `${dated[1]}：${excerpt}` : excerpt
}

/** 本条覆盖升级后怎么复查；按阶段、动作、上游来源与类型生成。 */
export function recheckSteps(fact) {
  const steps = []
  if (fact.action === 'run') {
    steps.push('生成型步骤，`--doctor` 不执行（显示 ·）：`yarn product:check-desktop` 完整装配后核对产物。')
  } else if (fact.action === 'copy') {
    steps.push('复制产品文件（doctor 恒为 ✔）：看上游是否在同一路径新增 / 改写了文件，或不再引用它；`--upstream-diff` 把这类文件标为「整文件替换」。')
  } else if (['installed', 'plugins'].includes(fact.phase)) {
    steps.push('`yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。')
  } else {
    steps.push('`yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。')
  }
  const inputs = new Set(fact.locations.map(location => location.kind === 'package' ? `package:${location.input}` : location.input))
  if (inputs.has('desktop')) steps.push('改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。')
  if (inputs.has('dsh')) steps.push('改 pin 前：`yarn product:overlays --upstream-diff dsh=<候选提交>` 列出 DSH 仓库中目标文件的上游改动。')
  if (inputs.has('package:dsh')) steps.push('改 pin 前：`--upstream-diff dsh=<候选提交>` 列出目标 DSH 包源码目录的改动统计；锚点以安装后的 `--doctor` 为准。')
  if (inputs.has('package:package')) steps.push('第三方 npm 包：对比新旧锁文件里的版本，用 `npm diff --diff=<包>@<旧> --diff=<包>@<新>` 看目标文件。')
  for (const input of inputs) {
    if (input.startsWith('plugin:')) steps.push(`插件 pin 变化时：\`yarn product:overlays --upstream-diff ${input}=<候选提交>\`。`)
  }
  if (!fact.locations.length && fact.targets !== undefined) steps.push('不改上游文件，只依赖产品输入。')
  if (fact.targets === undefined) steps.push('目标按上游 package.json 的 workspaces 展开：`yarn product:overlays --file <路径>` 查实际文件。')
  steps.push({
    customization: '产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。',
    compatibility: '版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。',
    workaround: '临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。',
  }[fact.kind])
  if (fact.tests.length) steps.push(`回归：\`node --test --test-concurrency=1 ${fact.tests.join(' ')}\`。`)
  return steps
}

/** 覆盖登记的全部事实；只读代码与登记，不读上游子模块。 */
export async function collectOverlayFacts(base = root, product = readProduct(base)) {
  const overlays = await loadOverlays(base)
  const reviews = loadReviews(base)
  const perModule = new Map(modules.map(module => {
    const directory = resolve(base, 'build/modules', module)
    const source = readFileSync(resolve(directory, 'overlays.mjs'), 'utf8')
    return [module, {
      blocks: registryBlocks(source, overlays.filter(overlay => overlay.module === module)),
      imports: registryImports(source),
      moduleTests: readdirSync(directory).filter(name => name.endsWith('.test.mjs')).sort()
        .map(name => ({ name, text: readFileSync(resolve(directory, name), 'utf8') })),
    }]
  }))
  return overlays.map(overlay => {
    const scope = perModule.get(overlay.module)
    const targets = staticTargets(overlay, product, base)
    const stagingSpecs = (targets ?? []).filter(path => /(^|\/)tests?\/|\.spec\.tsx?$/u.test(path))
    const fact = {
      id: overlay.id,
      category: 'code',
      group: overlay.module,
      phase: overlay.phase,
      kind: overlay.kind,
      inputs: overlay.upstream,
      action: overlay.copy !== undefined ? 'copy' : overlay.run !== undefined ? 'run' : 'apply',
      conditional: overlay.when !== undefined,
      targets: targets === undefined ? undefined : [...new Set(targets.map(path => describeTarget(path, product)))],
      locations: (targets ?? []).map(path => targetLocation(path, product)),
      change: overlay.changes,
      why: overlay.why,
      retireWhen: overlay.retireWhen,
      requirements: overlay.requirements,
      tests: [
        ...testsFor(overlay, { block: scope.blocks.get(overlay.id), product, ...scope }),
        ...stagingSpecs.map(path => `${describeTarget(path, product)}（staging Vitest）`),
      ],
      evidence: reviews[overlay.module].evidence.filter(item => item.overlays.includes(overlay.id)).map(item => evidenceExcerpt(item.verified)),
    }
    fact.recheck = recheckSteps({ ...fact, tests: fact.tests.filter(path => path.endsWith('.test.mjs')) })
    fact.location = [`build/modules/${overlay.module}/overlays.mjs`]
    return fact
  })
}

/* ----------------------------- 读插件与上游文件 ----------------------------- */

const readProduct = base => JSON.parse(readFileSync(resolve(base, 'product.json'), 'utf8'))

function git(directory, args) {
  const result = spawnSync('git', ['-C', directory, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  return { ok: result.status === 0, stdout: result.stdout ?? '' }
}

const samePath = (a, b) => resolve(a).replaceAll('\\', '/').toLowerCase() === resolve(b).replaceAll('\\', '/').toLowerCase()

/**
 * 读产品插件在其固定提交上的文件：插件目录是独立 Git 仓库时用 `git show <pin>:<文件>`，
 * 与当前检出无关；否则（如 worktree 里复制的副本）读工作树。文件不存在返回 undefined。
 */
export function pluginReader(plugin, base = root) {
  const directory = resolve(base, plugin.path)
  const top = existsSync(directory) ? git(directory, ['rev-parse', '--show-toplevel']) : { ok: false }
  const pinned = top.ok && samePath(top.stdout.trim(), directory) && plugin.commit
  return file => {
    if (pinned) {
      const shown = git(directory, ['show', `${plugin.commit}:${file}`])
      return shown.ok ? shown.stdout : undefined
    }
    const full = resolve(directory, file)
    return existsSync(full) ? readFileSync(full, 'utf8') : undefined
  }
}

/**
 * cordis.patch.yml 的行：顶层 `- id: X`（带 disabled / config）是对已有行的修改，
 * `- insert:` 下的 `- id: X` 是新增行。只认这两种形状；其余顶层键原样报出，交给登记校验。
 */
export function parsePatchRows(text) {
  const rows = []
  let current
  for (const raw of String(text ?? '').replaceAll('\r\n', '\n').split('\n')) {
    const line = raw.replace(/\s+#.*$/u, '')
    if (!line.trim() || /^\s*#/u.test(line)) continue
    const top = /^- ([\w-]+):\s*(.*)$/u.exec(line)
    if (top) {
      current = top[1] === 'insert' ? { insert: true }
        : top[1] === 'id' ? { id: top[2].replace(/^['"]|['"]$/gu, ''), changes: [] }
          : { unknown: top[1] }
      if (!current.insert) rows.push(current)
      continue
    }
    if (current?.insert) {
      const inserted = /^\s+- id:\s*(\S+)/u.exec(line)
      if (inserted) rows.push({ id: inserted[1].replace(/^['"]|['"]$/gu, ''), changes: ['insert'] })
      continue
    }
    const field = /^ {2}([\w-]+):\s*(.*)$/u.exec(line)
    if (current?.changes && field) {
      if (field[1] === 'disabled') current.changes.push(field[2].trim() === 'false' ? 'enable' : 'disable')
      else if (field[1] === 'config') current.changes.push('config')
      else current.changes.push(field[1])
    }
  }
  return rows
}

const changeNames = { insert: '新增', disable: '停用', enable: '启用', config: '改配置' }

/**
 * 从产品输入推导出的 b 类差异项（键 → 说明）：
 * - patch:<插件>/<行>：插件补丁对上游行的停用 / 启用 / 改配置；
 * - insert:<插件>/<行>：插件补丁新增的行；
 * - pin:desktop / pin:dsh / pin:runtime：固定的上游版本；
 * - dependency:<包>：产品插件写进 Desktop package.json 的运行时依赖；
 * - lockfile：产品锁文件替换上游 yarn.lock。
 */
export function deriveConfigItems(product, base = root, readerFor = plugin => pluginReader(plugin, base)) {
  const items = new Map()
  const add = (key, text) => items.set(key, text)
  add('pin:desktop', `Desktop \`${product.desktop.commit.slice(0, 10)}\`（${product.desktop.repository}）`)
  add('pin:dsh', `DSH 源码 \`${product.desktop.deepseekHarnessCommit.slice(0, 10)}\``)
  add('pin:runtime', `DSH npm 运行时 \`${product.desktop.runtimeVersion}\``)
  for (const plugin of product.plugins.filter(item => item.enabledByDefault !== false)) {
    const text = readerFor(plugin)(plugin.patch)
    if (text === undefined) throw new Error(`${plugin.id}: 读不到 ${plugin.path}/${plugin.patch}（子模块未检出？）`)
    for (const row of parsePatchRows(text)) {
      if (row.unknown) throw new Error(`${plugin.id}: ${plugin.patch} 有无法识别的顶层键 ${row.unknown}`)
      const kind = row.changes.includes('insert') ? 'insert' : 'patch'
      add(`${kind}:${plugin.id}/${row.id}`, `${plugin.id} 补丁${row.changes.map(change => changeNames[change] ?? change).join(' + ') || '引用'} \`${row.id}\``)
    }
    for (const [name, version] of Object.entries(plugin.runtimeDependencies ?? {})) {
      add(`dependency:${name}`, `${name} \`${version}\`（${plugin.id}）`)
    }
  }
  if (existsSync(resolve(base, 'build/pipeline/product.yarn.lock'))) add('lockfile', '`build/pipeline/product.yarn.lock` 替换上游 `yarn.lock`')
  return items
}

/* ----------------------------- 登记校验（b、c） ----------------------------- */

const isText = value => typeof value === 'string' && value.trim() !== ''
const isTextList = (value, { empty = true } = {}) => Array.isArray(value) && (empty || value.length > 0) && value.every(isText)
const validInput = input => upstreamInputs.includes(input) || /^plugin:[a-z0-9-]+$/u.test(input)

/** 上游文件引用 `desktop:<路径>` / `dsh:<路径>` → 仓库内工作树路径。 */
export function watchPath(watch) {
  const match = /^(desktop|dsh):(.+)$/u.exec(watch)
  if (!match) return undefined
  return { input: match[1], repo: match[1] === 'desktop' ? 'desktop' : 'desktop/deepseek-harness', file: match[2] }
}

/**
 * b / c 两类登记的必填项：上游原本怎样、我们改成什么、需求、原因、删除条件、
 * 升级复查步骤与位置；缺任一项都报出条目 id。
 */
export function validateEntries({ config, workarounds, overlayIds, product, catalogue, derived, base = root, readerFor = plugin => pluginReader(plugin, base) }) {
  const errors = []
  const ids = new Set(overlayIds)
  const check = (entry, category) => {
    const fail = message => errors.push(`${category === 'config' ? configPath : workaroundsPath}: ${entry.id ?? '(无 id)'} ${message}`)
    const prefix = category === 'config' ? /^config\.[a-z0-9-]+(\.[a-z0-9-]+)*$/u : /^plugin\.[a-z0-9-]+\.[a-z0-9-]+$/u
    if (!isText(entry.id) || !prefix.test(entry.id)) fail(`id 必须形如 ${category === 'config' ? 'config.<名称>' : 'plugin.<插件 id>.<名称>'}`)
    if (ids.has(entry.id)) fail('id 与其他差异重复')
    ids.add(entry.id)
    for (const key of ['title', 'upstream', 'change', 'why', 'retireWhen']) if (!isText(entry[key])) fail(`缺少 ${key}`)
    if (!isTextList(entry.recheck, { empty: false })) fail('缺少 recheck（上游更新后检查什么）')
    if (entry.retireBy !== undefined && !['upstream', 'product'].includes(entry.retireBy)) fail('retireBy 只能是 upstream 或 product')
    if (!isTextList(entry.location ?? [], { empty: category === 'plugin' })) fail('缺少 location')
    if (entry.cases !== undefined && !isTextList(entry.cases)) fail('cases 必须是字符串数组')
    if (!isTextList(entry.tests) || !isTextList(entry.evidence)) fail('tests / evidence 必须是字符串数组（可以为空）')
    if (!isTextList(entry.requirements, { empty: false })) fail('缺少 requirements')
    for (const id of entry.requirements ?? []) if (!catalogue.requirements[id]) fail(`需求编号 ${id} 不在 build/modules/requirements.json`)
    if (!isTextList(entry.inputs, { empty: false }) || !entry.inputs.every(validInput)) fail('inputs 必须是 desktop / dsh / plugin:<id> 等上游输入')
    for (const watch of entry.watch ?? []) {
      const located = watchPath(watch)
      if (!located) fail(`watch ${watch} 必须写成 desktop:<路径> 或 dsh:<路径>`)
      else if (!existsSync(resolve(base, located.repo, located.file))) fail(`watch 的上游文件不存在：${located.repo}/${located.file}`)
    }
    if (category === 'plugin') {
      const plugin = product.plugins.find(item => item.id === entry.plugin)
      if (!plugin) return fail(`plugin ${entry.plugin} 不在 product.json`)
      if (!entry.id.startsWith(`plugin.${plugin.id}.`)) fail(`id 要以 plugin.${plugin.id}. 开头`)
      if (!isText(entry.checkedVersion)) fail('缺少 checkedVersion（核对时的插件版本）')
      if (!isText(entry.symbol)) fail('缺少 symbol（插件里的函数 / 配置键）')
      const read = readerFor(plugin)
      if (!isTextList(entry.files, { empty: false })) fail('缺少 files（插件内的文件）')
      for (const file of entry.files ?? []) if (read(file) === undefined) fail(`${plugin.path}/${file} 在固定提交上不存在`)
      const testTexts = (entry.tests ?? []).map(test => {
        const text = read(test)
        if (text === undefined) fail(`测试 ${plugin.path}/${test} 在固定提交上不存在`)
        return text ?? ''
      })
      const cases = [...testTexts, read('test/test_cases.csv') ?? ''].join('\n')
      for (const id of entry.cases ?? []) {
        if (!new RegExp(`(^|[^A-Z0-9-])${id}([^0-9]|$)`, 'u').test(cases)) fail(`用例 ${id} 不在 tests 列出的文件或 test/test_cases.csv 里`)
      }
    } else {
      for (const test of entry.tests ?? []) if (!existsSync(resolve(base, test))) fail(`测试 ${test} 不存在`)
    }
  }
  for (const entry of config.entries) check(entry, 'config')
  for (const entry of workarounds.entries) check(entry, 'plugin')
  const owners = new Map()
  for (const entry of config.entries) {
    for (const key of entry.claims ?? []) {
      if (owners.has(key)) errors.push(`${configPath}: ${key} 同时被 ${owners.get(key)} 与 ${entry.id} 认领`)
      owners.set(key, entry.id)
      if (!derived.has(key)) errors.push(`${configPath}: ${entry.id} 认领的 ${key} 已不存在——改写或删除这条登记`)
    }
  }
  for (const [key, text] of derived) {
    if (!owners.has(key)) errors.push(`${configPath}: 新出现的上游配置差异 ${key}（${text}）没有登记——写明上游原本怎样、为什么、何时可删、升级后查什么`)
  }
  return errors
}

/* ----------------------------- 按功能分章（正文） ----------------------------- */

const pointKinds = ['product', 'workaround']
const pointToken = /\[\[([A-Z]+\d+)\]\]/gu

/**
 * 正文登记 differences-by-feature.json 的校验：每章、每个差异点的必填项；
 * refs 指向存在的登记条目；[[编号]] 与修改记录指向存在的差异点；
 * 每条登记（覆盖、配置差异、插件绕行）至少被一个差异点、兼容性行或附录 B 行引用。
 */
export function validateFeatures(features, entryIds) {
  const errors = []
  const fail = message => errors.push(`${featuresPath}: ${message}`)
  const known = new Set(entryIds)
  const used = new Set()
  const points = new Set()
  const texts = []
  const checkRefs = (where, refs) => {
    if (!isTextList(refs, { empty: false })) return fail(`${where} 缺少 refs`)
    for (const ref of refs) {
      if (!known.has(ref)) fail(`${where} 引用的 ${ref} 不在覆盖 / 配置差异 / 插件绕行登记里`)
      used.add(ref)
    }
  }
  const checkRows = (where, rows) => {
    if (!Array.isArray(rows) || !rows.length) return fail(`${where} 没有行`)
    rows.forEach((row, index) => {
      for (const key of ['text', 'ifUpstream']) if (!isText(row[key])) fail(`${where} 第 ${index + 1} 行缺少 ${key}`)
      texts.push([`${where} 第 ${index + 1} 行`, row.text, row.ifUpstream])
      checkRefs(`${where} 第 ${index + 1} 行`, row.refs)
    })
  }
  const prefixes = new Set()
  const chapterIds = new Set()
  for (const chapter of features.chapters ?? []) {
    const name = chapter.id ?? '(无 id)'
    for (const key of ['id', 'prefix', 'title', 'summary', 'intro']) if (!isText(chapter[key])) fail(`章 ${name} 缺少 ${key}`)
    if (chapterIds.has(chapter.id)) fail(`章 id ${chapter.id} 重复`)
    chapterIds.add(chapter.id)
    if (!/^[A-Z]{1,2}$/u.test(chapter.prefix ?? '') || prefixes.has(chapter.prefix)) fail(`章 ${name} 的 prefix 必须是一到两个大写字母且不重复`)
    prefixes.add(chapter.prefix)
    texts.push([`章 ${name}`, chapter.intro, chapter.notice ?? ''])
    if (!Array.isArray(chapter.sections) || !chapter.sections.length) fail(`章 ${name} 没有小节`)
    for (const section of chapter.sections ?? []) {
      if (!isText(section.id) || !isText(section.title)) fail(`章 ${name} 有小节缺少 id 或 title`)
      if (!Array.isArray(section.points) || !section.points.length) fail(`小节 ${section.id} 没有差异点`)
      for (const point of section.points ?? []) {
        const where = `差异点 ${point.id ?? '(无 id)'}`
        if (!new RegExp(`^${chapter.prefix}\\d+$`, 'u').test(point.id ?? '')) fail(`${where} 的编号必须是 ${chapter.prefix}<数字>`)
        if (points.has(point.id)) fail(`${where} 编号重复`)
        points.add(point.id)
        for (const key of ['title', 'upstream', 'ours', 'why', 'ifUpstream']) if (!isText(point[key])) fail(`${where} 缺少 ${key}`)
        if (!pointKinds.includes(point.kind)) fail(`${where} 的 kind 只能是 ${pointKinds.join(' / ')}`)
        if (point.upgrade !== undefined && typeof point.upgrade !== 'boolean') fail(`${where} 的 upgrade 只能是 true / false`)
        texts.push([where, point.upstream, point.ours, point.why, point.ifUpstream])
        checkRefs(where, point.refs)
      }
    }
    if (chapter.compat !== undefined) checkRows(`章 ${name} 的兼容性表`, chapter.compat.rows)
    if (!Array.isArray(chapter.log) || !chapter.log.length) fail(`章 ${name} 缺少 log（修改记录，至少一行）`)
  }
  if (!chapterIds.size) fail('没有章节')
  for (const group of features.appendixB?.groups ?? []) {
    if (!isText(group.title)) fail('附录 B 有分组缺少 title')
    checkRows(`附录 B「${group.title}」`, group.rows)
  }
  for (const chapter of features.chapters ?? []) {
    for (const item of chapter.log ?? []) {
      if (!/^\d{4}-\d{2}-\d{2}$/u.test(item.date ?? '')) fail(`章 ${chapter.id} 修改记录的日期要写成 YYYY-MM-DD`)
      if (!isText(item.version) || !isText(item.text)) fail(`章 ${chapter.id} 修改记录缺少 version 或 text`)
      for (const id of item.points ?? []) if (!points.has(id)) fail(`章 ${chapter.id} 修改记录引用的差异点 ${id} 不存在`)
    }
  }
  for (const [where, ...parts] of texts) {
    for (const match of parts.join('\n').matchAll(pointToken)) if (!points.has(match[1])) fail(`${where} 引用的 [[${match[1]}]] 不存在`)
  }
  for (const id of entryIds) if (!used.has(id)) fail(`${id} 没有被任何差异点、兼容性行或附录 B 行引用——把它归到对应功能章`)
  return errors
}

/** 每条登记 → 引用它的差异点（附录 A 的「所属差异点」）。 */
export function pointsByEntry(features) {
  const map = new Map()
  for (const chapter of features.chapters) {
    for (const section of chapter.sections) {
      for (const point of section.points) {
        for (const ref of point.refs) map.set(ref, [...map.get(ref) ?? [], { id: point.id, title: point.title, chapter: chapter.title }])
      }
    }
  }
  return map
}

/* ----------------------------- 汇总 ----------------------------- */

const loadJson = (base, path) => JSON.parse(readFileSync(resolve(base, path), 'utf8'))

/** 配置差异与插件绕行登记的条目（--upstream-diff 用它列出与输入相关的条目）。 */
export function loadDifferenceEntries(base = root) {
  return [...loadJson(base, configPath).entries, ...loadJson(base, workaroundsPath).entries]
}

/** 生成文档所需的全部事实，并给出登记错误（有错误时不生成）。 */
export async function collectDifferences(base = root, { readerFor } = {}) {
  const product = readProduct(base)
  const catalogue = loadRequirements(base)
  const overlays = await collectOverlayFacts(base, product)
  const config = loadJson(base, configPath)
  const workarounds = loadJson(base, workaroundsPath)
  const reader = readerFor ?? (plugin => pluginReader(plugin, base))
  const derived = deriveConfigItems(product, base, reader)
  const errors = validateEntries({
    config, workarounds, overlayIds: overlays.map(fact => fact.id), product, catalogue, derived, base, readerFor: reader,
  })
  const configFacts = config.entries.map(entry => ({
    ...entry,
    category: 'config',
    group: entry.group,
    derived: (entry.claims ?? []).filter(key => derived.has(key)).map(key => ({ key, text: derived.get(key) })),
  }))
  const pluginFacts = workarounds.entries.map(entry => {
    const plugin = product.plugins.find(item => item.id === entry.plugin)
    return {
      ...entry,
      category: 'plugin',
      group: entry.plugin,
      pluginPath: plugin?.path,
      currentVersion: plugin?.version,
      stale: plugin !== undefined && plugin.version !== entry.checkedVersion,
    }
  })
  const entries = [...overlays, ...configFacts, ...pluginFacts]
  const ids = entries.map(entry => entry.id)
  for (const entry of entries) entry.retire = entry.retireBy ? { type: entry.retireBy, linked: [] } : classifyRetire(entry, ids)
  const features = loadJson(base, featuresPath)
  errors.push(...validateFeatures(features, ids))
  if (!errors.length) {
    const owners = pointsByEntry(features)
    for (const entry of entries) entry.points = owners.get(entry.id) ?? []
  }
  return {
    entries,
    features,
    catalogue,
    errors,
    groups: { code: modules, config: [...new Set(configFacts.map(fact => fact.group))], plugin: product.plugins.map(plugin => plugin.id) },
    upstream: {
      desktop: product.desktop.commit,
      dsh: product.desktop.deepseekHarnessCommit,
      runtime: product.desktop.runtimeVersion,
    },
  }
}

/* ----------------------------- 生成与校验 ----------------------------- */

export async function generateDifferences(base = root, options = {}) {
  const model = await collectDifferences(base, options)
  if (model.errors.length) throw new Error(`差异登记不完整：\n${model.errors.map(error => `  - ${error}`).join('\n')}`)
  return renderDifferencesHtml(model)
}

const normalize = text => text.replace(/\r\n/gu, '\n')

/** 登记不完整或文档过期时返回说明，一致时返回空字符串。 */
export async function checkDifferences({ base = root, path = resolve(base, docsPath), ...options } = {}) {
  let expected
  try {
    expected = await generateDifferences(base, options)
  } catch (error) {
    return error.message
  }
  if (!existsSync(path)) return `${docsPath} 不存在：运行 ${regenerateCommand} 生成`
  const actual = normalize(readFileSync(path, 'utf8'))
  if (actual === expected) return ''
  const lines = actual.split('\n')
  const line = expected.split('\n').findIndex((text, index) => text !== lines[index])
  return `${docsPath} 与差异登记不一致（第 ${line + 1} 行起），运行 ${regenerateCommand} 重新生成后提交`
}

/** 插件绕行登记里核对版本与当前 pin 不同的条目（需要复查后更新 checkedVersion）。 */
export async function staleWorkarounds(base = root) {
  const product = readProduct(base)
  return loadJson(base, workaroundsPath).entries.filter(entry => {
    const plugin = product.plugins.find(item => item.id === entry.plugin)
    return plugin && plugin.version !== entry.checkedVersion
  }).map(entry => ({ id: entry.id, checkedVersion: entry.checkedVersion, version: product.plugins.find(item => item.id === entry.plugin).version }))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const stale = await checkDifferences()
    if (stale) {
      console.error(stale)
      process.exitCode = 1
    } else console.log(`${docsPath} 与差异登记一致。`)
  } else {
    writeFileSync(resolve(root, docsPath), await generateDifferences())
    console.log(`已生成 ${docsPath}`)
  }
}
