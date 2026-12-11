/* ====================================================================
 * 「与上游的差异」HTML 渲染
 * 输入 upstream-differences.mjs 汇总的事实，输出单个自带样式与脚本的页面：
 * 离线（file://）可开、无外部资源、无时间戳，同样的登记永远生成同样的字节。
 *
 * 版式按常见文档站：顶栏 + 左侧可折叠目录（搜索、筛选、滚动高亮当前位置；
 * 窄屏收成顶部抽屉）+ 限宽正文。章节：1 概览 · 2… 按产品功能分章（每个差异点
 * 上游 / 我们 / 原因 / 上游改了怎么办 / 实现，章末兼容性表与修改记录）·
 * 上游更新时怎么检查 · 附录 A 代码改动明细（三类登记，按模块 / 插件分组）·
 * 附录 B 构建与测试适配 · 附录 C 按需求查。
 * ==================================================================== */

export const categoryNames = { code: '改了上游代码', config: '改了上游配置', plugin: '我们插件里绕开上游的做法' }
const pointKindNames = { product: '产品决定', workaround: '绕开上游问题' }
const appendixNumbers = { code: 'A.1', config: 'A.2', plugin: 'A.3' }
const categoryShort = { code: '上游代码', config: '上游配置', plugin: '插件绕行' }
const categoryHints = {
  code: '装配时改写上游 Desktop / DSH / 插件副本里的文件（覆盖，登记在 build/modules/<模块>/overlays.mjs）。',
  config: '不改上游代码，只用产品配置改变上游行为：插件补丁里停用 / 改配置 / 新增的上游行、固定的上游版本、产品依赖与锁文件（登记在 build/modules/config-differences.json）。',
  plugin: '内置插件代码里为上游的默认值或行为做的绕行（登记在 build/modules/plugin-workarounds.json）。',
}
const kindNames = { customization: '产品定制', compatibility: '版本适配', workaround: '临时修复' }
const retireNames = { upstream: '上游接管即可删', linked: '随其他差异删除', product: '只由产品决定' }
const actionNames = { apply: '改写上游文件（锚点替换）', copy: '用产品文件整文件替换 / 新增', run: '生成型步骤（二进制资产等）' }
const flagNames = { notest: '没有测试', noevidence: '没有证据', product: '只由产品决定删除', stale: '需复查' }

/* ----------------------------- 文本 ----------------------------- */

export const escapeHtml = text => String(text)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

/** 转义后把 `代码` 变成 <code>，把 **粗体** 变成 <strong>。 */
export const inline = text => escapeHtml(text)
  .replace(/`([^`]+)`/gu, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/gu, '<strong>$1</strong>')

/** 正文写法：inline 之外，把 [[M5]] 变成指向差异点的链接。 */
export const rich = text => inline(text).replace(/\[\[([A-Z]+\d+)\]\]/gu, '<a class="pref" href="#$1">$1</a>')

const list = (items, render = inline) => items.length === 1
  ? `<p>${render(items[0])}</p>`
  : `<ul>${items.map(item => `<li>${render(item)}</li>`).join('')}</ul>`

/** 第一句（到反引号外的第一个「。」或「；」为止），作条目标题。 */
export function firstSentence(text) {
  let code = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (char === '`') code = !code
    else if (!code && (char === '。' || char === '；')) return text.slice(0, index)
  }
  return text.replace(/[。；]\s*$/u, '')
}

/** 目录与分组的锚点：类别 + 模块 / 插件名。 */
export const groupAnchor = (category, name) => `group-${category}-${name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '')}`

/** 目录里的条目短名：去掉模块 / 插件前缀。 */
function shortId(entry) {
  const prefix = entry.category === 'code' ? `${entry.group}.` : entry.category === 'plugin' ? `plugin.${entry.group}.` : 'config.'
  return entry.id.startsWith(prefix) ? entry.id.slice(prefix.length) : entry.id
}

const chevron = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'

/* ----------------------------- 条目 ----------------------------- */

/** 条目的筛选标记：无测试、无证据、只由产品决定删除、插件版本已变需复查。 */
export function entryFlags(entry) {
  const flags = []
  if (!entry.tests.length) flags.push('notest')
  if (!entry.evidence.length) flags.push('noevidence')
  if (entry.retire.type === 'product') flags.push('product')
  if (entry.stale) flags.push('stale')
  return flags
}

function upstreamText(entry) {
  if (entry.category !== 'code') return list([entry.upstream])
  const inputs = `上游输入 ${entry.inputs.map(input => `<code>${escapeHtml(input)}</code>`).join('、')}。`
  if (entry.targets === undefined) return `<p>${inputs}被改的文件按上游 package.json 的 workspaces 展开（<code>yarn product:overlays --file &lt;路径&gt;</code> 可查）；上游原样行为即这些文件未经改动的内容。</p>`
  if (!entry.targets.length) return `<p>${inputs}不改上游文件，只依赖产品输入。</p>`
  return `<p>${inputs}上游原样行为见这些文件未经改动的内容：</p>${list(entry.targets.map(target => `\`${target}\``))}`
}

function changeText(entry) {
  if (entry.category !== 'code') return list([entry.change])
  const how = `${entry.phase} 阶段 · ${actionNames[entry.action]} · ${kindNames[entry.kind]}${entry.conditional ? ' · 条件启用' : ''}`
  return `<p>${inline(entry.change)}</p><p class="note">${escapeHtml(how)}</p>`
}

function whyText(entry, catalogue) {
  const requirements = entry.requirements.map(id => `<li><a class="req" href="#req-${escapeHtml(id)}">${escapeHtml(id)}</a> ${escapeHtml(catalogue.requirements[id])}</li>`).join('')
  return `<p>${inline(entry.why)}</p><ul class="reqs">${requirements}</ul>`
}

function retireText(entry) {
  const linked = entry.retire.linked.length
    ? `；关联 ${entry.retire.linked.map(id => `<a href="#${escapeHtml(id)}"><code>${escapeHtml(id)}</code></a>`).join('、')}`
    : ''
  return `<p>${inline(entry.retireWhen)}</p><p class="note">归类：${retireNames[entry.retire.type]}${linked}</p>`
}

function testsText(entry) {
  const parts = []
  const prefix = entry.category === 'plugin' ? `${entry.pluginPath}/` : ''
  parts.push(entry.tests.length
    ? `<p class="label">测试</p>${list(entry.tests.map(test => `\`${prefix}${test}\``))}`
    : '<p class="label">测试</p><p class="warn">没有测试</p>')
  if (entry.cases?.length) parts.push(`<p class="note">用例：${entry.cases.map(id => `<code>${escapeHtml(id)}</code>`).join(' ')}</p>`)
  parts.push(entry.evidence.length
    ? `<details class="evidence"><summary>证据（${entry.evidence.length} 条）</summary>${list(entry.evidence)}</details>`
    : `<p class="label">证据</p><p class="warn">${entry.category === 'code' ? 'review.json 没有记录' : '没有记录'}</p>`)
  return parts.join('')
}

function locationText(entry) {
  const items = entry.category === 'plugin'
    ? [...entry.files.map(file => `\`${entry.pluginPath}/${file}\``), `符号：${entry.symbol}`, ...entry.location ?? []]
    : entry.location.map(item => /\s/u.test(item) || item.includes('`') ? item : `\`${item}\``)
  const watched = (entry.watch ?? []).map(watch => `上游依据 \`${watch}\``)
  const derived = (entry.derived ?? []).map(item => `${item.text}（推导项 \`${item.key}\`）`)
  return list([...items, ...watched, ...derived])
}

function tags(entry) {
  const items = [
    ...(entry.points ?? []).map(point => `<a class="tag point-link" href="#${escapeHtml(point.id)}" title="${escapeHtml(point.chapter)}：${escapeHtml(point.title)}">${escapeHtml(point.id)} ${escapeHtml(point.chapter)}</a>`),
    `<span class="tag cat cat-${entry.category}">${escapeHtml(categoryShort[entry.category])}</span>`,
    `<span class="tag">${escapeHtml(entry.group)}</span>`,
  ]
  if (entry.category === 'code') items.push(`<span class="tag">${escapeHtml(entry.phase)}</span>`, `<span class="tag">${escapeHtml(kindNames[entry.kind])}</span>`)
  if (entry.category === 'plugin') {
    items.push(entry.stale
      ? `<span class="tag warn">核对于 ${escapeHtml(entry.checkedVersion)}，当前 ${escapeHtml(entry.currentVersion)}：需复查</span>`
      : `<span class="tag">核对于 ${escapeHtml(entry.checkedVersion)}</span>`)
  }
  for (const id of entry.requirements) items.push(`<a class="tag req" href="#req-${escapeHtml(id)}">${escapeHtml(id)}</a>`)
  if (!entry.tests.length) items.push('<span class="tag warn">没有测试</span>')
  if (!entry.evidence.length) items.push('<span class="tag warn">没有证据</span>')
  if (entry.retire.type === 'product') items.push('<span class="tag muted">只由产品决定删除</span>')
  return items.join('')
}

