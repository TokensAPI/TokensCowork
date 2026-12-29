/* ====================================================================
 * 「与上游的差异」HTML 渲染（官方 DeepSeek Harness 底座）
 * 输入 upstream-differences.mjs 汇总的事实，输出单个自带样式与脚本的页面：
 * 离线（file://）可开、无外部资源、无时间戳，同样的登记永远生成同样的字节。
 * 按产品需求展示当前实现、验证状态和上游适配记录。
 * 附录 A 登记明细 · 附录 B 构建与打包适配 · 附录 C 按需求查。
 * ==================================================================== */

import { capabilityStates, capabilityKinds } from './desktop-capabilities.mjs'

export const categoryNames = { code: '改了上游代码（覆盖）', config: '改了上游配置（补丁行与固定版本）', plugin: '内置插件' }
const pointKindNames = { product: '产品决定', workaround: '绕开上游问题' }
const appendixNumbers = { code: 'A.1', config: 'A.2', plugin: 'A.3' }
const categoryShort = { code: '覆盖', config: '配置', plugin: '插件' }
const categoryHints = {
  code: '装配时改写 deepseek-harness staging 里的上游文件，或把产品文件复制进去（覆盖，登记在 build/modules/<模块>/overlays.mjs，node build/build.mjs doctor 逐条体检）。',
  config: '不改上游代码：产品 bundle（@tokenscowork/desktop-product）补丁里停用 / 改配置的上游行（说明就是补丁里该行上方的注释），内置插件补丁里改上游的行，以及固定的上游版本。',
  plugin: '随安装包提供的产品插件以 product.json 锁定的输入为准。历史宿主测试仅适用于记录中的版本。',
}
const kindNames = { customization: '产品定制', compatibility: '版本适配', workaround: '临时修复' }
const actionNames = { apply: '改写上游文件（锚点替换）', copy: '用产品文件整文件替换 / 新增', run: '生成型步骤' }
const flagNames = { 'st-pending': '◔ 待验证', 'st-missing': '✘ 缺口', 'st-deferred': '◷ 暂缓', 'st-upstream': '◎ 上游提供', 'st-implemented': '✔ 已实现', notest: '登记没有测试' }
export const statusNames = { implemented: '✔ 已实现', pending: '◔ 待验证', upstream: '◎ 上游提供', missing: '✘ 缺口', deferred: '◷ 暂缓' }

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

/** 目录里的条目短名：去掉模块 / 分组前缀。 */
function shortId(entry) {
  const prefix = entry.category === 'code' ? `${entry.group}.` : entry.category === 'plugin' ? 'plugin.' : entry.id.startsWith('config.bundle.') ? 'config.bundle.' : 'config.'
  return entry.id.startsWith(prefix) ? entry.id.slice(prefix.length) : entry.id
}

const chevron = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'

/* ----------------------------- 条目 ----------------------------- */

/** 条目的筛选标记：没有测试。 */
export function entryFlags(entry) {
  return entry.tests.length ? [] : ['notest']
}

function upstreamText(entry) {
  if (entry.category !== 'code') return list([entry.upstream])
  const inputs = `上游输入 ${entry.inputs.map(input => `<code>${escapeHtml(input)}</code>`).join('、')}。`
  if (entry.targets === undefined) return `<p>${inputs}目标文件按上游内容展开（看覆盖登记里的 files 函数）。</p>`
  if (!entry.targets.length) return `<p>${inputs}不改上游文件，只依赖产品输入。</p>`
  return `<p>${inputs}${entry.action === 'copy' ? '复制进 staging 的产品文件：' : '上游原样行为见这些文件未经改动的内容：'}</p>${list(entry.targets.map(target => `\`${target}\``))}`
}

function changeText(entry) {
  if (entry.category !== 'code') return list([entry.change])
  const how = `${actionNames[entry.action]} · ${kindNames[entry.kind]}${entry.conditional ? ' · 条件启用' : ''}`
  return `<p>${inline(entry.change)}</p><p class="note">${escapeHtml(how)}</p>`
}

function requirementList(entry, catalogue) {
  if (!entry.requirements.length) return '<p class="note">（随所属差异点）</p>'
  return `<ul class="reqs">${entry.requirements.map(id => `<li><a class="req" href="#req-${escapeHtml(id)}">${escapeHtml(id)}</a> ${escapeHtml(catalogue.requirements[id])}</li>`).join('')}</ul>`
}

function testsText(entry) {
  return entry.tests.length ? list(entry.tests.map(test => `\`${test}\``)) : '<p class="warn">没有测试</p>'
}

function tags(entry) {
  const items = [
    ...(entry.points ?? []).map(point => `<a class="tag point-link" href="#${escapeHtml(point.id)}" title="${escapeHtml(point.chapter)}：${escapeHtml(point.title)}">${escapeHtml(point.id)} ${escapeHtml(point.chapter)}</a>`),
    `<span class="tag cat cat-${entry.category}">${escapeHtml(categoryShort[entry.category])}</span>`,
    `<span class="tag">${escapeHtml(entry.group)}</span>`,
  ]
  if (entry.category === 'code') items.push(`<span class="tag">${escapeHtml(kindNames[entry.kind])}</span>`)
  for (const id of entry.requirements) items.push(`<a class="tag req" href="#req-${escapeHtml(id)}">${escapeHtml(id)}</a>`)
  if (!entry.tests.length) items.push('<span class="tag warn">没有测试</span>')
  return items.join('')
}

