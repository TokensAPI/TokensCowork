/* ====================================================================
 * 「与上游的差异」文档（官方 DeepSeek Harness 底座，docs/upstream-differences.html）
 *
 *   node build/pipeline/upstream-differences.mjs           重新生成文档
 *   node build/pipeline/upstream-differences.mjs --check   登记不完整或文档过期时非零退出
 *
 * 以产品需求目录核对当前实现，不依赖历史版本的差异表。
 * 差异分三类登记，正文每个差异点用 refs 指向它们，详细内容在附录 A：
 *   a) 改了上游代码   build/modules/<模块>/overlays.mjs（覆盖，自动读取）
 *   b) 改了上游配置   产品 bundle 补丁 build/modules/product/desktop-product.cordis.patch.yml 的每一行（行上方的
 *                     注释就是说明，没有注释检查失败），内置插件补丁里停用 / 改配置的上游行，以及固定的上游版本
 *   c) 内置插件       product.json 里随安装包提供的插件（固定提交）
 * 正文登记在 build/modules/differences-by-feature.json；需求按稳定编号关联当前功能，
 * 每条登记必须被差异点、兼容性行或附录 B 引用。文档只从这些生成，不手改；test:build 校验它没有过期。
 * ==================================================================== */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { modelBootstrap } from '../modules/plugins/model-output.mjs'
import { loadOverlays, modules } from './overlay-engine.mjs'
import { renderDifferencesHtml } from './upstream-differences-html.mjs'
import { validateCapabilities } from './desktop-capabilities.mjs'

const root = resolve(import.meta.dirname, '..', '..')
export const docsPath = 'docs/upstream-differences.html'
export const regenerateCommand = 'node build/pipeline/upstream-differences.mjs'
export const featuresPath = 'build/modules/differences-by-feature.json'
export const requirementsPath = 'build/modules/requirements.json'
export const bundlePatchPath = 'build/modules/product/desktop-product.cordis.patch.yml'

const readJson = (base, path) => JSON.parse(readFileSync(resolve(base, path), 'utf8'))
const readProduct = base => readJson(base, 'product.json')

/* ----------------------------- 覆盖（a） ----------------------------- */

/** 登记表源码中一条覆盖的片段：从它的 id 到下一条覆盖的 id。 */
function registryBlocks(source, overlays) {
  const starts = overlays.map(overlay => [overlay.id, source.indexOf(`'${overlay.id}'`)])
    .filter(([, start]) => start >= 0).sort((a, b) => a[1] - b[1])
  return new Map(starts.map(([id, start], index) => [id, source.slice(start, starts[index + 1]?.[1] ?? source.length)]))
}