function renderEntry(entry, catalogue) {
  const title = firstSentence(entry.category === 'code' ? entry.change : entry.title)
  const rows = [
    ['上游原本怎样', upstreamText(entry)],
    ['我们改成什么', changeText(entry)],
    ['为什么', whyText(entry, catalogue)],
    ['什么时候可以去掉', retireText(entry)],
    ['上游更新后检查什么', list(entry.recheck)],
    ['测试与证据', testsText(entry)],
    ['位置', locationText(entry)],
  ]
  const id = escapeHtml(entry.id)
  return [
    `<article class="entry" id="${id}" data-toc-target data-cat="${entry.category}" data-group="${escapeHtml(entry.group)}" data-req="${entry.requirements.join(' ')}" data-flags="${entryFlags(entry).join(' ')}">`,
    `<h4><code class="eid">${id}</code><span class="etitle">${inline(title)}</span><a class="anchor" href="#${id}" aria-label="链接到 ${id}">#</a></h4>`,
    `<div class="tags">${tags(entry)}</div>`,
    `<dl class="facts">${rows.map(([label, body]) => `<div class="row"><dt>${label}</dt><dd>${body}</dd></div>`).join('')}</dl>`,
    '</article>',
  ].join('\n')
}

/* ----------------------------- 差异点（正文） ----------------------------- */

const entryTitle = entry => firstSentence(entry.category === 'code' ? entry.change : entry.title)

/** 「实现」一栏：每条登记的链接、类别与一句话。 */
function refList(refs, byId) {
  return `<ul class="refs">${refs.map(ref => {
    const entry = byId.get(ref)
    return `<li><a href="#${escapeHtml(ref)}"><code>${escapeHtml(ref)}</code></a><span class="tag cat cat-${entry.category}">${escapeHtml(categoryShort[entry.category])}</span><span class="rtitle">${inline(entryTitle(entry))}</span></li>`
  }).join('')}</ul>`
}

/** 差异点的筛选属性取它引用的全部登记：任一条命中即显示。 */
function pointData(point, byId) {
  const refs = point.refs.map(ref => byId.get(ref))
  const union = values => [...new Set(values)].join(' ')
  return {
    req: union(refs.flatMap(entry => entry.requirements)),
    flags: union(refs.flatMap(entry => entryFlags(entry))),
    stale: refs.filter(entry => entry.stale),
  }
}

function renderPoint(point, byId) {
  const data = pointData(point, byId)
  const tags = [
    `<span class="tag kind-${point.kind}">${pointKindNames[point.kind]}</span>`,
    point.upgrade ? '<span class="tag warn">升级上游时必查</span>' : '',
    ...data.stale.map(entry => `<a class="tag warn" href="#${escapeHtml(entry.id)}">插件已从 ${escapeHtml(entry.checkedVersion)} 变为 ${escapeHtml(entry.currentVersion)}：需复查</a>`),
  ].filter(Boolean)
  const rows = [
    ['上游', point.upstream],
    ['我们', point.ours],
    ['原因', point.why],
    ['上游改了怎么办', point.ifUpstream],
  ]
  const id = escapeHtml(point.id)
  return [
    `<article class="entry point" id="${id}" data-toc-target data-req="${data.req}" data-flags="${data.flags}">`,
    `<h4><span class="pid">${id}</span><span class="etitle">${inline(point.title)}</span><a class="anchor" href="#${id}" aria-label="链接到 ${id}">#</a></h4>`,
    `<div class="tags">${tags.join('')}</div>`,
    `<dl class="facts">${rows.map(([label, text]) => `<div class="row"><dt>${label}</dt><dd><p>${rich(text)}</p></dd></div>`).join('')}`,
    `<div class="row impl"><dt>实现</dt><dd>${refList(point.refs, byId)}</dd></div></dl>`,
    '</article>',
  ].join('\n')
}

/** 兼容性表 / 附录 B 的行：做了什么、上游改了怎么办、对应登记。 */
function rowsTable(rows, byId) {
  const body = rows.map(row => `<tr><td>${rich(row.text)}</td><td>${rich(row.ifUpstream)}</td><td class="links">${row.refs.map(ref => `<a href="#${escapeHtml(ref)}" title="${escapeHtml(entryTitle(byId.get(ref)).replaceAll('`', ''))}">${escapeHtml(ref)}</a>`).join(' ')}</td></tr>`)
  return `<div class="tablewrap"><table class="rows"><colgroup><col class="c-what"><col class="c-if"><col></colgroup><thead><tr><th>做了什么</th><th>上游改了怎么办</th><th>附录 A</th></tr></thead><tbody>\n${body.join('\n')}\n</tbody></table></div>`
}

function logTable(log) {
  const body = log.map(item => `<tr><td>${escapeHtml(item.date)}</td><td>${escapeHtml(item.version)}</td><td>${rich(item.text)}</td><td class="links">${(item.points ?? []).map(id => `<a href="#${escapeHtml(id)}">${escapeHtml(id)}</a>`).join(' ') || '<span class="none">—</span>'}</td></tr>`)
  return `<div class="tablewrap"><table class="log"><colgroup><col class="c-date"><col class="c-ver"><col><col class="c-pts"></colgroup><thead><tr><th>日期</th><th>版本</th><th>修改</th><th>差异点</th></tr></thead><tbody>\n${body.join('\n')}\n</tbody></table></div>`
}

const allPoints = chapter => chapter.sections.flatMap(section => section.points)

/* ----------------------------- 检查步骤 ----------------------------- */

const commands = lines => `<pre><code>${lines.map(escapeHtml).join('\n')}</code></pre>`

const marks = [
  ['✔', '覆盖在候选提交上仍生效', '仍要看下面的 ⚠ 片段'],
  ['○', '覆盖跑完没有任何变化：上游可能已经实现了同一行为', '对照条目的「什么时候可以去掉」，成立就删除覆盖（连同转换函数、测试与 review.json 里的引用）'],
  ['✖', '锚点失配：上游改了这段代码', '改写覆盖，并重新判断上游新代码是否已经解决问题'],
  ['⚠', '上游改动落在覆盖改动处附近；<code>≈</code> 表示该条依赖前一条，范围按整条链估计', '逐个判断上游是否新增了功能而我们的修改会盖住或绕开它（同类开关、更新入口、文案、菜单项、路由）；<code>--all-hunks</code> 显示其余片段全文'],
  ['整文件替换', '上游对该文件的任何改动都会被产品版本盖住', '逐条看，必要时把上游改动并进产品文件'],
  ['?', '当前 pin 上也无法在源码上试跑（依赖装配步骤或其他输入）', '以改 pin 后的 <code>--doctor</code> 为准'],
  ['已安装 npm 包', 'installed 阶段改的是编译后的包', 'DSH 包看包源码目录的改动统计；第三方包（pi-ai、app-builder-lib 等）用 <code>npm diff</code> 比较新旧版本'],
  ['△ 上游依据有改动', '配置差异或插件绕行登记的上游依据文件（<code>watch</code>）在两次提交之间变了', '打开对应条目，按「上游更新后检查什么」核对上游默认值 / 行为是否变了；变了就改写或删除我们的做法'],
  ['需复查', '与这个输入相关的配置差异与插件绕行（无法自动试跑）', '逐条按「上游更新后检查什么」核对'],
]

