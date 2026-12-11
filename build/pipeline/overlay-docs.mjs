/* ====================================================================
 * 覆盖说明文档生成（docs/overlays.md）
 *
 *   node build/pipeline/overlay-docs.mjs           重新生成 docs/overlays.md
 *   node build/pipeline/overlay-docs.mjs --check   文档与登记表不一致时非零退出
 *
 * 文档只从代码生成，不手改：覆盖登记 build/modules/<模块>/overlays.mjs（改动、需求、
 * 原因、删除条件）、同目录 review.json（验证证据）、模块测试文件与
 * build/modules/requirements.json（需求目录）。test:build 与 product:overlays --check
 * 都会做 --check。
 * ==================================================================== */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadOverlays, modules, phases } from './overlay-engine.mjs'
import { loadRequirements, loadReviews, overlayTargets, targetLocation } from './overlay-registry.mjs'

const root = resolve(import.meta.dirname, '..', '..')
export const docsPath = 'docs/overlays.md'
export const regenerateCommand = 'node build/pipeline/overlay-docs.mjs'

const kindNames = { customization: '产品定制', compatibility: '版本适配', workaround: '临时修复' }
const retireNames = { upstream: '上游接管即可删', linked: '随其他覆盖删除', product: '只由产品决定' }

/* ----------------------------- 归纳 ----------------------------- */

/**
 * 删除条件按文字归类：提到上游 / 宿主 / 插件自身等外部变化 → upstream；
 * 只写「随 <覆盖> 一起」→ linked；其余（品牌、商店、产品策略）→ product。
 */