/** 模块测试从 ./overlays.mjs 导入的名字与从 ./assets/ 导入的文件名。 */
function testImports(text) {
  const names = new Set()
  const assets = new Set()
  for (const match of text.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]\.\/([^'"]+)['"]/gu)) {
    if (match[2] === 'overlays.mjs') {
      for (const part of match[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/u)[0]
        if (name) names.add(name)
      }
    } else if (match[2].startsWith('assets/')) assets.add(match[2].split('/').pop())
  }
  return { names, assets }
}

/**
 * 覆盖对应的测试：模块目录下的 .test.mjs 导入了这条覆盖用到的转换函数（登记片段里出现的名字）、
 * 它复制的资源文件，或直接写到覆盖 id；以及覆盖复制进 staging 的 Vitest 用例（*.spec.ts，随 check 运行）。
 */
function testsFor(overlay, { block = '', moduleTests, product }) {
  const tests = new Set()
  for (const item of moduleTests) {
    const { names, assets } = testImports(item.text)
    const hit = [...names].some(name => new RegExp(`\\b${name}\\b`, 'u').test(block))
      || [...assets].some(file => block.includes(file))
      || item.text.includes(`'${overlay.id}'`)
    if (hit) tests.add(`build/modules/${overlay.module}/${item.name}`)
  }
  if (overlay.copy !== undefined) {
    const copies = typeof overlay.copy === 'function' ? overlay.copy({ product, root }) : overlay.copy
    for (const [, target] of copies) if (/\.spec\.tsx?$/u.test(target)) tests.add(`staging ${target}（Vitest，随 check）`)
  }
  return [...tests].sort()
}

/** 不读上游源码就能确定的目标文件；按上游内容展开的返回 undefined。 */
function staticTargets(overlay, product) {
  try {
    if (overlay.copy !== undefined) {
      const copies = typeof overlay.copy === 'function' ? overlay.copy({ product, root }) : overlay.copy
      return copies.map(([, target]) => target)
    }
    if (overlay.files === undefined) return []
    const files = typeof overlay.files === 'function' ? overlay.files({ product, root, options: {} }) : overlay.files
    return Object.values(files).map(spec => typeof spec === 'string' ? spec : spec.path)
  } catch {
    return undefined
  }
}

/** 本条覆盖升级上游后怎么复查。 */
export function recheckSteps(fact) {
  const steps = []
  if (fact.action === 'run') steps.push('生成型步骤：`node build/build.mjs check` 完整装配后核对产物。')
  else if (fact.action === 'copy') steps.push('复制产品文件（doctor 恒为生效）：看上游是否在同一路径新增 / 改写了文件，或不再引用它。')
  else steps.push('`node build/build.mjs doctor`：失败 = 锚点失配需改写；无变化 = 候选删除（上游可能已原生支持）。')
  steps.push({
    customization: '产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用并删除本条。',
    compatibility: '版本适配：上游结构、路径或参数变化最先打到这类；无变化时核对上游是否已原生支持。',
    workaround: '临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。',
  }[fact.kind])
  if (fact.tests.length) steps.push(`回归：${fact.tests.map(test => `\`${test}\``).join('、')}。`)
  return steps
}

/** 覆盖登记的全部事实；只读登记与模块测试，不读子模块。 */
export async function collectOverlayFacts(base = root, product = readProduct(base)) {
  const overlays = await loadOverlays(base)
  const perModule = new Map(modules.map(module => {
    const directory = resolve(base, 'build/modules', module)
    const source = readFileSync(resolve(directory, 'overlays.mjs'), 'utf8')
    return [module, {
      blocks: registryBlocks(source, overlays.filter(overlay => overlay.module === module)),
      moduleTests: readdirSync(directory).filter(name => name.endsWith('.test.mjs')).sort()
        .map(name => ({ name, text: readFileSync(resolve(directory, name), 'utf8') })),
    }]
  }))
  return overlays.map(overlay => {
    const scope = perModule.get(overlay.module)
    const targets = staticTargets(overlay, product)
    const fact = {
      id: overlay.id,
      category: 'code',
      group: overlay.module,
      kind: overlay.kind,
      inputs: overlay.upstream,
      action: overlay.copy !== undefined ? 'copy' : overlay.run !== undefined ? 'run' : 'apply',
      conditional: overlay.when !== undefined,
      targets: targets === undefined ? undefined : [...new Set(targets)],
      change: overlay.why,
      retireWhen: overlay.retireWhen,
      tests: testsFor(overlay, { block: scope.blocks.get(overlay.id), product, ...scope }),
      location: [`build/modules/${overlay.module}/overlays.mjs`],
    }
    fact.recheck = recheckSteps(fact)
    return fact
  })
}

/* ----------------------------- 配置（b） ----------------------------- */

/**
 * cordis.patch.yml 的行：顶层 `- id: X`（disabled / config）是对上游行的修改，`- insert:` 下的
 * `- id: X` 是新增行。每行带上它上方紧挨着的注释（产品 bundle 用注释写原因）。
 */
export function parsePatchRows(text) {
  const rows = []
  let current
  let comment = []
  for (const raw of String(text ?? '').replaceAll('\r\n', '\n').split('\n')) {
    if (/^#/u.test(raw)) { comment.push(raw.replace(/^#\s?/u, '')); continue }
    if (!raw.trim()) { comment = []; continue }
    const line = raw.replace(/\s+#.*$/u, '')
    const top = /^- ([\w-]+):\s*(.*)$/u.exec(line)
    if (top) {
      current = top[1] === 'insert' ? { insert: true }
        : top[1] === 'id' ? { id: top[2].replace(/^['"]|['"]$/gu, ''), changes: [], comment: comment.join(' ').trim() || (rows.at(-1)?.comment ?? '') }
          : { unknown: top[1] }
      comment = []
      if (!current.insert) rows.push(current)
      continue
    }
    if (current?.insert) {
      const inserted = /^\s+- id:\s*(\S+)/u.exec(line)
      if (inserted) rows.push({ id: inserted[1].replace(/^['"]|['"]$/gu, ''), changes: ['insert'], comment: '' })
      continue
    }
    const field = /^ {2}([\w-]+):\s*(.*)$/u.exec(line)
    if (current?.changes && field) {
      if (field[1] === 'disabled') current.changes.push(field[2].trim() === 'false' ? 'enable' : 'disable')
      else current.changes.push(field[1])
    }
  }
  return rows
}

const changeNames = { insert: '新增', disable: '停用', enable: '重新启用', config: '改配置' }
const describeChanges = changes => changes.map(change => changeNames[change] ?? change).join(' + ')

/** 产品 bundle 每一行、内置插件补丁里改上游的行（新增行属于插件本身，见 c 类）、固定的上游版本。 */
export function collectConfigFacts(base = root, product = readProduct(base)) {
  const facts = []
  const bundle = parsePatchRows(readFileSync(resolve(base, bundlePatchPath), 'utf8'))
  for (const row of bundle) {
    if (row.unknown) throw new Error(`${bundlePatchPath}: 无法识别的顶层键 ${row.unknown}`)
    facts.push({
      id: `config.bundle.${row.id}`,
      category: 'config',
      group: '产品 bundle',
      title: `${describeChanges(row.changes)}上游行 \`${row.id}\``,
      upstream: row.changes.includes('disable') ? `上游 bundle 默认启用 \`${row.id}\`。` : `上游 \`${row.id}\` 用上游默认配置。`,
      change: `产品 bundle（@tokenscowork/desktop-product）补丁里${describeChanges(row.changes)} \`${row.id}\`。`,
      why: row.comment,
      retireWhen: '产品决定；上游提供同等的公开开关或默认值改成我们要的时，改用它或删掉这一行。',
      recheck: ['上游更新后在 staging 里确认这一行的 id 仍存在（不存在时补丁静默失效）；默认值或含义变了时重新评估。'],
      tests: ['build/pipeline/packaged-verify.mjs（安装包核对产品 bundle 行）'],
      location: [bundlePatchPath],
    })
  }
  for (const plugin of product.plugins.filter(item => item.officialBase === 'builtin')) {
    const path = resolve(base, plugin.path, plugin.patch)
    if (!existsSync(path)) throw new Error(`${plugin.id}: 读不到 ${plugin.path}/${plugin.patch}（子模块未检出？git submodule update --init）`)
    const source = readFileSync(path, 'utf8')
    const patch = plugin.id === 'tokens-model-manager' ? modelBootstrap(source) : source
    for (const row of parsePatchRows(patch)) {
      if (row.unknown) throw new Error(`${plugin.id}: ${plugin.patch} 有无法识别的顶层键 ${row.unknown}`)
      if (row.changes.includes('insert')) continue
      facts.push({
        id: `config.${plugin.id}.${row.id}`,
        category: 'config',
        group: plugin.id,
        title: `${plugin.displayName} 补丁${describeChanges(row.changes)}上游行 \`${row.id}\``,
        upstream: row.changes.includes('disable') ? `上游默认启用 \`${row.id}\`。` : `上游 \`${row.id}\` 用上游默认配置。`,
        change: `内置插件 ${plugin.package} 的 ${plugin.patch} ${describeChanges(row.changes)} \`${row.id}\`（插件随安装包提供，补丁作为 bundle 层生效）。`,
        why: row.comment || '见引用它的差异点。',
        retireWhen: '随插件：插件不再改这一行，或上游默认值已经满足时。',
        recheck: ['插件 pin 或上游变化时，确认这一行的 id 与配置结构仍被上游接受。'],
        tests: [],
        location: [`${plugin.path}/${plugin.patch}`],
      })
    }
  }
  facts.push({
    id: 'config.pin.harness',
    category: 'config',
    group: '固定版本',
    title: `固定上游 ${product.harness.tag}`,
    upstream: '上游持续发布 dsh-v* 版本。',
    change: `deepseek-harness 子模块固定在 \`${product.harness.commit.slice(0, 10)}\`（${product.harness.tag}，运行时 ${product.harness.runtimeVersion}）。`,
    why: '产品覆盖按固定提交的源码写锚点；跟上游一次只改一处并逐条体检。',
    retireWhen: '一直保留。',
    recheck: ['改 pin：子模块指针 + product.json harness 段 → doctor → refresh-lock → check（build/README.md「跟上游」）。'],
    tests: ['node build/build.mjs doctor'],
    location: ['product.json', '.gitmodules'],
  })
  return facts
}