const steps = [
  {
    title: '改 pin 之前先预检',
    body: `${commands(['git -C desktop fetch origin', 'yarn product:overlays --upstream-diff desktop=<候选提交> [dsh=<候选提交>] [plugin:<id>=<候选提交>]'])}<p>它不改 pin、不装配，把被改写的上游文件在当前 pin 与候选提交两个版本取进临时目录逐条试跑，并在每个输入的末尾列出本页对应条目的链接（<code>docs/upstream-differences.html#&lt;id&gt;</code>）。结果标记：</p>
<div class="tablewrap"><table class="marks"><thead><tr><th>结果</th><th>含义</th><th>怎么处理</th></tr></thead><tbody>
${marks.map(([mark, meaning, action]) => `<tr><td class="mark">${mark}</td><td>${meaning}</td><td>${action}</td></tr>`).join('\n')}
</tbody></table></div>`,
  },
  {
    title: '改 pin 后跑体检',
    body: `${commands(['yarn product:overlays --doctor'])}<p>真实装配一次（含 installed / plugins / configure 阶段与已编译 npm 包），处理全部 ✖ 与 ○；<code>◌</code> / <code>·</code> 需 <code>yarn product:check-desktop</code> 完整装配后再判。</p>`,
  },
  {
    title: '逐条评估删除条件',
    body: '<p>三类差异都按新上游判断「什么时候可以去掉」是否已成立——不只看 ○。产品定制看上游是否提供了可替代的公开配置；临时修复与插件绕行在临时 staging 停用该条（或去掉插件里的绕行），用同一失败案例验证上游已修复后才删。「只由产品决定」的条目不因上游升级删除，但仍要看 ⚠ 片段。</p>',
  },
  {
    title: '记录决定',
    body: `<p>每条「保留 / 改写 / 删除」的结论与证据写回登记——覆盖写进对应模块 <code>review.json</code> 的 <code>evidence</code> 并把 <code>baseline</code> 更新为新 pin；配置差异写进 <code>build/modules/config-differences.json</code> 该条的 <code>evidence</code>；插件绕行写进 <code>build/modules/plugin-workarounds.json</code> 该条的 <code>evidence</code> 并把 <code>checkedVersion</code> 改成复查过的插件版本。然后重新生成本页：</p>${commands(['yarn product:upstream-differences'])}`,
  },
  {
    title: '回归',
    body: `${commands(['yarn test:build', 'yarn product:overlays --check', 'yarn product:check'])}<p><code>--check</code> 含登记完整性与本页是否过期；另做<a href="upstream-upgrade.md">上游升级检查指南</a>第 4 节的平台验收。</p>`,
  },
]

const checklist = [
  '<div class="callout"><p>升级 Desktop 子模块（<code>product.json</code> 的 <code>desktop.commit</code>）、DSH（<code>deepseekHarnessCommit</code> / <code>runtimeVersion</code>）或内置插件 pin 时，按顺序做完，不跳步。目的有两个：找出<strong>上游已经实现、可以删掉</strong>的差异，以及找出<strong>会把上游新功能盖住</strong>的差异。</p></div>',
  `<ol class="steps">${steps.map(step => `<li><h3>${step.title}</h3>${step.body}</li>`).join('\n')}</ol>`,
  '<h3>新增差异时必须登记</h3>',
  '<p>先在 <code>build/modules/differences-by-feature.json</code> 里找到对应的功能章：是已有差异点的一部分，就把新登记的 id 加进它的 <code>refs</code> 并按需改写四行说明；是新的差异，就按本章编号加一个差异点。同时在该章 <code>log</code> 加一行修改记录（新的在上）。只为构建或测试跑通的改动写进附录 B。每条登记都必须被引用，否则检查失败。</p>',
  '<p>登记本身：覆盖写 <code>changes</code>、<code>requirements</code>、<code>why</code>、<code>retireWhen</code>；配置差异与插件绕行另写 <code>upstream</code>（上游原本怎样）、<code>change</code>、<code>recheck</code>（上游更新后检查什么）、<code>location</code>。插件补丁里新出现的上游行（停用、改配置或新增）、新的运行时依赖或 pin 都会被自动推导出来，没有登记认领时 <code>yarn test:build</code> 与 <code>yarn product:overlays --check</code> 失败；本页没重新生成也一样。</p>',
].join('\n')

/* ----------------------------- 概览 ----------------------------- */

/**
 * 「需要注意」：从登记文字里挑出需要人留意的条目——
 * 升级到某个上游版本时默认值会变（复查步骤写了「升到 x.y」），删除条件已成立（「已可删」），
 * 插件版本已变需复查。
 */
export function attentionItems(entries) {
  const items = []
  for (const entry of entries) {
    for (const step of entry.recheck) {
      if (/升到\s*(?:DSH\s*)?\d+\.\d+/u.test(step)) items.push({ id: entry.id, kind: '上游升级时', text: step })
    }
  }
  for (const entry of entries) {
    if (/^已可删/u.test(entry.retireWhen)) items.push({ id: entry.id, kind: '现在可删', text: entry.retireWhen })
  }
  for (const entry of entries) {
    if (entry.stale) items.push({ id: entry.id, kind: '需复查', text: `插件已从核对过的 ${entry.checkedVersion} 变为 ${entry.currentVersion}，按「上游更新后检查什么」复查后更新 checkedVersion。` })
  }
  return items
}

/* ----------------------------- 样式 ----------------------------- */

const light = '--bg:#ffffff;--bg-soft:#f8f8f7;--surface:#ffffff;--hover:#efefec;--line:#e6e5e1;--line-strong:#d4d3ce;--text:#1c1c1a;--text-2:#45443f;--muted:#76746d;--accent:#2457c5;--accent-soft:#e8eefb;--warn:#a1470d;--warn-soft:#fbefe4;--code-bg:#f2f1ee;--chip:#f0efec;--cat-code:#2457c5;--cat-config:#0f7a5a;--cat-plugin:#8344c0;--shadow:0 12px 32px rgba(20,20,15,.14);color-scheme:light'
const dark = '--bg:#151614;--bg-soft:#191a18;--surface:#1d1e1c;--hover:#262825;--line:#2d2f2b;--line-strong:#3b3d38;--text:#ebebe6;--text-2:#c9c9c2;--muted:#9c9c94;--accent:#8eabff;--accent-soft:#222b42;--warn:#f0a868;--warn-soft:#382a1d;--code-bg:#242522;--chip:#262724;--cat-code:#8eabff;--cat-config:#5ccfa6;--cat-plugin:#c9a0f0;--shadow:0 12px 32px rgba(0,0,0,.5);color-scheme:dark'