export function classifyRetire(overlay, ids) {
  const linked = ids.filter(id => id !== overlay.id && overlay.retireWhen.includes(id))
  if (/上游|Desktop|DSH|pi-ai|electron-builder|宿主|插件自己|插件自身|插件原生|插件发布|登录插件/u.test(overlay.retireWhen)
    && !/仍保留|不单独删除/u.test(overlay.retireWhen)) return { type: 'upstream', linked }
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

/** 生成文档所需的全部事实；只读代码与登记，不读上游子模块。 */
export async function collectOverlayFacts(base = root) {
  const overlays = await loadOverlays(base)
  const reviews = loadReviews(base)
  const catalogue = loadRequirements(base)
  const product = JSON.parse(readFileSync(resolve(base, 'product.json'), 'utf8'))
  const ids = overlays.map(overlay => overlay.id)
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
  const facts = overlays.map(overlay => {
    const scope = perModule.get(overlay.module)
    const targets = staticTargets(overlay, product, base)
    const stagingSpecs = (targets ?? []).filter(path => /(^|\/)tests?\/|\.spec\.tsx?$/u.test(path))
    return {
      id: overlay.id,
      module: overlay.module,
      phase: overlay.phase,
      kind: overlay.kind,
      upstream: overlay.upstream,
      action: overlay.copy !== undefined ? 'copy' : overlay.run !== undefined ? 'run' : 'apply',
      conditional: overlay.when !== undefined,
      targets: targets === undefined ? undefined : [...new Set(targets.map(path => describeTarget(path, product)))],
      locations: (targets ?? []).map(path => targetLocation(path, product)),
      changes: overlay.changes,
      why: overlay.why,
      retireWhen: overlay.retireWhen,
      retire: classifyRetire(overlay, ids),
      requirements: overlay.requirements,
      tests: testsFor(overlay, { block: scope.blocks.get(overlay.id), product, ...scope }),
      stagingSpecs: stagingSpecs.map(path => describeTarget(path, product)),
      evidence: reviews[overlay.module].evidence.filter(item => item.overlays.includes(overlay.id)).map(item => evidenceExcerpt(item.verified)),
    }
  })
  return {
    facts,
    catalogue,
    upstream: {
      desktop: product.desktop.commit,
      dsh: product.desktop.deepseekHarnessCommit,
      runtime: product.desktop.runtimeVersion,
    },
  }
}

/* ----------------------------- 输出 ----------------------------- */

const cell = text => String(text).replaceAll('|', '\\|').replaceAll('\n', ' ')
const code = text => `\`${text}\``
const anchor = id => id.replaceAll('.', '-')
const link = id => `[${code(id)}](#${anchor(id)})`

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

function renderOverlay(fact, catalogue) {
  const lines = [`##### ${code(fact.id)}`, '', `<a id="${anchor(fact.id)}"></a>`, '']
  const item = (label, text) => lines.push(`- **${label}**：${text}`)
  item('模块 · 阶段 · 类型', `${fact.module} · ${fact.phase} · ${kindNames[fact.kind]}（${fact.kind}）${fact.conditional ? ' · 条件启用' : ''}`)
  item('上游输入', fact.upstream.map(code).join('、'))
  item('修改目标', fact.targets === undefined
    ? '按上游 workspaces 动态展开（`yarn product:overlays --file <路径>` 可查）'
    : fact.targets.length ? fact.targets.map(code).join('、') : '无（只依赖产品输入）')
  item('改动', fact.changes)
  item('需求', fact.requirements.map(id => `${id} ${catalogue.requirements[id]}`).join('；'))
  item('原因', fact.why)
  item('删除条件', `${fact.retireWhen}（${retireNames[fact.retire.type]}${fact.retire.linked.length ? `；关联 ${fact.retire.linked.map(link).join('、')}` : ''}）`)
  lines.push('- **升级复查**：')
  for (const step of recheckSteps(fact)) lines.push(`  - ${step}`)
  const tests = [...fact.tests.map(code), ...fact.stagingSpecs.map(path => `${code(path)}（staging Vitest）`)]
  item('测试', tests.length ? tests.join('、') : '**无构建测试**')
  if (fact.evidence.length) {
    lines.push('- **验证证据**（review.json）：')
    for (const text of fact.evidence) lines.push(`  - ${text}`)
  } else item('验证证据', '**review.json 没有记录**')
  lines.push('')
  return lines
}

const upgradeChecklist = [
  '## 上游升级检查清单（必做）',
  '',
  '升级 Desktop 子模块（`product.json` 的 `desktop.commit`）、DSH（`deepseekHarnessCommit` / `runtimeVersion`）或内置插件 pin 时，按顺序做完，不跳步。目的有两个：找出**上游已经实现、可以删掉**的覆盖，以及找出**会把上游新功能盖住**的覆盖。',
  '',
  '1. **改 pin 之前先预检**：`git -C desktop fetch origin` 后运行 `yarn product:overlays --upstream-diff desktop=<候选提交> [dsh=<候选提交>] [plugin:<id>=<候选提交>]`。它不改 pin、不装配，把被覆盖文件的当前版与候选版取进临时目录逐条试跑源码覆盖：',
  '   - `✖` 锚点失配：上游改了这段代码，覆盖要改写；',
  '   - `○` 无变化：上游可能已经实现了同一行为——对照该条的「删除条件」，成立就删除覆盖（连同转换函数、测试与 review.json 里的引用）；',
  '   - `⚠` 片段：上游改动落在覆盖改动处附近（`≈` 表示该条依赖前一条，范围按整条链估计），逐个判断上游是否新增了功能而我们的覆盖会盖住或绕开它（同类开关、更新入口、文案、菜单项、路由）；`--all-hunks` 显示其余片段全文；',
  '   - 「整文件替换」：上游对该文件的任何改动都会被产品版本盖住，逐条看；',
  '   - 已安装 npm 包：DSH 包列出包源码目录的改动统计，第三方包（pi-ai、app-builder-lib 等）用 `npm diff` 比较新旧版本里被覆盖的文件。',
  '2. **改 pin 后跑体检**：`yarn product:overlays --doctor` 真实装配一次（含 installed / plugins / configure 阶段与已编译 npm 包），处理全部 ✖ 与 ○；`◌` / `·` 需 `yarn product:check-desktop` 完整装配后再判。',
  '3. **逐条评估删除条件**：对下文每一条覆盖读「删除条件」，按新上游判断是否已成立——不只看 ○。产品定制要看上游是否提供了可替代的公开配置；临时修复在临时 staging 停用该条，用同一失败案例验证上游已修复后才删。「只由产品决定」的条目不因上游升级删除，但仍要看 ⚠ 片段。',
  '4. **记录决定**：每条「保留 / 改写 / 删除」的结论与证据写进对应模块 `review.json` 的 `evidence`，`baseline` 更新为新 pin；然后运行 `node build/pipeline/overlay-docs.mjs` 重新生成本文。',
  '5. **回归**：`yarn test:build`、`yarn product:overlays --check`（含本文是否过期）、`yarn product:check`，以及[上游升级检查指南](upstream-upgrade.md)第 4 节的平台验收。',
  '',
  '新增覆盖时，登记必须带 `changes`（改了上游什么，一句话）、`requirements`（需求编号，见 `build/modules/requirements.json`）、`why` 与 `retireWhen`，缺任一项或本文未重新生成，`yarn test:build` 与 `yarn product:overlays --check` 都会失败。',
  '',
]

/** 把事实渲染为 Markdown（\n 换行，结尾一个换行）。 */
export function renderOverlayDocs({ facts, catalogue, upstream }) {
  const lines = [
    '# 上游覆盖说明',
    '',
    `> 由 \`${regenerateCommand}\` 从 \`build/modules/*/overlays.mjs\`、各模块 \`review.json\`、模块测试与 \`build/modules/requirements.json\` 生成，**不要手改**；登记变了而本文没重新生成时，\`yarn test:build\` 与 \`yarn product:overlays --check\` 失败。`,
    '',
    `TokensCowork 不改上游子模块，而是在装配目录 \`.build/desktop\` 里按登记的覆盖（overlay）改写上游 Desktop / DSH / 内置插件。本文逐条说明每个覆盖改了上游什么、为了哪条用户需求、什么时候可以删、上游升级后怎么复查。当前上游基线：Desktop \`${upstream.desktop.slice(0, 10)}\`，DSH \`${upstream.dsh.slice(0, 10)}\`（运行时 ${upstream.runtime}）。`,
    '',
    '## 概览',
    '',
    `共 ${facts.length} 条覆盖。删除条件按文字归类为「${retireNames.upstream}」「${retireNames.linked}」「${retireNames.product}」；「无构建测试」指本模块没有 \`.test.mjs\` 直接调用该条的转换函数、引用它复制的文件或按模块阶段整体执行它，也没有改写或加入 staging 用例。`,
    '',
    `| 模块 | 覆盖 | ${phases.join(' | ')} | 产品定制 | 版本适配 | 临时修复 | 无删除条件 | ${retireNames.product} | 无构建测试 | 无验证证据 |`,
    `|---|---:|${phases.map(() => '---:').join('|')}|---:|---:|---:|---:|---:|---:|---:|`,
  ]
  const row = (label, items) => {
    const count = predicate => items.filter(predicate).length
    lines.push(`| ${label} | ${items.length} | ${phases.map(phase => count(fact => fact.phase === phase)).join(' | ')} | ${
      count(fact => fact.kind === 'customization')} | ${count(fact => fact.kind === 'compatibility')} | ${count(fact => fact.kind === 'workaround')} | ${
      count(fact => !fact.retireWhen.trim())} | ${count(fact => fact.retire.type === 'product')} | ${
      count(fact => !fact.tests.length && !fact.stagingSpecs.length)} | ${count(fact => !fact.evidence.length)} |`)
  }
  for (const module of modules) row(module, facts.filter(fact => fact.module === module))
  row('**合计**', facts)
  lines.push('')
  const list = (title, items, describe) => {
    lines.push(`**${title}（${items.length}）**${items.length ? '' : '：无'}`, '')
    if (!items.length) return
    for (const fact of items) lines.push(`- ${link(fact.id)}：${describe(fact)}`)
    lines.push('')
  }
  list('没有删除条件的覆盖', facts.filter(fact => !fact.retireWhen.trim()), () => '')
  list('只由产品决定删除的覆盖（上游升级不会让它们过时，但仍要看 ⚠ 片段）', facts.filter(fact => fact.retire.type === 'product'), fact => fact.retireWhen)
  list('没有构建测试的覆盖', facts.filter(fact => !fact.tests.length && !fact.stagingSpecs.length), fact => fact.changes)
  list('review.json 没有验证证据的覆盖', facts.filter(fact => !fact.evidence.length), fact => fact.changes)
  lines.push(...upgradeChecklist)

  lines.push('## 按需求分类的覆盖', '', '每条覆盖写在它的第一个需求下；其余需求下列「另见」。', '')
  for (const [category, name] of Object.entries(catalogue.categories)) {
    const ids = Object.keys(catalogue.requirements).filter(id => id.startsWith(category) && facts.some(fact => fact.requirements.includes(id)))
    if (!ids.length) continue
    lines.push(`### ${category}. ${name}`, '')
    for (const id of ids) {
      lines.push(`<a id="req-${id.toLowerCase()}"></a>`, '', `#### ${id} ${catalogue.requirements[id]}`, '')
      const primary = facts.filter(fact => fact.requirements[0] === id)
      const secondary = facts.filter(fact => fact.requirements.slice(1).includes(id))
      if (secondary.length) lines.push(`另见：${secondary.map(fact => `${link(fact.id)}（${fact.changes}）`).join('；')}`, '')
      for (const fact of primary) lines.push(...renderOverlay(fact, catalogue))
    }
  }

  lines.push('## 附录：按模块索引', '', '| 覆盖 | 阶段 | 类型 | 需求 | 删除归类 | 测试 | 改动 |', '|---|---|---|---|---|---:|---|')
  for (const module of modules) {
    for (const fact of facts.filter(item => item.module === module)) {
      lines.push(`| ${link(fact.id)} | ${fact.phase} | ${kindNames[fact.kind]} | ${fact.requirements.join(' ')} | ${retireNames[fact.retire.type]} | ${
        fact.tests.length + fact.stagingSpecs.length} | ${cell(fact.changes)} |`)
    }
  }
  lines.push('')
  return lines.join('\n')
}

/* ----------------------------- 生成与校验 ----------------------------- */

export async function generateOverlayDocs(base = root) {
  return renderOverlayDocs(await collectOverlayFacts(base))
}

const normalize = text => text.replace(/\r\n/gu, '\n')

/** 文档过期时返回说明，一致时返回空字符串。 */
export async function checkOverlayDocs({ base = root, path = resolve(base, docsPath) } = {}) {
  const expected = await generateOverlayDocs(base)
  if (!existsSync(path)) return `${docsPath} 不存在：运行 ${regenerateCommand} 生成`
  if (normalize(readFileSync(path, 'utf8')) === expected) return ''
  const actual = normalize(readFileSync(path, 'utf8')).split('\n')
  const wanted = expected.split('\n')
  const line = wanted.findIndex((text, index) => text !== actual[index])
  return `${docsPath} 与覆盖登记不一致（第 ${line + 1} 行起），运行 ${regenerateCommand} 重新生成后提交`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const stale = await checkOverlayDocs()
    if (stale) {
      console.error(stale)
      process.exitCode = 1
    } else console.log(`${docsPath} 与覆盖登记一致。`)
  } else {
    writeFileSync(resolve(root, docsPath), await generateOverlayDocs())
    console.log(`已生成 ${docsPath}`)
  }
}