/* ----------------------------- 内置插件（c） ----------------------------- */

export function collectPluginFacts(product) {
  return product.plugins.filter(plugin => plugin.officialBase === 'builtin').map(plugin => ({
    id: `plugin.${plugin.id}`,
    category: 'plugin',
    group: plugin.id,
    title: `${plugin.displayName} ${plugin.version}`,
    upstream: '上游没有这个插件。',
    change: plugin.description,
    why: '产品功能放在插件里，不改上游源码；随安装包内置（plugins.import），也能经市场在线更新（builtins.*）。',
    retireWhen: '产品决定。',
    recheck: [`插件按宿主能力分支（next/dsh-0.2.3）维护；改 pin 后跑 \`node build/pipeline/plugin-gate.mjs contracts\` 与 \`cases\`（真实宿主）。`],
    tests: ['node build/pipeline/plugin-gate.mjs contracts', 'node build/pipeline/plugin-gate.mjs cases'],
    location: [`${plugin.path} @ ${plugin.commit.slice(0, 10)}`, ...plugin.artifact ? [`npm-tgz ${plugin.artifact.url}`] : []],
    version: plugin.version,
  }))
}

/* ----------------------------- 正文校验 ----------------------------- */

const isText = value => typeof value === 'string' && value.trim() !== ''
const pointKinds = ['product', 'workaround']
export const statuses = ['implemented', 'pending', 'upstream', 'missing', 'deferred']
const pointToken = /\[\[([A-Z]+\d+)\]\]/gu