const styles = `
:root{${light};--topbar:56px;--side:288px;--s1:4px;--s2:8px;--s3:12px;--s4:16px;--s5:24px;--s6:32px;--s7:48px;--s8:64px;--mono:ui-monospace,SFMono-Regular,"Cascadia Mono",Menlo,Consolas,monospace}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){${dark}}}
:root[data-theme="dark"]{${dark}}
*{box-sizing:border-box}
html{scroll-padding-top:calc(var(--topbar) + var(--s4))}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.7 "Noto Sans SC","PingFang SC","Microsoft YaHei",system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-text-size-adjust:100%}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
code{font-family:var(--mono);font-size:.86em;background:var(--code-bg);padding:.1em .35em;border-radius:4px;overflow-wrap:anywhere}
pre{background:var(--code-bg);border-radius:8px;padding:var(--s3) var(--s4);overflow-x:auto;margin:var(--s3) 0;font-size:13px;line-height:1.6}
pre code{background:none;padding:0;font-size:inherit;overflow-wrap:normal;white-space:pre}
button,select,input{font:inherit;color:inherit}
[hidden]{display:none!important}
/* 顶栏 */
.topbar{position:sticky;top:0;z-index:30;height:var(--topbar);display:flex;align-items:center;gap:var(--s3);padding:0 var(--s5);background:var(--bg);border-bottom:1px solid var(--line)}
.brand{font-weight:700;font-size:16px;color:var(--text);white-space:nowrap}
.brand:hover{text-decoration:none}
.baseline{color:var(--muted);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.spacer{flex:1}
.btn{border:1px solid var(--line-strong);background:var(--surface);border-radius:8px;padding:4px 12px;font-size:13.5px;cursor:pointer;white-space:nowrap}
.btn:hover{background:var(--hover)}
.menu{display:none}
/* 两栏 */
.layout{display:grid;grid-template-columns:var(--side) minmax(0,1fr)}
.sidebar{position:sticky;top:var(--topbar);height:calc(100vh - var(--topbar));display:flex;flex-direction:column;background:var(--bg-soft);border-right:1px solid var(--line)}
.side-tools{padding:var(--s4) var(--s4) var(--s2);display:flex;flex-direction:column;gap:var(--s2)}
.search{width:100%;border:1px solid var(--line-strong);background:var(--surface);border-radius:8px;padding:6px 10px;font-size:14px}
.search:focus,.filter-panel select:focus{outline:2px solid var(--accent-soft);border-color:var(--accent)}
.filter-panel{font-size:13.5px}
.filter-panel>summary{cursor:pointer;color:var(--text-2);padding:2px 0;list-style:none;display:flex;align-items:center;gap:6px}
.filter-panel>summary::-webkit-details-marker{display:none}
.filter-panel>summary svg{transition:transform .15s}
.filter-panel[open]>summary svg{transform:rotate(90deg)}
.filter-panel .badge{background:var(--accent);color:var(--bg);border-radius:999px;font-size:11px;padding:0 6px;line-height:17px}
.filter-body{display:flex;flex-direction:column;gap:6px;padding:var(--s2) 0 var(--s1) 20px}
.filter-body label{display:flex;gap:6px;align-items:center;cursor:pointer}
.filter-body select{width:100%;border:1px solid var(--line-strong);background:var(--surface);border-radius:6px;padding:3px 6px;font-size:13px}
.filter-foot{display:flex;align-items:center;justify-content:space-between;gap:var(--s2);color:var(--muted);font-size:12.5px}
.linkish{border:0;background:none;color:var(--accent);cursor:pointer;padding:0;font-size:12.5px}
.toc-scroll{flex:1;overflow-y:auto;padding:var(--s1) var(--s3) var(--s6);overscroll-behavior:contain}
.toc ol{list-style:none;margin:0;padding:0}
.toc li>ol{display:none;margin:2px 0 4px 14px;padding-left:6px;border-left:1px solid var(--line)}
.toc li.open>ol{display:block}
.toc-row{display:flex;align-items:center;border-radius:6px}
.toc-row:hover{background:var(--hover)}
.toc a{flex:1;min-width:0;display:block;padding:4px 8px;color:var(--text-2);font-size:14px;line-height:1.45;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border-radius:6px}
.toc a:hover{text-decoration:none}
.toc>ol>li{margin-top:2px}
.toc>ol>li>.toc-row>a{font-weight:600;color:var(--text)}
.toc .num{display:inline-block;min-width:1.4em;color:var(--muted);font-variant-numeric:tabular-nums;font-weight:500}
.toc .count{color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums;padding:0 4px}
.toc-toggle{flex:none;display:grid;place-items:center;width:24px;height:24px;margin-right:2px;border:0;background:none;color:var(--muted);border-radius:4px;cursor:pointer;padding:0}
.toc-toggle:hover{background:var(--line);color:var(--text)}
.toc-toggle svg{transition:transform .15s}
.toc li.open>.toc-row>.toc-toggle svg{transform:rotate(90deg)}
.toc-entries a{font-family:var(--mono);font-size:12.5px;padding:2px 8px}
.toc li.tp>.toc-row>a{font-family:inherit;font-size:13px}
.tpid{font-family:var(--mono);font-size:12px;color:var(--muted);margin-right:6px}
.cathead{font-size:21px;margin:var(--s7) 0 var(--s2);display:flex;align-items:baseline;gap:var(--s2)}
.toc li.current>.toc-row>a{color:var(--text)}
.toc a.active{color:var(--accent)!important;background:var(--accent-soft);font-weight:600}
/* 正文 */
.content{min-width:0;padding:var(--s6) var(--s7) var(--s8)}
.doc{max-width:860px;margin:0 auto}
h1{font-size:32px;line-height:1.25;margin:0 0 var(--s3);letter-spacing:-.01em}
h2{font-size:25px;line-height:1.3;margin:0 0 var(--s3);letter-spacing:-.01em}
h3{font-size:19px;line-height:1.4;margin:var(--s6) 0 var(--s2)}
h4{font-size:16.5px;line-height:1.5;margin:0}
.secnum{color:var(--muted);font-weight:500;margin-right:.45em;font-variant-numeric:tabular-nums}
.chapter{padding-top:var(--s7);margin-top:var(--s7);border-top:1px solid var(--line)}
.chapter:first-of-type{border-top:0;margin-top:0;padding-top:0}
.eyebrow{margin:0 0 var(--s1);font-size:12.5px;color:var(--muted);letter-spacing:.02em}
.eyebrow a{color:var(--muted)}
.lead{font-size:16.5px;color:var(--text-2);margin:0 0 var(--s4)}
.lead+p{color:var(--text-2)}
.filtering .chapter{border-top:0;margin-top:0;padding-top:var(--s2)}
.note,.hint{color:var(--muted);font-size:13.5px}
.hint{margin:0 0 var(--s5)}
.group{margin-top:var(--s7)}
.group>h3{margin:0;display:flex;align-items:baseline;gap:var(--s2);flex-wrap:wrap}
.group>h3 .meta{font-size:13px;color:var(--muted);font-weight:400}
.pill{font-size:12px;font-weight:500;color:var(--muted);background:var(--chip);border-radius:999px;padding:0 8px;line-height:20px;font-variant-numeric:tabular-nums}
.cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--s3);margin:var(--s5) 0}
.card{display:block;border:1px solid var(--line);background:var(--surface);border-radius:10px;padding:var(--s3) var(--s4);color:var(--text);text-align:left;cursor:pointer;font:inherit}
.card:hover{border-color:var(--accent);text-decoration:none}
.card b{display:block;font-size:26px;line-height:1.2;font-variant-numeric:tabular-nums}
.card span{color:var(--muted);font-size:13px}
.card.cat-code b{color:var(--cat-code)}.card.cat-config b{color:var(--cat-config)}.card.cat-plugin b{color:var(--cat-plugin)}
.card.alert b{color:var(--warn)}
.callout{background:var(--bg-soft);border-left:3px solid var(--line-strong);border-radius:0 8px 8px 0;padding:var(--s3) var(--s4);margin:var(--s4) 0}
.callout p{margin:0}
.attention{list-style:none;padding:0;margin:var(--s3) 0}
.attention li{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px var(--s3);padding:var(--s3) 0;border-top:1px solid var(--line)}
.attention li:last-child{border-bottom:1px solid var(--line)}
.attention .kind{grid-row:span 2;font-size:12px;color:var(--warn);background:var(--warn-soft);border-radius:999px;padding:0 8px;line-height:22px;height:22px;white-space:nowrap}
.attention a{font-family:var(--mono);font-size:13px}
.attention p{margin:0;color:var(--text-2);font-size:14px}
.steps{list-style:none;counter-reset:step;padding:0;margin:var(--s5) 0}
.steps>li{counter-increment:step;position:relative;padding:0 0 var(--s5) 44px}
.steps>li::before{content:counter(step);position:absolute;left:0;top:0;width:28px;height:28px;border-radius:50%;background:var(--accent-soft);color:var(--accent);font-weight:700;font-size:14px;display:grid;place-items:center}
.steps>li::after{content:"";position:absolute;left:13.5px;top:34px;bottom:6px;width:1px;background:var(--line)}
.steps>li:last-child::after{display:none}
.steps h3{margin:0 0 var(--s2);font-size:17px;line-height:28px}
.steps p{margin:var(--s2) 0}
table{border-collapse:collapse;width:100%;font-size:13.5px;margin:var(--s3) 0}
th,td{padding:7px 10px;text-align:left;vertical-align:top;border-bottom:1px solid var(--line)}
th{font-weight:600;color:var(--text-2);border-bottom-color:var(--line-strong)}
.tablewrap{overflow-x:auto}
.marks td.mark{white-space:nowrap;font-weight:600}
.reqtable{table-layout:fixed}
.reqtable col.c-id{width:4.5em}.reqtable col.c-text{width:48%}
.reqtable td:first-child{white-space:nowrap;font-family:var(--mono);font-size:13px}
.reqtable tr.cat-row th{padding-top:var(--s4);color:var(--text);font-size:14px;border-bottom-color:var(--line-strong)}
.reqtable td.links a{font-family:var(--mono);font-size:12.5px;margin-right:8px;white-space:nowrap}
.reqtable tr:target td{background:var(--accent-soft)}
.none{color:var(--muted)}
/* 条目 */
.entry{padding:var(--s5) 0;border-bottom:1px solid var(--line)}
.group>h3+.hint+.entry,.group>h3+.entry{margin-top:var(--s3)}
.entry:target{background:linear-gradient(var(--accent-soft),var(--accent-soft)) left/3px 100% no-repeat;padding-left:var(--s4)}
.entry h4{display:flex;flex-direction:column;gap:2px}
.eid{align-self:flex-start;background:none;padding:0;font-size:12.5px;font-weight:500;color:var(--muted)}
.etitle{font-weight:600}
.anchor{align-self:flex-start;position:absolute;margin-left:-20px;width:18px;opacity:0;color:var(--muted);font-weight:400}
.entry h4{position:relative}
.entry h4 .anchor{left:0;top:0}
.entry:hover .anchor,.anchor:focus{opacity:1;text-decoration:none}
.tags{display:flex;flex-wrap:wrap;gap:6px;margin:var(--s2) 0 var(--s4)}
.tag{font-size:12px;line-height:20px;padding:0 8px;border-radius:999px;background:var(--chip);color:var(--text-2);white-space:nowrap}
.tag.cat::before{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;margin-right:5px;vertical-align:1px;background:currentColor}
.tag.cat-code{color:var(--cat-code)}.tag.cat-config{color:var(--cat-config)}.tag.cat-plugin{color:var(--cat-plugin)}
.tag.req{color:var(--accent);background:var(--accent-soft);font-family:var(--mono)}
.tag.req:hover{text-decoration:none;filter:brightness(.97)}
.tag.warn{color:var(--warn);background:var(--warn-soft)}
.tag.muted{color:var(--muted)}
.facts{margin:0}
.row{display:grid;grid-template-columns:8.5em minmax(0,1fr);column-gap:var(--s5);padding:var(--s2) 0}
dt{color:var(--muted);font-size:13.5px;line-height:1.7}
dd{margin:0;min-width:0}
dd p{margin:0 0 var(--s1)}
dd ul{margin:0 0 var(--s1);padding-left:1.2em}
dd li{margin:2px 0}
ul.reqs{list-style:none;padding:0;margin-top:var(--s1);font-size:13.5px;color:var(--muted)}
.req{font-family:var(--mono);font-weight:600;color:var(--accent)}
.label{font-size:12.5px;color:var(--muted);margin:var(--s1) 0 0!important}
.warn{color:var(--warn)}
details.evidence{margin-top:var(--s2)}
details.evidence>summary{cursor:pointer;font-size:13px;color:var(--muted)}
details.evidence>summary:hover{color:var(--text)}
details.evidence[open]>summary{margin-bottom:var(--s1)}
details.evidence ul,details.evidence p{font-size:13.5px;color:var(--text-2)}
/* 差异点 */
.point{border:1px solid var(--line);border-radius:10px;padding:var(--s4) var(--s5);margin:var(--s4) 0}
.point:target{background:var(--accent-soft);padding-left:var(--s5)}
.point h4{flex-direction:row;align-items:baseline;gap:var(--s3)}
.pid{font-family:var(--mono);font-size:13px;font-weight:600;color:var(--accent);flex:none}
.point .tags{margin:var(--s2) 0 var(--s2)}
.point .row{grid-template-columns:7.5em minmax(0,1fr);padding:6px 0}
.point .impl dd{font-size:13.5px}
.tag.kind-product{color:var(--cat-config);background:var(--chip)}
.tag.kind-workaround{color:var(--warn);background:var(--warn-soft)}
.tag.point-link{color:var(--accent);background:var(--accent-soft);font-weight:600}
.tag.point-link:hover{text-decoration:none;filter:brightness(.97)}
ul.refs{list-style:none;padding:0;margin:0}
ul.refs li{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px;margin:2px 0}
ul.refs code{font-size:12.5px}
ul.refs .tag{font-size:11.5px;line-height:18px}
.rtitle{color:var(--text-2)}
a.pref{font-family:var(--mono);font-size:.92em;font-weight:600}
.notice{background:var(--warn-soft);border-left:3px solid var(--warn);border-radius:0 8px 8px 0;padding:var(--s3) var(--s4);margin:var(--s4) 0;font-size:14.5px}
.notice p{margin:0}
.howto{background:var(--accent-soft);border-radius:8px;padding:var(--s3) var(--s4);margin:var(--s4) 0;font-size:14px}
.howto p{margin:0 0 var(--s1)}.howto p:last-child{margin:0}
table.rows{table-layout:fixed}
table.rows col.c-what{width:44%}table.rows col.c-if{width:34%}
table.rows td.links a,table.log td.links a,.chaptable td.links a{font-family:var(--mono);font-size:12px;margin-right:6px;overflow-wrap:anywhere}
table.log col.c-date{width:7.2em}table.log col.c-ver{width:11em}table.log col.c-pts{width:6.5em}
table.log td:first-child{white-space:nowrap;font-family:var(--mono);font-size:12.5px}
.chaptable td:nth-child(-n+2){white-space:nowrap}
.chaptable td.num{font-variant-numeric:tabular-nums;color:var(--muted)}
.subhead{font-size:17px;margin:var(--s6) 0 var(--s2)}
.filter-status{position:sticky;top:calc(var(--topbar) + var(--s2));z-index:5;display:flex;align-items:center;gap:var(--s3);flex-wrap:wrap;background:var(--accent-soft);color:var(--text);border-radius:8px;padding:var(--s2) var(--s4);margin:0 0 var(--s5);font-size:14px}
.filter-status .spacer{flex:1}
.empty{color:var(--muted);padding:var(--s5) 0}
.footer{margin-top:var(--s8);color:var(--muted);font-size:13px}
.backdrop{display:none}
/* 窄屏：目录收成顶部抽屉 */
@media (max-width:899px){
.menu{display:inline-flex}
.baseline{display:none}
.topbar{padding:0 var(--s4)}
.layout{display:block}
.sidebar{position:fixed;left:0;right:0;top:var(--topbar);height:auto;max-height:calc(100vh - var(--topbar) - 48px);z-index:25;border-right:0;border-bottom:1px solid var(--line);box-shadow:var(--shadow);display:none}
.drawer-open .sidebar{display:flex}
.drawer-open .backdrop{display:block;position:fixed;inset:var(--topbar) 0 0 0;z-index:20;background:rgba(0,0,0,.25)}
.content{padding:var(--s5) var(--s4) var(--s7)}
h1{font-size:26px}h2{font-size:22px}
.cards{grid-template-columns:repeat(2,minmax(0,1fr))}
.reqtable{table-layout:auto}
.row,.point .row{grid-template-columns:1fr;row-gap:2px}
.point{padding:var(--s3) var(--s4)}
table.rows,table.log{table-layout:auto}
.anchor{display:none}
.filter-status{top:calc(var(--topbar) + var(--s1))}
}
@media print{
:root:not(.print-a):not(.print-b){${light}}
.topbar,.sidebar,.backdrop,.filter-status,.anchor,.btn{display:none!important}
.layout{display:block}
.content{padding:0}
.doc{max-width:none}
body{font-size:12px}
.chapter{break-before:page;border-top:0;margin-top:0;padding-top:0}
.chapter:first-of-type{break-before:auto}
.entry h4,.row{break-inside:avoid}
a{color:inherit}
pre{white-space:pre-wrap}
pre code{white-space:pre-wrap}
}
`