function renderEntry(entry, catalogue) {
  const title = firstSentence(entry.category === 'code' ? entry.change : entry.title)
  const rows = [
    ['上游原本怎样', upstreamText(entry)],
    [entry.category === 'code' ? '我们改成什么 / 为什么' : '我们改成什么', changeText(entry)],
    ...entry.category === 'code' ? [] : [['为什么', list([entry.why])]],
    ['关联需求', requirementList(entry, catalogue)],
    ['什么时候可以去掉', list([entry.retireWhen])],
    ['上游更新后检查什么', list(entry.recheck)],
    ['测试', testsText(entry)],
    ['位置', list(entry.location.map(item => /\s/u.test(item) || item.includes('`') ? item : `\`${item}\``))],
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
function refList(refs, byId, elsewhere) {
  if (!refs.length) return elsewhere ? `<p class="note">代码在 ${escapeHtml(elsewhere)}，本仓库没有登记。</p>` : '<p class="note">没有登记（上游原生满足，或还没有实现）。</p>'
  return `<ul class="refs">${refs.map(ref => {
    const entry = byId.get(ref)
    return `<li><a href="#${escapeHtml(ref)}"><code>${escapeHtml(ref)}</code></a><span class="tag cat cat-${entry.category}">${escapeHtml(categoryShort[entry.category])}</span><span class="rtitle">${inline(entryTitle(entry))}</span></li>`
  }).join('')}</ul>`
}

/** 差异点的筛选属性：自己的需求与实现状态，加上它引用的登记的标记。 */
function pointData(point, byId) {
  const refs = point.refs.map(ref => byId.get(ref))
  const union = values => [...new Set(values)].join(' ')
  return {
    req: union(point.requirements ?? []),
    flags: union([`st-${point.implementation.status}`, ...refs.flatMap(entry => entryFlags(entry))]),
  }
}

export const statusTag = status => `<span class="tag st st-${status}">${escapeHtml(statusNames[status])}</span>`

function implementationText(vs) {
  const parts = [`<p>${statusTag(vs.status)} ${rich(vs.how)}</p>`]
  if (vs.gap) parts.push(`<p><b>${vs.status === 'deferred' ? '暂缓范围' : vs.status === 'pending' ? '还差什么' : '缺什么'}</b>：${rich(vs.gap)}</p>`)
  if (vs.fix) parts.push(`<p><b>建议</b>：${rich(vs.fix)}</p>`)
  if (vs.effort) parts.push(`<p><b>改动量</b>：${rich(vs.effort)}</p>`)
  if (vs.elsewhere) parts.push(`<p><b>实现在</b>：${rich(vs.elsewhere)}</p>`)
  if (vs.evidence) parts.push(`<p class="note">依据：${rich(vs.evidence)}</p>`)
  return parts.join('')
}

const nativeAnchor = group => 'native-' + group.kind + '-' + group.items[0]

function renderModelBudgets() {
  return `<div class="howto"><b>0.9.0 模型配置清单 · DSH 0.4.0-rc.1</b>
    <p><strong>上下文优先读 TokensAPI，缺省用 262,144（256K）。</strong>新增模型无需改客户端。模型目录刷新成功后，同一模型的 <code>context_length</code> 从 1,048,576 调到 65,536，窗口就跟着变为 65,536。撤回声明且没有内置目录值时，恢复 262,144。刷新失败时保留已加载的目录。单次输出单独读取，缺省沿用 DSH 的 128,000。</p>
    <div class="tablewrap"><table class="vstable budget"><caption>窗口和生成预算（单位为 token，比例除外）</caption><thead><tr><th>配置项</th><th>DSH 默认</th><th>0.9.0 默认</th><th>实际生效规则</th></tr></thead><tbody>
<tr><td>上下文窗口</td><td>1,000,000</td><td>262,144</td><td>接口按模型声明容量，目录刷新成功后生效。</td></tr>
<tr><td>单次输出</td><td>128,000</td><td>128,000</td><td>目录可单独声明，发送前按剩余空间下调。</td></tr>
<tr><td>自动压缩比例</td><td>90%</td><td>90%</td><td>与安全余量共同决定触发点。</td></tr>
<tr><td>压缩安全余量</td><td>32,768</td><td>32,768</td><td>给新增内容留空间，不限制单次回答。</td></tr>
<tr><td>压缩摘要上限</td><td>65,536</td><td>65,536</td><td>五种预设共用官方默认值，实际可用空间可能更小。</td></tr>
<tr><td>回放历史时的输出</td><td>按剩余空间调整</td><td>按剩余空间调整</td><td>缺少真实用量时也按官方估算。</td></tr>
</tbody></table></div>
    <p>表中对比的是 TokensCowork 使用的通用适配器 llm-pi-ai。DSH 的 DeepSeek 专用适配器另有 256,000 的默认输出，内置 Flash 模型窗口为 1,048,576。通过 TokensAPI 选择同名模型不会切换到这条专用线路。</p>
    <p><b>撤回补丁后的边界测试</b>　使用 262,144 的窗口和 90 万个重复英文字母模拟长输入。没有历史用量时，旧补丁仍请求 128,000，恢复官方计算后只请求 905 个 token。同样的输入在接口声明的 1,048,576 窗口下仍请求 128,000。该例直接测试请求层，正常会话还会先检查是否需要压缩。</p>
    <p><b>仍保留</b>　无效摘要保护只在拒答或敷衍短句可能覆盖历史时拦截，见<a href="#M7">摘要保护</a>。正常压缩和超限恢复沿用 DSH。</p>
  </div>`
}

function renderCompaction() {
  const windows = [262144, 1048576, 1000000].map(size => {
    const threshold = Math.floor(Math.min(size * 0.9, size - 32768))
    return `<div><b>${size.toLocaleString('en-US')} 窗口</b>
      <div class="pressure-track" aria-hidden="true"><span style="width:${100 * threshold / size}%"></span></div>
      估算达到 <b>${threshold.toLocaleString('en-US')}</b> tokens 开始处理</div>`
  })
  return `<div class="howto">
    <p><b>沿用 DSH 官方压缩机制</b>　宿主负责触发、生成摘要与超限恢复。TokensCowork 按<a href="#M6">模型配置清单</a>接入目录，并<a href="#M7">拦截无效摘要</a>。客户端不自行分段压缩，也不根据单次报错改写模型容量。</p>
    <p><b>何时开始压缩</b>　每步前，宿主结合上次可用的用量与新增内容，估算系统提示、工具定义、历史消息、图片和工具结果的总量。新输入或本步工具结果仍可能让实际请求超出估算。</p>
    <p>默认阈值取两项中的较小值，向下取整。默认保留 32,768 tokens，触发点不再扣除输出上限。色条表示阈值占各自窗口的比例。</p>
    <p><code>min(窗口 × 90%, 窗口 − 32,768)</code></p>
    <div class="pressure-examples">${windows.join('')}</div>
    <p><b>主动压缩</b>　默认达到阈值后直接请求摘要，保留工具结果参与摘要。摘要校验通过后用检查点替换已应答历史，并引用近期对话。未完成的回合另行保留。</p>
    <p><b>超限恢复 · DSH 0.4.0-rc.1</b>　恢复由官方宿主处理。摘要请求也受实际窗口限制，不能保证每次超限都能恢复。未增加分段上传或额外重试。</p>
    <p><b>为什么声明 1M 仍会超限</b>　如果服务实际只接受 262,144 tokens，输入 282,415 已超限，却还没达到按 1M 计算的触发点。服务端需提供准确的容量。</p>
    <p><b>手动压缩</b>　在会话空闲时输入 <code>/compact</code>，无需等到阈值。没有可安全压缩的历史时不会强行截断。</p>
  </div>`
}

function renderPoint(point, byId, capabilities) {
  const data = pointData(point, byId)
  const nativeLinks = (capabilities?.groups ?? []).filter(group => group.links.includes(point.id))
    .map(group => `<a href="#${escapeHtml(nativeAnchor(group))}">${escapeHtml(group.title)}</a>`)
  const tags = [
    statusTag(point.implementation.status),
    `<span class="tag kind-${point.kind}">${pointKindNames[point.kind]}</span>`,
    ...(point.requirements ?? []).map(req => `<a class="tag req" href="#req-${escapeHtml(req)}">${escapeHtml(req)}</a>`),
    point.technicalScope ? `<span class="tag">${escapeHtml(point.technicalScope)}</span>` : '',
    point.upgrade ? '<span class="tag warn">升级上游时必查</span>' : '',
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
    ...(point.id === 'M5' ? [renderCompaction()] : []),
    ...(point.id === 'M6' ? [renderModelBudgets()] : []),
    `<dl class="facts">${rows.map(([label, text]) => `<div class="row"><dt>${label}</dt><dd><p>${rich(text)}</p></dd></div>`).join('')}`,
    `<div class="row implementation"><dt>当前状态</dt><dd>${implementationText(point.implementation)}</dd></div>`,
    nativeLinks.length ? `<div class="row"><dt>原生能力</dt><dd>${nativeLinks.join(' · ')}</dd></div>` : '',
    `<div class="row impl"><dt>实现</dt><dd>${refList(point.refs, byId, point.implementation?.elsewhere)}</dd></div></dl>`,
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
  ['✔ 生效', '覆盖在新上游上仍生效', '仍要看上游在同一处有没有新增功能被我们盖住'],
  ['○ 无变化', '覆盖跑完没有任何变化：上游可能已经实现了同一行为', '对照条目的「什么时候可以去掉」，成立就删除覆盖（连同转换函数与测试）'],
  ['✖ 失败', '锚点失配：上游改了这段代码', '改写覆盖，并重新判断上游新代码是否已经解决问题'],
]

const steps = [
  {
    title: '改 pin',
    body: `${commands(['git -C deepseek-harness fetch origin --tags', 'git -C deepseek-harness checkout <新标签>', '# 同步 product.json 的 harness 段（tag / commit / runtimeVersion）'])}<p>一次只改上游一处。内置插件的 pin 也写在 <code>product.json</code>，改插件 pin 走插件门禁（第 4 步）。</p>`,
  },
  {
    title: '逐条体检覆盖',
    body: `${commands(['node build/build.mjs doctor'])}<p>在原样源码的临时 staging（<code>.build/official-doctor</code>）上逐条执行全部覆盖，结果：</p>
<div class="tablewrap"><table class="marks"><thead><tr><th>结果</th><th>含义</th><th>怎么处理</th></tr></thead><tbody>
${marks.map(([mark, meaning, action]) => `<tr><td class="mark">${mark}</td><td>${meaning}</td><td>${action}</td></tr>`).join('\n')}
</tbody></table></div>`,
  },
  {
    title: '核对配置行与新增的上游服务',
    body: '<p>产品 bundle 补丁按行 id 生效，上游改名或删行时补丁静默失效：在新 staging 里确认附录 A.2 每一行的 id 仍存在。上游新增 DeepSeek 服务行（遥测、远程配置、账户、反馈、推荐）或新的用户可见功能时，按「上游可选功能」一节交用户定保留还是关闭；关的写进产品 bundle 并在本页登记。</p>',
  },
  {
    title: '重新生成锁、装配与回归',
    body: `${commands(['node build/build.mjs refresh-lock', 'node build/build.mjs check', 'node build/pipeline/plugin-gate.mjs contracts', 'node build/pipeline/plugin-gate.mjs cases', 'yarn test:build'])}<p><code>check</code> 含上游门禁、市场包用例与产品 staging 用例；插件门禁在装配好的真实宿主上跑内置与市场插件的契约用例和功能回归。再在 GitHub 跑「发布 · 桌面应用」rehearse。</p>`,
  },
  {
    title: '逐条评估删除条件并记录',
    body: `<p>不只看 ○：产品定制看上游是否提供了可替代的公开配置；临时修复在临时 staging 停用该条，用同一失败案例验证上游已修复后才删。结论写进覆盖登记的 <code>why</code> / <code>retireWhen</code> 或差异点的 <code>implementation.evidence</code>，然后重新生成本页：</p>${commands(['node build/pipeline/upstream-differences.mjs', 'node build/pipeline/upstream-differences.mjs --check'])}`,
  },
]

const checklist = [
  '<p>先从<a href="#native">DSH 原生能力反查</a>核对新增的配置行、预设、官方包和入口。核对组合包与预设的同名行，再查客户端注册、授权和实际请求。将结果写入 <code>build/modules/desktop-capabilities.json</code> 并更新对应的差异点。</p>',
  '<div class="callout"><p>升级 deepseek-harness 子模块（<code>product.json</code> 的 <code>harness</code>）或内置插件 pin 时，按顺序做完，不跳步。目的有两个：找出<strong>上游已经实现、可以删掉</strong>的差异，以及找出<strong>会把上游新功能盖住</strong>、或<strong>上游新增了需要用户定</strong>的功能。</p></div>',
  `<ol class="steps">${steps.map(step => `<li><h3>${step.title}</h3>${step.body}</li>`).join('\n')}</ol>`,
  '<h3>新增差异时必须登记</h3>',
  '<p>需求变更先更新 <code>build/modules/requirements.json</code>。在 <code>build/modules/differences-by-feature.json</code> 维护关联编号、implementation、证据和 audit.review。纯技术适配填写 technicalScope。更新已有功能时沿用编号，移除实现前先核实相关需求已有替代方案或明确退役。随后重新生成页面并运行构建测试。</p>',
].join('\n')

/* ----------------------------- 概览 ----------------------------- */

/** 「需要注意」：章节提示与升级上游时必查的差异点。 */
export function attentionItems(chapters, points) {
  return [
    ...chapters.filter(chapter => chapter.notice).map(chapter => ({ id: chapter.id, label: chapter.title, kind: '上游升级时', text: chapter.notice })),
    ...points.filter(point => point.upgrade).map(point => ({ id: point.id, label: `${point.id} ${point.title}`, kind: '上游升级时', text: point.ifUpstream })),
  ]
}

/* ----------------------------- 样式 ----------------------------- */

const light = '--bg:#ffffff;--bg-soft:#f8f8f7;--surface:#ffffff;--hover:#efefec;--line:#e6e5e1;--line-strong:#d4d3ce;--text:#1c1c1a;--text-2:#45443f;--muted:#76746d;--accent:#2457c5;--accent-soft:#e8eefb;--warn:#a1470d;--warn-soft:#fbefe4;--code-bg:#f2f1ee;--chip:#f0efec;--cat-code:#2457c5;--cat-config:#0f7a5a;--cat-plugin:#8344c0;--shadow:0 12px 32px rgba(20,20,15,.14);color-scheme:light'
const dark = '--bg:#151614;--bg-soft:#191a18;--surface:#1d1e1c;--hover:#262825;--line:#2d2f2b;--line-strong:#3b3d38;--text:#ebebe6;--text-2:#c9c9c2;--muted:#9c9c94;--accent:#8eabff;--accent-soft:#222b42;--warn:#f0a868;--warn-soft:#382a1d;--code-bg:#242522;--chip:#262724;--cat-code:#8eabff;--cat-config:#5ccfa6;--cat-plugin:#c9a0f0;--shadow:0 12px 32px rgba(0,0,0,.5);color-scheme:dark'

const styles = `
.tag.st{font-weight:600;border:1px solid transparent}
.tag.st-implemented{color:var(--cat-config);border-color:var(--cat-config)}
.tag.st-upstream{color:var(--accent);border-color:var(--accent)}
.tag.st-missing{color:var(--warn);background:var(--warn-soft);border-color:var(--warn)}
.tag.st-deferred{color:var(--cat-plugin);border-color:var(--cat-plugin)}
.tag.st-pending{color:var(--warn);border-color:var(--warn)}
table.vstable td.st{white-space:nowrap}
table.vstable td.pid a{font-weight:600}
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
@media screen and (max-width:650px){
table.budget,table.budget tbody,table.budget caption{display:block;width:100%}
table.budget thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
table.budget tbody tr{display:grid;grid-template-columns:1fr 1fr;border-top:1px solid var(--border,var(--line));padding:8px 0}
table.budget tbody td{display:block;width:auto;border:0;padding:3px 6px}
table.budget tbody td:first-child,table.budget tbody td:last-child{grid-column:1/-1}
table.budget tbody td:first-child{font-weight:600}
table.budget tbody td:nth-child(2)::before,table.budget tbody td:nth-child(3)::before{display:block;color:var(--muted);font-size:12px}
table.budget tbody td:nth-child(2)::before{content:"DSH 默认"}
table.budget tbody td:nth-child(3)::before{content:"0.9.0 默认"}
}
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
.pressure-examples,.pressure-steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:12px;margin:16px 0}
.pressure-track{background:var(--bg);border-radius:6px;overflow:hidden;margin:6px 0}
.pressure-track span{display:block;height:9px;background:var(--accent)}
.pressure-steps span{border-left:3px solid var(--accent);padding:6px 12px;background:var(--bg);border-radius:4px}
.native-tabs,.native-heading{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.native-tabs{margin:16px 0}
.native-tabs [aria-pressed=true]{color:var(--accent);border-color:var(--accent);background:var(--accent-soft)}
.entry.native-item{padding:16px 0;break-inside:avoid}
.native-heading strong{font-size:16px}
.native-item p{margin:6px 0;color:var(--text-2)}
.native-item summary,#native>details summary{cursor:pointer;font-size:13px;color:var(--muted)}
.native-item code{font-size:12px;overflow-wrap:anywhere;white-space:normal}
.native-item .pref{margin-left:4px}
.native-intro th[scope=row]{min-width:8em}

.native-intro h3{scroll-margin-top:100px}
.filtering .native-tabs,.filtering .native-intro{display:none}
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
  var nativeFilter = '', nativeTabs = all('[data-native-filter]')
  nativeTabs.forEach(function (button) {
    button.addEventListener('click', function () {
      nativeFilter = button.getAttribute('data-native-filter')
      apply()
    })
  })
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
    if (active) nativeFilter = ''
    nativeTabs.forEach(function (button) {
      button.setAttribute('aria-pressed', String(button.getAttribute('data-native-filter') === nativeFilter))
    })
    entries.forEach(function (entry) {
      var ok = (!req.value || (' ' + entry.getAttribute('data-req') + ' ').indexOf(' ' + req.value + ' ') >= 0)
        && (!nativeFilter || !entry.hasAttribute('data-native') || entry.getAttribute('data-native') === nativeFilter)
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
    nativeFilter = ''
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

/** 按类别分组：code 按模块名排序，config / plugin 按首次出现；只保留有条目的组。 */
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
function renderCapabilities({ groups, presets, featureAccess, migrations = [] }, points) {
  const pointMap = new Map(points.map(p => [p.id, p]))
  const count = kind => groups.filter(g => g.kind === kind).reduce((total, g) => total + g.items.length, 0)
  const styles = { gap: 'missing', check: 'pending', hidden: 'deferred', changed: 'upstream', kept: 'implemented',
    fixed: 'implemented', partial: 'pending', verified: 'implemented' }
  const reviewed = groups.filter(group => group.result)
  const fixed = groups.filter(group => group.status === 'fixed')
  const jump = group => `<a href="#${escapeHtml(nativeAnchor(group))}">${escapeHtml(group.title)}</a>`
  const tabs = [['', '全部'], ...Object.entries(capabilityStates)].map(([status, label]) => {
    const size = groups.filter(group => !status || group.status === status).length
    return size ? `<button class="btn" type="button" data-native-filter="${status}" aria-pressed="${!status}">${label} · ${size}</button>` : ''
  })
  return [
    '<section id="native" class="chapter" data-section="native" data-toc-target>',
    '<h2>DSH 原生能力反查 <span class="pill" data-count-for="native"></span></h2>',
    '<div class="native-intro">',
    `<p class="lead">从官方桌面端出发，逐项查找产品中的对应入口、依赖和限制。共 ${groups.length} 组，覆盖 ${count('rows')} 个不同配置编号、${count('packages')} 个官方包及 ${count('desktop')} 个桌面壳文件。</p>`,
    `<div class="howto"><p><b>继承的源码修复</b>　${fixed.map(jump).join(' · ')}。改动尚未发布。</p><p>以下历史测试仅供对照，0.9.0 需单独验收。<a href="#native-results">查看逐项结果</a> · <a href="#native-hidden">功能入口与使用限制</a></p></div>`,
    ...(migrations.length ? [
      `<details open><summary>0.4 升级指南 · ${migrations.flatMap(g => g.ids).length} 项迁移检查</summary>`,
      '<div class="tablewrap"><table class="vstable"><thead><tr><th>模块</th><th>适配与验收重点</th></tr></thead><tbody>',
      ...migrations.map(g => `<tr><th scope="row">${escapeHtml(g.title)}</th><td>${escapeHtml(g.note)}<details><summary>指南目录 · ${g.ids.length}</summary><code>${g.ids.map(escapeHtml).join(' · ')}</code></details></td></tr>`),
      '</tbody></table></div></details>',
    ] : []),
    `<h3 id="native-results">升级前验证记录 · ${reviewed.length} 项</h3>`,
    '<p class="note">点击功能名查看测试条件和剩余限制。组件通过只覆盖所列场景。</p>',
    '<div class="tablewrap"><table class="vstable"><thead><tr><th>功能</th><th>结果</th><th>发现</th></tr></thead><tbody>',
    ...reviewed.map(g => `<tr><th scope="row">${jump(g)}</th><td class="st"><span class="tag st st-${styles[g.status]}">${capabilityStates[g.status]}</span></td><td>${escapeHtml(g.result)}</td></tr>`),
    '</tbody></table></div>',
    '<h3 id="native-hidden">功能入口与使用限制</h3>',
    '<p class="note">四项能力已在本地源码中恢复。可选插件按需启用。隔离测试没有访问真实麦克风、运行在线模型或导入用户的历史会话。</p>',
    '<div class="tablewrap"><table class="vstable"><thead><tr><th>功能</th><th>状态</th><th>入口</th><th>使用限制</th></tr></thead><tbody>',
    ...featureAccess.map(row => `<tr><th scope="row">${escapeHtml(row.title)}</th><td class="st">${escapeHtml(row.state)}</td><td>${escapeHtml(row.entry)}</td><td>${escapeHtml(row.scope)}</td></tr>`),
    '</tbody></table></div>',
    '<h3>全部原生能力</h3><p class="note">保留登记表示组件仍在配置或源码中。可按状态筛选，展开依据查看上游标识，点击编号查看产品实现。</p>',
    '<details><summary>当前模式有哪些工具？查看五种预设</summary>',
    '<p class="note">对照 web-app/presets 的默认声明，列出代表性能力。用户配置和已安装插件会改变实际工具列表。</p>',
    '<div class="tablewrap"><table class="vstable"><thead><tr><th>预设</th><th>代表性能力</th><th>容易误判的限制</th></tr></thead><tbody>',
    ...presets.map(p => `<tr><th>${escapeHtml(p.title)} <code>${escapeHtml(p.id)}</code></th><td>${escapeHtml(p.tools)}</td><td>${escapeHtml(p.limit)}</td></tr>`),
    '</tbody></table></div></details>',
    '<details><summary>为什么有的官方插件找不到？</summary><p>18 个随包可选项里，产品额外隐藏 3 项，包括朗读、自定义索引市场和徽章技能。上游自身另有 4 项默认不展示，其余 11 项保留可选登记。两个外部子智能体和七个官方连接器的下载入口受市场策略限制。</p></details>',
    '<details><summary>核对范围与证据来源</summary><p>以固定版本的 <code>deepseek-harness</code> 为基准。读取 <code>packages/bundle/base</code>、<code>packages/bundle/web-app</code> 和 <code>apps/desktop-host</code> 的组合配置，含 Computer Use 和五种预设。配置编号跨文件去重，重复出现不表示同一作用域。另核对 <code>packages/util/official-bundles/src</code> 的随包、按需、连接器及隐藏清单，抽查 <code>apps/desktop/src</code>。对照产品补丁、内置插件和覆盖登记。</p><p>不含独立 CLI、SDK、ACP、无界面模式或用户后装插件。此表不能证明所有菜单、键盘操作或外部服务均已真机验收。</p></details>',
    '</div>',
    `<div class="native-tabs" role="group" aria-label="按原生能力状态筛选">${tabs.join('')}</div>`,
    ...groups.map(group => {
      const { kind, status, title, note, links, items } = group
      const related = links.map(id => pointMap.get(id))
      const requirements = [...new Set(related.flatMap(p => p.requirements ?? []))].join(' ')
      const refs = related.map(p => `<a class="pref" href="#${p.id}" title="${escapeHtml(p.title)}">${p.id}</a>`).join(' ')
      const evidence = items.map(item => `<code>${escapeHtml(kind === 'packages' ? '@deepseek-ai/dsh-' + item : item)}</code>`).join(' ')
      return `<article class="entry native-item" id="${escapeHtml(nativeAnchor(group))}" data-native="${status}" data-req="${requirements}" data-flags="">
<div class="native-heading"><span class="tag st st-${styles[status] ?? 'other'}">${capabilityStates[status]}</span><strong>${escapeHtml(title)}</strong>${refs}</div>
<p>${inline(note)}</p><details><summary>${capabilityKinds[kind]} · ${items.length} 项依据</summary>${group.evidence ? `<p>核对范围　${escapeHtml(group.evidence)}</p>` : ''}${evidence}</details></article>`
    }),
    '</section>',
  ]
}

export function renderDifferencesHtml({ entries, features, catalogue, groups, upstream, capabilities }) {
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  const by = category => entries.filter(entry => entry.category === category)
  const grouped = Object.fromEntries(Object.keys(categoryNames).map(category => [category, groupedEntries(entries, groups, category)]))
  const chapters = features.chapters.map((chapter, index) => ({ ...chapter, number: index + 2, points: allPoints(chapter) }))
  const points = chapters.flatMap(chapter => chapter.points)
  const extrasNumber = chapters.length + 2
  const checklistNumber = chapters.length + 3
  const status = name => points.filter(point => point.implementation.status === name)
  const cards = [
    ['当前差异点', points.length, '#compare', '', ''],
    [statusNames.implemented, status('implemented').length, '#compare', 'st-implemented', 'cat-config'],
    [statusNames.pending, status('pending').length, '#gaps', 'st-pending', status('pending').length ? 'alert' : ''],
    [statusNames.upstream, status('upstream').length, '#compare', 'st-upstream', ''],
    [statusNames.missing, status('missing').length, '#gaps', 'st-missing', status('missing').length ? 'alert' : ''],
    [statusNames.deferred, status('deferred').length, '#gaps', 'st-deferred', ''],
    ['上游可选功能', (features.extras ?? []).length, '#extras', '', ''],
    [categoryNames.code, by('code').length, '#section-code', '', 'cat-code'],
    [categoryNames.config, by('config').length, '#section-config', '', 'cat-config'],
    [categoryNames.plugin, by('plugin').length, '#section-plugin', '', 'cat-plugin'],
  ]
  const usedRequirements = Object.keys(catalogue.requirements).filter(id => points.some(point => (point.requirements ?? []).includes(id)))
  const option = (value, text) => `<option value="${escapeHtml(value)}">${escapeHtml(text)}</option>`
  const short = text => text.length > 24 ? `${text.slice(0, 24)}…` : text
  const attention = attentionItems(chapters, points)
  const pointLink = point => `<a href="#${escapeHtml(point.id)}">${escapeHtml(point.id)}</a>`

  /* 目录 */
  const toc = [
    tocItem({ id: 'overview', number: 1, label: '概览' }),
    ...(capabilities ? [tocItem({ id: 'native', label: 'DSH 原生能力反查', count: capabilities.groups.length })] : []),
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
        children: section.points.map(point => tocItem({ id: point.id, label: `<span class="tpid">${escapeHtml(point.id)}</span>${escapeHtml(point.title)}`, className: 'tp', entry: `${point.id} ${point.title}（${statusNames[point.implementation.status]}）` })),
      })),
    })),
    tocItem({ id: 'extras', number: extrasNumber, label: '上游可选功能' }),
    tocItem({ id: 'checklist', number: checklistNumber, label: '上游更新时怎么检查' }),
    tocItem({
      id: 'appendix-a',
      number: 'A',
      label: '附录：登记明细',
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
    tocItem({ id: 'appendix-b', number: 'B', label: '附录：构建与打包适配' }),
    tocItem({ id: 'requirements', number: 'C', label: '附录：按需求查' }),
  ]

  /* 概览 */
  const chapterRows = chapters.map(chapter => `<tr><td class="num">${chapter.number}</td><td><a href="#${escapeHtml(chapter.id)}">${escapeHtml(chapter.title)}</a></td><td>${inline(chapter.summary)}</td><td class="links">${chapter.points.map(pointLink).join(' ')}</td></tr>`)
  const compareRows = chapters.flatMap(chapter => [
    `<tr class="cat-row"><th colspan="4">${chapter.number} ${escapeHtml(chapter.title)}</th></tr>`,
    ...chapter.points.map(point => `<tr><td class="pid">${pointLink(point)}</td><td>${inline(point.title)}</td><td class="st">${statusTag(point.implementation.status)}</td><td>${rich(point.implementation.how)}</td></tr>`),
  ])
  const gapRows = points.filter(point => ['missing', 'pending', 'deferred'].includes(point.implementation.status))
    .map(point => `<tr><td class="pid">${pointLink(point)}</td><td class="st">${statusTag(point.implementation.status)}</td><td>${rich(point.implementation.gap)}</td><td>${rich(point.implementation.fix ?? "—")}</td><td>${rich(point.implementation.effort ?? "—")}</td></tr>`)
  const review = features.audit.review ?? {}
  const reviewGroups = ['缺口', '部分', '待验', '暂缓'].map(label => {
    const ids = Object.keys(review).filter(id => review[id].startsWith(label + '｜'))
    if (!ids.length) return ''
    const links = ids.map(id => `<a href="#req-${escapeHtml(id)}">${escapeHtml(id)}</a>`)
    return `<li><b>${label} · ${ids.length}</b>　${links.join('　')}</li>`
  })
  const overview = [
    '<section class="chapter" id="overview" data-plain data-toc-target>',
    `<h1>TokensCowork ${escapeHtml(upstream.version)} · 与上游的差异</h1>`,
    ...(features.audit.releaseChecks?.length ? [`<div class="howto"><b>发版前核对 · ${escapeHtml(features.audit.date)}</b>${features.audit.releaseChecks.map(row => `<p><b>${escapeHtml(row.label)}</b>　${rich(row.text)}</p>`).join('')}</div>`] : []),
    ...(points.some(point => point.id === 'M5') ? ['<p><a href="#M5">上下文与自动压缩 → DSH 官方触发阈值、超限恢复和手动压缩</a></p>'] : []),
    ...(capabilities ? [`<div class="notice"><p><a href="#native"><b>DSH 原生能力反查 →</b></a>　${capabilities.groups.filter(g => g.status === 'fixed').length + ' 项源码修复 · ' + capabilities.groups.filter(g => g.status === 'partial').length + ' 项部分验证'}</p></div>`] : []),
    `<div class="howto"><b><a href="#requirements">${usedRequirements.length} 项需求</a> · <a href="#compare">${points.length} 个差异点</a> · <a href="#gaps">查看差异缺口</a></b>
    <p>先看下列需求编号，点击查看限制与依据。未列出的条目有实现或历史记录，不能视为当前版本真机验收通过。一个差异点可支撑多项需求，各项验证范围单独记录。</p>
    <ul>${reviewGroups.join('')}</ul></div>`,
    '<p class="lead">产品需求目录是唯一基准。每项需求有稳定编号，直接关联当前实现、验证记录和待办。更换底座或升级应用时，复核同一份目录即可。</p>',
    '<div class="howto">',
    `<p>先在<a href="#requirements">需求目录</a>选择功能，再查看对应实现与证据。差异点状态 ${Object.keys(statusNames).map(statusTag).join(' ')}</p>`,
    '</div>',
    `<p class="note">当前上游基线：deepseek-harness <code>${escapeHtml(upstream.tag)}</code>（<code>${escapeHtml(upstream.commit.slice(0, 10))}</code>，运行时 ${escapeHtml(upstream.runtime)}），产品版本 ${escapeHtml(upstream.version)}。核对方法：${escapeHtml(features.audit.method)}（${escapeHtml(features.audit.ticket)}，${escapeHtml(features.audit.date)}）</p>`,
    '<div class="cards">',
    ...cards.map(([label, value, href, flag, kind]) => `<a class="card ${kind}" href="${href}"${flag ? ` data-set="${flag}"` : ''}><b>${value}</b><span>${escapeHtml(label)}</span></a>`),
    '</div>',
    '<h3 id="compare">当前功能与实现总表</h3>',
    `<div class="tablewrap"><table class="vstable"><colgroup><col class="c-id"><col><col class="c-st"><col></colgroup><thead><tr><th>编号</th><th>差异点</th><th>状态</th><th>当前实现与验证范围</th></tr></thead><tbody>\n${compareRows.join('\n')}\n</tbody></table></div>`,
    '<h3 id="gaps">当前缺口、待验证与暂缓</h3>',
    gapRows.length
      ? `<div class="tablewrap"><table class="vstable"><thead><tr><th>编号</th><th>状态</th><th>缺什么 / 暂缓范围</th><th>建议</th><th>改动量</th></tr></thead><tbody>\n${gapRows.join('\n')}\n</tbody></table></div>`
      : '<p class="note">没有缺口。</p>',
    '<h3>需要注意</h3>',
    attention.length
      ? `<ul class="attention">${attention.map(item => `<li><span class="kind">${escapeHtml(item.kind)}</span><a href="#${escapeHtml(item.id)}">${escapeHtml(item.label)}</a><p>${rich(item.text)}</p></li>`).join('\n')}</ul>`
      : '<p class="note">目前没有需要特别注意的条目。</p>',
    '<h3>章节一览</h3>',
    `<div class="tablewrap"><table class="chaptable"><thead><tr><th></th><th>章</th><th>一句话</th><th>差异点</th></tr></thead><tbody>\n${chapterRows.join('\n')}\n</tbody></table></div>`,
    '<p class="note">本页由 <code>node build/pipeline/upstream-differences.mjs</code> 生成，不要手改：正文来自 <code>build/modules/differences-by-feature.json</code>，附录 A 来自 <code>build/modules/*/overlays.mjs</code>、产品 bundle 补丁、内置插件补丁与 <code>product.json</code>，附录 C 来自 <code>build/modules/requirements.json</code>（产品需求目录）。过期、登记不完整、有登记没归到差异点或需求没有核对说明时，<code>yarn test:build</code> 失败。</p>',
    '</section>',
  ]

  /* 附录 C：按需求查 */
  const categories = catalogue.categories ?? {}
  const requirementIds = Object.keys(catalogue.requirements)
  const letters = [...new Set(requirementIds.map(id => id.replace(/\d+$/u, '')))]
  const requirementRows = letters.flatMap(letter => [
    `<tr class="cat-row"><th colspan="3">${escapeHtml(letter)}${categories[letter] ? ` ${escapeHtml(categories[letter])}` : ''}</th></tr>`,
    ...requirementIds.filter(id => id.replace(/\d+$/u, '') === letter).map(id => {
      const owners = points.filter(point => (point.requirements ?? []).includes(id))
      const links = owners.map(point => `<a class="pref" href="#${escapeHtml(point.id)}">${escapeHtml(point.id)}</a> ${statusTag(point.implementation.status)}`)
      const note = review[id] ? `<p class="note">${escapeHtml(review[id])}</p>` : ''
      return `<tr id="req-${escapeHtml(id)}"><td>${escapeHtml(id)}</td><td>${escapeHtml(catalogue.requirements[id])}${note}</td><td class="links">${links.length ? links.join(' ') : '<span class="none">—</span>'}</td></tr>`
    }),
  ])

  const lines = [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>与上游的差异（官方底座）</title>',
    `<script>${themeBoot}</script>`,
    `<style>${styles}</style>`,
    '</head>',
    '<body>',
    '<header class="topbar" id="topbar">',
    '<button class="btn menu" id="menu" type="button" aria-controls="sidebar" aria-expanded="false">目录</button>',
    '<a class="brand" href="#overview">与上游的差异（官方底座）</a>',
    `<span class="baseline">${escapeHtml(upstream.tag)} · ${escapeHtml(upstream.commit.slice(0, 10))} · 运行时 ${escapeHtml(upstream.runtime)}</span>`,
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
    ...(capabilities ? renderCapabilities(capabilities, points) : []),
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
        ...section.points.map(point => renderPoint(point, byId, capabilities)),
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
      '<p class="hint">本章每次修改一行，新的在上。</p>',
      logTable(chapter.log),
      '</section>',
    )
  }

  /* 上游可选功能 */
  const extras = features.extras ?? []
  lines.push(
    '<section class="chapter" id="extras" data-plain data-toc-target>',
    `<h2><span class="secnum">${extrasNumber}</span>上游可选功能</h2>`,
    '<p class="hint">上游可选功能及本产品的取舍。调整策略时同步更新相关功能登记。</p>',
    `<div class="tablewrap"><table class="vstable"><thead><tr><th>编号</th><th>功能</th><th>在哪里</th><th>是什么</th><th>建议</th><th>用户决定</th></tr></thead><tbody>\n${extras.map(item => `<tr id="${escapeHtml(item.id)}"><td class="pid">${escapeHtml(item.id)}</td><td>${inline(item.title)}</td><td>${inline(item.where)}</td><td>${rich(item.text)}</td><td>${rich(item.suggest)}</td><td>${item.decision ? rich(item.decision) : '待定'}</td></tr>`).join('\n')}\n</tbody></table></div>`,
    '</section>',
  )

  /* 上游更新时怎么检查 */
  lines.push(
    '<section class="chapter" id="checklist" data-plain data-toc-target>',
    `<h2><span class="secnum">${checklistNumber}</span>上游更新时怎么检查</h2>`,
    checklist,
    '</section>',
  )

  /* 附录 A：登记明细 */
  lines.push(
    '<section class="chapter" data-section="appendix" id="appendix-a" data-toc-target>',
    `<h2><span class="secnum">A</span>附录：登记明细 <span class="pill" data-count-for="appendix-a">${entries.length}</span></h2>`,
    '<p class="hint">正文每个差异点的「实现」链接到这里。标签里的蓝色编号是它所属的差异点，需求编号随差异点。</p>',
  )
  for (const category of Object.keys(categoryNames)) {
    const number = appendixNumbers[category]
    lines.push(
      `<section class="group category" id="section-${category}" data-toc-target>`,
      `<h3 class="cathead"><span class="secnum">${number}</span>${escapeHtml(categoryNames[category])} <span class="pill" data-count-for="section-${category}">${by(category).length}</span></h3>`,
      `<p class="hint">${escapeHtml(categoryHints[category])}</p>`,
    )
    grouped[category].forEach((group, index) => {
      lines.push(
        `<section class="group" id="${group.anchor}" data-toc-target>`,
        `<p class="eyebrow"><a href="#section-${category}">${number} ${escapeHtml(categoryNames[category])}</a> ›</p>`,
        `<h3><span class="secnum">${number}.${index + 1}</span>${escapeHtml(group.name)} <span class="pill" data-count-for="${group.anchor}">${group.entries.length}</span></h3>`,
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
    '<h2><span class="secnum">B</span>附录：构建与打包适配</h2>',
    `<p class="hint">${rich(features.appendixB.intro)}</p>`,
    ...features.appendixB.groups.flatMap(group => [`<h3 class="subhead">${escapeHtml(group.title)}</h3>`, rowsTable(group.rows, byId)]),
    '</section>',
    '<section class="chapter" id="requirements" data-plain data-toc-target>',
    '<h2><span class="secnum">C</span>附录：按需求查</h2>',
    '<p class="hint">需求来自 build/modules/requirements.json。每项附本轮核对说明，右侧链接到当前实现。不同需求可共用一个差异点，验证范围以核对说明为准。</p>',
    `<div class="tablewrap"><table class="reqtable"><colgroup><col class="c-id"><col class="c-text"><col></colgroup><thead><tr><th>编号</th><th>产品需求与本轮核对</th><th>相关差异点</th></tr></thead><tbody>\n${requirementRows.join('\n')}\n</tbody></table></div>`,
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