/**
 * differences-by-feature.json 的校验：章节与差异点必填项、当前实现（implementation）、refs 指向存在的登记、
 * [[编号]] 与修改记录指向存在的差异点、每项需求都有关联和核对记录、每条登记至少被引用一次。
 */
export function validateFeatures(features, entryIds, catalogue) {
  const errors = []
  const fail = message => errors.push(`${featuresPath}: ${message}`)
  const known = new Set(entryIds)
  const used = new Set()
  const points = new Map()
  const texts = []
  const checkRefs = (where, refs, { empty = false } = {}) => {
    if (!Array.isArray(refs) || (!empty && !refs.length)) return fail(`${where} 缺少 refs`)
    for (const ref of refs) {
      if (!known.has(ref)) fail(`${where} 引用的 ${ref} 不在覆盖 / 配置 / 内置插件登记里`)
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
        points.set(point.id, point)
        for (const key of ['title', 'upstream', 'ours', 'why', 'ifUpstream']) if (!isText(point[key])) fail(`${where} 缺少 ${key}`)
        if (!pointKinds.includes(point.kind)) fail(`${where} 的 kind 只能是 ${pointKinds.join(' / ')}`)
        if (!point.requirements?.length && !isText(point.technicalScope)) fail(`${where} 需要关联产品需求或说明技术用途`)
        for (const id of point.requirements ?? []) if (!catalogue.requirements[id]) fail(`${where} 的需求 ${id} 不在 ${requirementsPath}`)
        const vs = point.implementation
        if (!vs || !statuses.includes(vs.status)) fail(`${where} 缺少 implementation.status（${statuses.join(' / ')}）`)
        else {
          if (!isText(vs.how)) fail(`${where} 缺少 implementation.how（实现方式与现状）`)
          if (vs.status === 'pending' && !isText(vs.gap)) fail(`${where} 缺少 implementation.gap（还差哪一步验证）`)
          if (['missing', 'deferred'].includes(vs.status)) {
            if (!isText(vs.gap)) fail(`${where} 缺少 implementation.gap（缺什么 / 要定什么）`)
            if (!isText(vs.fix)) fail(`${where} 缺少 implementation.fix（建议怎么补）`)
            if (!isText(vs.effort)) fail(`${where} 缺少 implementation.effort（估计改动量）`)
          }
          texts.push([where, vs.how, vs.gap ?? '', vs.fix ?? ''])
        }
        texts.push([where, point.upstream, point.ours, point.why, point.ifUpstream])
        // 上游已满足的需求可直接说明实现位置。
        // 实现不在本仓库这条分支上（如市场服务）时写 implementation.elsewhere，可以没有登记。
        checkRefs(where, point.refs, { empty: ['upstream', 'deferred', 'missing'].includes(vs?.status) || isText(vs?.elsewhere) })
      }
    }
    if (chapter.compat !== undefined) checkRows(`章 ${name} 的兼容性表`, chapter.compat.rows)
    if (!Array.isArray(chapter.log) || !chapter.log.length) fail(`章 ${name} 缺少 log（修改记录，至少一行）`)
  }
  const review = features.audit?.review
  if (!review) fail('缺少产品需求核对说明')
  else {
    const mapped = new Set([...points.values()].flatMap(point => point.requirements ?? []))
    for (const id of Object.keys(catalogue.requirements)) {
      if (!mapped.has(id)) fail(`需求 ${id} 未关联差异点`)
      if (!isText(review[id])) fail(`需求 ${id} 缺少核对说明`)
    }
    for (const id of Object.keys(review)) {
      if (!Object.hasOwn(catalogue.requirements, id)) fail(`核对说明引用未知需求 ${id}`)
    }
  }
  if (!chapterIds.size) fail('没有章节')
  for (const extra of features.extras ?? []) {
    for (const key of ['id', 'title', 'where', 'text', 'suggest']) if (!isText(extra[key])) fail(`多出来的功能 ${extra.id ?? '(无 id)'} 缺少 ${key}`)
    texts.push([`多出来的功能 ${extra.id}`, extra.text ?? '', extra.suggest ?? ''])
  }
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