/* ----------------------------- 脚本 ----------------------------- */

/* 页面内脚本：以函数源码嵌入（不出现在 Node 里执行）。ES5 写法，file:// 下也能运行。 */
function clientScript() {
  var doc = document, root = doc.documentElement
  var byId = function (id) { return doc.getElementById(id) }
  var all = function (selector, scope) { return [].slice.call((scope || doc).querySelectorAll(selector)) }

  /* 主题 */
  var themeButton = byId('theme')
  function isDark() {
    var theme = root.getAttribute('data-theme')
    return theme ? theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
  }
  function themeLabel() {
    themeButton.textContent = isDark() ? '浅色' : '深色'
    themeButton.setAttribute('aria-label', isDark() ? '切换到浅色' : '切换到深色')
  }
  themeButton.addEventListener('click', function () {
    var next = isDark() ? 'light' : 'dark'
    root.setAttribute('data-theme', next)
    try { localStorage.setItem('upstream-differences-theme', next) } catch (error) {}
    themeLabel()
  })
  themeLabel()

  /* 窄屏抽屉 */
  var menu = byId('menu'), sidebar = byId('sidebar'), narrow = matchMedia('(max-width: 899px)')
  function drawer(open) {
    root.classList.toggle('drawer-open', open)
    menu.setAttribute('aria-expanded', String(open))
  }
  menu.addEventListener('click', function () { drawer(!root.classList.contains('drawer-open')) })
  byId('backdrop').addEventListener('click', function () { drawer(false) })
  sidebar.addEventListener('click', function (event) { if (event.target.closest('a') && narrow.matches) drawer(false) })

  /* 目录折叠 */
  function setOpen(item, open) {
    item.classList.toggle('open', open)
    var toggle = item.querySelector('.toc-toggle')
    if (toggle && toggle.closest('li') === item) toggle.setAttribute('aria-expanded', String(open))
  }
  all('.toc-toggle').forEach(function (toggle) {
    toggle.addEventListener('click', function () {
      var item = toggle.closest('li'), open = !item.classList.contains('open')
      setOpen(item, open)
      item.setAttribute('data-user', open ? 'open' : 'closed')
    })
  })

  /* 搜索与筛选 */
  var q = byId('q'), req = byId('f-req'), flags = all('[data-flag]')
  var entries = all('.entry'), groups = all('section.group'), chapters = all('section.chapter[data-section]')
  var plain = all('[data-plain]'), tocItems = {}
  all('.toc [data-toc]').forEach(function (item) { tocItems[item.getAttribute('data-toc')] = item })
  entries.forEach(function (entry) { entry._text = entry.textContent.toLowerCase() })
  var filtering = false
  function setCounts(id, value) { all('[data-count-for="' + id + '"]').forEach(function (el) { el.textContent = value }) }
  function describe(words, wanted) {
    var parts = []
    if (words.length) parts.push('搜索「' + q.value.trim() + '」')
    wanted.forEach(function (flag) { parts.push(byId('flag-' + flag).getAttribute('data-name')) })
    if (req.value) parts.push('需求 ' + req.value)
    return parts.join(' · ')
  }
  function apply() {
    var words = q.value.toLowerCase().split(/\s+/).filter(Boolean)
    var wanted = flags.filter(function (flag) { return flag.checked }).map(function (flag) { return flag.getAttribute('data-flag') })
    var active = Boolean(words.length || wanted.length || req.value), shown = 0
    entries.forEach(function (entry) {
      var ok = (!req.value || (' ' + entry.getAttribute('data-req') + ' ').indexOf(' ' + req.value + ' ') >= 0)
        && wanted.every(function (flag) { return (' ' + entry.getAttribute('data-flags') + ' ').indexOf(' ' + flag + ' ') >= 0 })
        && words.every(function (word) { return entry._text.indexOf(word) >= 0 })
      entry.hidden = !ok
      if (tocItems[entry.id]) tocItems[entry.id].hidden = !ok
      if (ok) shown++
    })
    groups.concat(chapters).forEach(function (section) {
      var visible = section.querySelectorAll('.entry:not([hidden])').length
      section.hidden = !visible
      if (tocItems[section.id]) tocItems[section.id].hidden = !visible
      setCounts(section.id, visible)
    })
    plain.forEach(function (section) {
      section.hidden = active
      if (tocItems[section.id]) tocItems[section.id].hidden = active
    })
    all('.toc li.toc-group').forEach(function (item) {
      var user = item.getAttribute('data-user')
      setOpen(item, words.length ? !item.hidden : user ? user === 'open' : item.getAttribute('data-auto') === 'open')
    })
    byId('count').textContent = '显示 ' + shown + ' / ' + entries.length + ' 条'
    byId('filter-text').textContent = describe(words, wanted) + '：' + shown + ' / ' + entries.length + ' 条'
    byId('filter-status').hidden = !active
    byId('none').hidden = shown > 0
    var badge = byId('filter-badge'), picked = wanted.length + (req.value ? 1 : 0)
    badge.textContent = picked
    badge.hidden = !picked
    if (active && !filtering) window.scrollTo(0, 0)
    filtering = active
    root.classList.toggle('filtering', active)
    current = null
    locate()
  }
  function reset() {
    q.value = ''
    req.value = ''
    flags.forEach(function (flag) { flag.checked = false })
    apply()
  }
  ;[q, req].concat(flags).forEach(function (el) { el.addEventListener('input', apply); el.addEventListener('change', apply) })
  all('[data-reset]').forEach(function (button) { button.addEventListener('click', reset) })
  all('[data-set]').forEach(function (card) {
    card.addEventListener('click', function (event) {
      event.preventDefault()
      reset()
      var flag = byId('flag-' + card.getAttribute('data-set'))
      if (flag) flag.checked = true
      apply()
      window.scrollTo(0, 0)
    })
  })
  doc.addEventListener('keydown', function (event) {
    var typing = /^(INPUT|SELECT|TEXTAREA)$/.test((event.target || {}).tagName || '')
    if (event.key === '/' && !typing) {
      event.preventDefault()
      if (narrow.matches) drawer(true)
      q.focus()
    } else if (event.key === 'Escape') {
      if (root.classList.contains('drawer-open')) drawer(false)
      else if (event.target === q && q.value) { q.value = ''; apply() }
    }
  })

  /* 当前位置高亮：顶栏下方一条 1px 的观察线，标题 / 条目越过它就重新定位 */
  var targets = all('[data-toc-target]'), links = {}, current = null
  all('.toc a[href^="#"]').forEach(function (link) { links[decodeURIComponent(link.getAttribute('href').slice(1))] = link })
  function line() { return byId('topbar').offsetHeight + 24 }
  function locate() {
    var edge = line(), best = null
    for (var index = 0; index < targets.length; index++) {
      var target = targets[index]
      if (target.offsetParent === null) continue
      if (!best || target.getBoundingClientRect().top <= edge) best = target
      else break
    }
    if (!best) return
    if (best === current) return
    current = best
    all('.toc a.active').forEach(function (link) { link.classList.remove('active') })
    all('.toc li.current').forEach(function (item) { item.classList.remove('current') })
    var link = links[best.id]
    if (!link) return
    link.classList.add('active')
    var opened = []
    for (var item = link.closest('li'); item; item = item.parentElement.closest('li')) {
      item.classList.add('current')
      opened.push(item)
    }
    all('.toc li.toc-group').forEach(function (group) {
      var mine = opened.indexOf(group) >= 0
      if (mine && !group.classList.contains('open') && group.getAttribute('data-user') !== 'closed') group.setAttribute('data-auto', 'open')
      if (!mine) group.removeAttribute('data-auto')
      if (!group.getAttribute('data-user') && !q.value.trim()) setOpen(group, mine)
    })
    opened.forEach(function (item) { if (item.classList.contains('toc-chapter') && !item.getAttribute('data-user')) setOpen(item, true) })
    if (!narrow.matches) {
      var box = byId('toc-scroll'), top = link.getBoundingClientRect().top - box.getBoundingClientRect().top
      if (top < 40 || top > box.clientHeight - 40) box.scrollTop += top - box.clientHeight / 3
    }
  }
  var observer
  function observe() {
    if (!('IntersectionObserver' in window)) return
    if (observer) observer.disconnect()
    var edge = line()
    observer = new IntersectionObserver(locate, { rootMargin: '-' + edge + 'px 0px -' + Math.max(0, window.innerHeight - edge - 1) + 'px 0px' })
    targets.forEach(function (target) { observer.observe(target) })
  }
  window.addEventListener('resize', function () { observe(); current = null; locate() })
  if (!('IntersectionObserver' in window)) window.addEventListener('scroll', locate, { passive: true })

  /* 打开被筛掉的锚点 */
  function reveal() {
    var id = decodeURIComponent(location.hash.slice(1)), target = id && byId(id)
    if (target && (target.hidden || target.closest('[hidden]'))) {
      reset()
      target.scrollIntoView()
    }
  }
  window.addEventListener('hashchange', reveal)

  /* 打印时展开全部证据 */
  window.addEventListener('beforeprint', function () {
    all('details:not([open])').forEach(function (details) { details.setAttribute('open', ''); details.setAttribute('data-print', '') })
  })
  window.addEventListener('afterprint', function () {
    all('details[data-print]').forEach(function (details) { details.removeAttribute('open'); details.removeAttribute('data-print') })
  })

  apply()
  reveal()
  observe()
  locate()
}

const script = `(${String(clientScript).replace(/\r\n/gu, '\n')})();`

const themeBoot = `(function(){try{var t=localStorage.getItem('upstream-differences-theme');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}})();`

/* ----------------------------- 页面 ----------------------------- */

/** 按类别分组：code 按模块名排序，config 按首次出现，plugin 按 product.json 顺序；只保留有条目的组。 */
function groupedEntries(entries, groups, category) {
  const names = category === 'code' ? [...groups.code].sort() : groups[category]
  return names
    .map(name => ({ name, anchor: groupAnchor(category, name), entries: entries.filter(entry => entry.category === category && entry.group === name) }))
    .filter(group => group.entries.length)
}

function tocItem({ id, number, label, count, children, className = '', entry = false }) {
  const countHtml = count === undefined ? '' : `<span class="count" data-count-for="${id}">${count}</span>`
  const toggle = children ? `<button class="toc-toggle" type="button" aria-expanded="false" aria-label="展开 / 收起">${chevron}</button>` : ''
  const numberHtml = number === undefined ? '' : `<span class="num">${number}</span>`
  return [
    `<li data-toc="${escapeHtml(id)}"${className ? ` class="${className}"` : ''}>`,
    `<div class="toc-row"><a href="#${escapeHtml(id)}"${entry ? ` title="${escapeHtml(entry)}"` : ''}>${numberHtml}${label}</a>${countHtml}${toggle}</div>`,
    children ? `<ol${className.includes('toc-group') ? ' class="toc-entries"' : ''}>${children.join('')}</ol>` : '',
    '</li>',
  ].join('')
}