/** 每条登记 → 引用它的差异点；登记的需求 = 这些差异点的需求。 */
export function pointsByEntry(features) {
  const map = new Map()
  for (const chapter of features.chapters) {
    for (const section of chapter.sections) {
      for (const point of section.points) {
        for (const ref of point.refs) map.set(ref, [...map.get(ref) ?? [], { id: point.id, title: point.title, chapter: chapter.title, requirements: point.requirements ?? [] }])
      }
    }
  }
  return map
}

/* ----------------------------- 汇总、生成与校验 ----------------------------- */

export async function collectDifferences(base = root) {
  const product = readProduct(base)
  const catalogue = readJson(base, requirementsPath)
  const errors = []
  const entries = [...await collectOverlayFacts(base, product), ...collectConfigFacts(base, product), ...collectPluginFacts(product)]
  const ids = entries.map(entry => entry.id)
  for (const id of ids) if (ids.indexOf(id) !== ids.lastIndexOf(id)) errors.push(`登记 id 重复：${id}`)
  for (const entry of entries) if (entry.category === 'config' && entry.group === '产品 bundle' && !isText(entry.why)) errors.push(`${bundlePatchPath}: ${entry.id.slice('config.bundle.'.length)} 上方没有注释——写明为什么改这一行`)
  const features = readJson(base, featuresPath)
  errors.push(...validateFeatures(features, ids, catalogue))
  const capabilities = readJson(base, 'build/modules/desktop-capabilities.json')
  errors.push(...validateCapabilities(capabilities, product, features, entries))
  const owners = pointsByEntry(features)
  for (const entry of entries) {
    entry.points = owners.get(entry.id) ?? []
    entry.requirements = [...new Set(entry.points.flatMap(point => point.requirements))].sort()
  }
  return {
    entries,
    capabilities,
    features,
    catalogue,
    errors,
    groups: {
      code: modules,
      config: [...new Set(entries.filter(entry => entry.category === 'config').map(entry => entry.group))],
      plugin: entries.filter(entry => entry.category === 'plugin').map(entry => entry.group),
    },
    upstream: { tag: product.harness.tag, commit: product.harness.commit, runtime: product.harness.runtimeVersion, version: product.product.version },
  }
}

export async function generateDifferences(base = root) {
  const model = await collectDifferences(base)
  if (model.errors.length) throw new Error(`差异登记不完整：\n${model.errors.map(error => `  - ${error}`).join('\n')}`)
  return renderDifferencesHtml(model)
}

const normalize = text => text.replace(/\r\n/gu, '\n')

/** 登记不完整或文档过期时返回说明，一致时返回空字符串。 */
export async function checkDifferences({ base = root, path = resolve(base, docsPath) } = {}) {
  let expected
  try {
    expected = await generateDifferences(base)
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