/** 把事实渲染为完整的 HTML 页面（\n 换行，结尾一个换行）。 */
export function renderDifferencesHtml({ entries, features, catalogue, groups, upstream }) {
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  const by = category => entries.filter(entry => entry.category === category)
  const count = predicate => entries.filter(predicate).length
  const grouped = Object.fromEntries(Object.keys(categoryNames).map(category => [category, groupedEntries(entries, groups, category)]))
  const chapters = features.chapters.map((chapter, index) => ({ ...chapter, number: index + 2, points: allPoints(chapter) }))
  const points = chapters.flatMap(chapter => chapter.points)
  const checklistNumber = chapters.length + 2
  const stale = count(entry => entry.stale)
  const cards = [
    ['功能差异点', points.length, `#${chapters[0].id}`, '', ''],
    [categoryNames.code, by('code').length, '#section-code', '', 'cat-code'],
    [categoryNames.config, by('config').length, '#section-config', '', 'cat-config'],
    [categoryNames.plugin, by('plugin').length, '#section-plugin', '', 'cat-plugin'],
    ['没有测试', count(entry => !entry.tests.length), '#appendix-a', 'notest', 'alert'],
    ['没有验证证据', count(entry => !entry.evidence.length), '#appendix-a', 'noevidence', 'alert'],
    ['只由产品决定删除', count(entry => entry.retire.type === 'product'), '#appendix-a', 'product', ''],
    ['插件版本已变需复查', stale, '#section-plugin', 'stale', stale ? 'alert' : ''],
  ]
  const usedRequirements = Object.keys(catalogue.requirements).filter(id => entries.some(entry => entry.requirements.includes(id)))
  const option = (value, text) => `<option value="${escapeHtml(value)}">${escapeHtml(text)}</option>`
  const short = text => text.length > 24 ? `${text.slice(0, 24)}…` : text

  /* 需要注意：章节提示、升级必查的差异点、登记里的「升到 x.y」（不在必查差异点里的）、现在可删、需复查 */
  const upgradeRefs = new Set(points.filter(point => point.upgrade).flatMap(point => point.refs))
  const attention = [
    ...chapters.filter(chapter => chapter.notice).map(chapter => ({ id: chapter.id, label: chapter.title, kind: '上游升级时', text: chapter.notice })),
    ...points.filter(point => point.upgrade).map(point => ({ id: point.id, label: `${point.id} ${point.title}`, kind: '上游升级时', text: point.ifUpstream })),
    ...attentionItems(entries)
      .filter(item => item.kind !== '上游升级时' || !upgradeRefs.has(item.id))
      .map(item => ({ ...item, label: item.id, code: true })),
  ]

  /* 目录 */
  const toc = [
    tocItem({ id: 'overview', number: 1, label: '概览' }),
    ...chapters.map(chapter => tocItem({
      id: chapter.id,
      number: chapter.number,
      label: escapeHtml(chapter.title),
      count: chapter.points.length,
      className: 'toc-chapter open',
      children: chapter.sections.map(section => tocItem({
        id: section.id,
        label: escapeHtml(section.title),
        count: section.points.length,
        className: 'toc-group',
        children: section.points.map(point => tocItem({ id: point.id, label: `<span class="tpid">${escapeHtml(point.id)}</span>${escapeHtml(point.title)}`, className: 'tp', entry: `${point.id} ${point.title}` })),
      })),
    })),
    tocItem({ id: 'checklist', number: checklistNumber, label: '上游更新时怎么检查' }),
    tocItem({
      id: 'appendix-a',
      number: 'A',
      label: '附录：代码改动明细',
      count: entries.length,
      className: 'toc-chapter',
      children: Object.keys(categoryNames).map(category => tocItem({
        id: `section-${category}`,
        number: appendixNumbers[category],
        label: escapeHtml(categoryNames[category]),
        count: by(category).length,
        className: 'toc-chapter',
        children: grouped[category].map(group => tocItem({
          id: group.anchor,
          label: escapeHtml(group.name),
          count: group.entries.length,
          className: 'toc-group',
          children: group.entries.map(entry => tocItem({ id: entry.id, label: escapeHtml(shortId(entry)), entry: `${entry.id}：${entryTitle(entry).replaceAll('`', '')}` })),
        })),
      })),
    }),
    tocItem({ id: 'appendix-b', number: 'B', label: '附录：构建与测试适配' }),
    tocItem({ id: 'requirements', number: 'C', label: '附录：按需求查' }),
  ]

  /* 概览 */
  const chapterRows = chapters.map(chapter => `<tr><td class="num">${chapter.number}</td><td><a href="#${escapeHtml(chapter.id)}">${escapeHtml(chapter.title)}</a></td><td>${inline(chapter.summary)}</td><td class="links">${chapter.points.map(point => `<a href="#${escapeHtml(point.id)}">${escapeHtml(point.id)}</a>`).join(' ')}</td></tr>`)
  const overview = [
    '<section class="chapter" id="overview" data-plain data-toc-target>',
    '<h1>与上游的差异</h1>',
    '<p class="lead">TokensCowork 建立在上游 DeepSeek Harness Desktop（下称 Desktop）和它的运行时 DSH 之上。为了做成我们的产品，有些地方和上游不一样。本页按产品功能分章，逐个列出每一处不同：上游原本怎样、我们改成什么、为什么、上游改了以后怎么办。</p>',
    '<div class="howto">',
    '<p><b>怎么读</b>：每个差异点固定 5 行——<b>上游</b>（上游原本怎样）、<b>我们</b>（我们改成什么）、<b>原因</b>、<b>上游改了怎么办</b>（什么时候可以去掉我们的改动，或要重新评估）、<b>实现</b>（改在哪里，链接到附录 A 的详细登记）。标签：<span class="tag kind-product">产品决定</span> 是我们要的不同，上游更新不会让它失效；<span class="tag kind-workaround">绕开上游问题</span> 是上游有问题我们先绕开，上游修好就该去掉。</p>',
    `<p><b>上游发新版本时</b>：先看下面「需要注意」，再按第 ${checklistNumber} 节逐步检查。<b>以后有新修改</b>：写进对应功能章的差异点，并在该章「修改记录」加一行（见第 ${checklistNumber} 节最后）。</p>`,
    '</div>',
    `<p class="note">当前上游基线：Desktop <code>${escapeHtml(upstream.desktop.slice(0, 10))}</code>，DSH <code>${escapeHtml(upstream.dsh.slice(0, 10))}</code>（运行时 ${escapeHtml(upstream.runtime)}）。</p>`,
    '<h3>章节一览</h3>',
    `<div class="tablewrap"><table class="chaptable"><thead><tr><th></th><th>章</th><th>一句话</th><th>差异点</th></tr></thead><tbody>\n${chapterRows.join('\n')}\n</tbody></table></div>`,
    '<h3>需要注意</h3>',
    attention.length
      ? `<ul class="attention">${attention.map(item => `<li><span class="kind">${escapeHtml(item.kind)}</span><a href="#${escapeHtml(item.id)}">${item.code ? `<code>${escapeHtml(item.label)}</code>` : escapeHtml(item.label)}</a><p>${rich(item.text)}</p></li>`).join('\n')}</ul>`
      : '<p class="note">目前没有需要特别注意的条目。</p>',
    '<h3>数量</h3>',
    '<div class="cards">',
    ...cards.map(([label, value, href, flag, kind]) => `<a class="card ${kind}" href="${href}"${flag ? ` data-set="${flag}"` : ''}><b>${value}</b><span>${escapeHtml(label)}</span></a>`),
    '</div>',
    '<p class="note">本页由 <code>yarn product:upstream-differences</code> 生成，不要手改：正文来自 <code>build/modules/differences-by-feature.json</code>，附录 A 来自 <code>build/modules/*/overlays.mjs</code>、各模块 <code>review.json</code>、<code>build/modules/config-differences.json</code>、<code>build/modules/plugin-workarounds.json</code>、<code>build/modules/requirements.json</code>、<code>product.json</code> 与插件补丁。过期、登记不完整或有登记没归到功能章时，<code>yarn test:build</code> 与 <code>yarn product:overlays --check</code> 失败。</p>',
    '</section>',
  ]

  /* 附录 C：按需求查 */
  const categories = catalogue.categories ?? {}
  const requirementIds = Object.keys(catalogue.requirements)
  const letters = [...new Set(requirementIds.map(id => id.replace(/\d+$/u, '')))]
  const requirementRows = letters.flatMap(letter => [
    `<tr class="cat-row"><th colspan="3">${escapeHtml(letter)}${categories[letter] ? ` ${escapeHtml(categories[letter])}` : ''}</th></tr>`,
    ...requirementIds.filter(id => id.replace(/\d+$/u, '') === letter).map(id => {
      const linked = entries.filter(entry => entry.requirements.includes(id))
      const owners = points.filter(point => point.refs.some(ref => linked.some(entry => entry.id === ref)))
      const links = [
        ...owners.map(point => `<a class="pref" href="#${escapeHtml(point.id)}">${escapeHtml(point.id)}</a>`),
        ...linked.map(entry => `<a href="#${escapeHtml(entry.id)}">${escapeHtml(entry.id)}</a>`),
      ]
      return `<tr id="req-${escapeHtml(id)}"><td>${escapeHtml(id)}</td><td>${escapeHtml(catalogue.requirements[id])}</td><td class="links">${links.length ? links.join(' ') : '<span class="none">—</span>'}</td></tr>`
    }),
  ])

  const lines = [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>与上游的差异</title>',
    `<script>${themeBoot}</script>`,
    `<style>${styles}</style>`,
    '</head>',
    '<body>',
    '<header class="topbar" id="topbar">',
    '<button class="btn menu" id="menu" type="button" aria-controls="sidebar" aria-expanded="false">目录</button>',
    '<a class="brand" href="#overview">与上游的差异</a>',
    `<span class="baseline">Desktop ${escapeHtml(upstream.desktop.slice(0, 10))} · DSH ${escapeHtml(upstream.dsh.slice(0, 10))} · 运行时 ${escapeHtml(upstream.runtime)}</span>`,
    '<span class="spacer"></span>',
    '<button class="btn" id="theme" type="button">切换主题</button>',
    '</header>',
    '<div class="backdrop" id="backdrop"></div>',
    '<div class="layout">',
    '<aside class="sidebar" id="sidebar" aria-label="目录与筛选">',
    '<div class="side-tools" role="search">',
    '<input class="search" type="search" id="q" placeholder="搜索差异点、id、文件、原因…（/）" aria-label="搜索">',
    `<details class="filter-panel" id="filters"><summary>${chevron}筛选<span class="badge" id="filter-badge" hidden></span></summary><div class="filter-body">`,
    ...Object.entries(flagNames).map(([flag, name]) => `<label><input type="checkbox" id="flag-${flag}" data-flag="${flag}" data-name="${name}">${name}</label>`),
    `<select id="f-req" aria-label="需求">${option('', '全部需求')}${usedRequirements.map(id => option(id, `${id} ${short(catalogue.requirements[id])}`)).join('')}</select>`,
    '<div class="filter-foot"><span id="count"></span><button class="linkish" type="button" data-reset>清除筛选</button></div>',
    '</div></details>',
    '</div>',
    `<nav class="toc-scroll" id="toc-scroll" aria-label="目录"><div class="toc"><ol>${toc.join('\n')}</ol></div></nav>`,
    '</aside>',
    '<main class="content" id="content"><div class="doc">',
    '<div class="filter-status" id="filter-status" hidden><span id="filter-text"></span><span class="spacer"></span><button class="linkish" type="button" data-reset>清除筛选</button></div>',
    '<p class="empty" id="none" hidden>没有符合筛选条件的差异。</p>',
    ...overview,
  ]

  /* 按功能分章 */
  for (const chapter of chapters) {
    lines.push(
      `<section class="chapter" data-section="feature" id="${escapeHtml(chapter.id)}" data-toc-target>`,
      `<h2><span class="secnum">${chapter.number}</span>${escapeHtml(chapter.title)} <span class="pill" data-count-for="${escapeHtml(chapter.id)}">${chapter.points.length}</span></h2>`,
      `<p class="lead">${rich(chapter.intro)}</p>`,
      chapter.notice ? `<div class="notice"><p><b>升级上游时要特别注意</b>：${rich(chapter.notice)}</p></div>` : '',
    )
    chapter.sections.forEach((section, index) => {
      lines.push(
        `<section class="group" id="${escapeHtml(section.id)}" data-toc-target>`,
        `<p class="eyebrow"><a href="#${escapeHtml(chapter.id)}">${chapter.number} ${escapeHtml(chapter.title)}</a> ›</p>`,
        `<h3><span class="secnum">${chapter.number}.${index + 1}</span>${escapeHtml(section.title)} <span class="pill" data-count-for="${escapeHtml(section.id)}">${section.points.length}</span></h3>`,
        ...section.points.map(point => renderPoint(point, byId)),
        '</section>',
      )
    })
    if (chapter.compat) {
      lines.push(
        '<h3 class="subhead">兼容性（开发参考）</h3>',
        `<p class="hint">${rich(chapter.compat.intro ?? '')}</p>`,
        rowsTable(chapter.compat.rows, byId),
      )
    }
    lines.push(
      '<h3 class="subhead">修改记录</h3>',
      '<p class="hint">本章每次修改一行，新的在上；更早的修改见 <code>docs/releases/</code> 的发布说明。</p>',
      logTable(chapter.log),
      '</section>',
    )
  }

  /* 上游更新时怎么检查 */
  lines.push(
    '<section class="chapter" id="checklist" data-plain data-toc-target>',
    `<h2><span class="secnum">${checklistNumber}</span>上游更新时怎么检查</h2>`,
    checklist,
    '</section>',
  )

  /* 附录 A：代码改动明细 */
  lines.push(
    '<section class="chapter" data-section="appendix" id="appendix-a" data-toc-target>',
    `<h2><span class="secnum">A</span>附录：代码改动明细 <span class="pill" data-count-for="appendix-a">${entries.length}</span></h2>`,
    '<p class="hint">正文每个差异点的「实现」链接到这里。每条登记写明改了哪些文件、怎么改、为什么、什么时候可以去掉、上游更新后检查什么、测试与证据；标签里的蓝色编号是它所属的差异点。</p>',
  )
  for (const category of Object.keys(categoryNames)) {
    const number = appendixNumbers[category]
    lines.push(
      `<section class="group category" id="section-${category}" data-toc-target>`,
      `<h3 class="cathead"><span class="secnum">${number}</span>${escapeHtml(categoryNames[category])} <span class="pill" data-count-for="section-${category}">${by(category).length}</span></h3>`,
      `<p class="hint">${escapeHtml(categoryHints[category])}</p>`,
    )
    grouped[category].forEach((group, index) => {
      const version = category === 'plugin' ? group.entries[0].currentVersion : undefined
      lines.push(
        `<section class="group" id="${group.anchor}" data-toc-target>`,
        `<p class="eyebrow"><a href="#section-${category}">${number} ${escapeHtml(categoryNames[category])}</a> ›</p>`,
        `<h3><span class="secnum">${number}.${index + 1}</span>${escapeHtml(group.name)} <span class="pill" data-count-for="${group.anchor}">${group.entries.length}</span>${version ? `<span class="meta">当前版本 ${escapeHtml(version)}</span>` : ''}</h3>`,
        ...group.entries.map(entry => renderEntry(entry, catalogue)),
        '</section>',
      )
    })
    lines.push('</section>')
  }
  lines.push('</section>')

  /* 附录 B、C */
  lines.push(
    '<section class="chapter" id="appendix-b" data-plain data-toc-target>',
    '<h2><span class="secnum">B</span>附录：构建与测试适配</h2>',
    `<p class="hint">${rich(features.appendixB.intro)}</p>`,
    ...features.appendixB.groups.flatMap(group => [`<h3 class="subhead">${escapeHtml(group.title)}</h3>`, rowsTable(group.rows, byId)]),
    '</section>',
    '<section class="chapter" id="requirements" data-plain data-toc-target>',
    '<h2><span class="secnum">C</span>附录：按需求查</h2>',
    '<p class="hint">用户看得到的产品需求（<code>build/modules/requirements.json</code>）与支撑它的差异点、登记条目。没有差异的需求由上游原样满足。</p>',
    `<div class="tablewrap"><table class="reqtable"><colgroup><col class="c-id"><col class="c-text"><col></colgroup><thead><tr><th>编号</th><th>需求</th><th>相关差异</th></tr></thead><tbody>\n${requirementRows.join('\n')}\n</tbody></table></div>`,
    '</section>',
    '</div></main>',
    '</div>',
    `<script>${script}</script>`,
    '</body>',
    '</html>',
    '',
  )
  return lines.filter(line => line !== '').join('\n') + '\n'
}
