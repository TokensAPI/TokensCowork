/* ====================================================================
 * 「与上游的差异」HTML 渲染
 * 输入 upstream-differences.mjs 汇总的事实，输出单个自带样式与脚本的页面：
 * 离线（file://）可开、无外部资源、无时间戳，同样的登记永远生成同样的字节。
 * ==================================================================== */

export const categoryNames = { code: '改了上游代码', config: '改了上游配置', plugin: '我们插件里绕开上游的做法' }
const categoryHints = {
  code: '装配时改写上游 Desktop / DSH / 插件副本里的文件（覆盖，登记在 build/modules/<模块>/overlays.mjs）。',
  config: '不改上游代码，只用产品配置改变上游行为：插件补丁里停用 / 改配置 / 新增的上游行、固定的上游版本、产品依赖与锁文件（登记在 build/modules/config-differences.json）。',
  plugin: '内置插件代码里为上游的默认值或行为做的绕行（登记在 build/modules/plugin-workarounds.json）。',
}
const kindNames = { customization: '产品定制', compatibility: '版本适配', workaround: '临时修复' }
const retireNames = { upstream: '上游接管即可删', linked: '随其他差异删除', product: '只由产品决定' }
const actionNames = { apply: '改写上游文件（锚点替换）', copy: '用产品文件整文件替换 / 新增', run: '生成型步骤（二进制资产等）' }

/* ----------------------------- 文本 ----------------------------- */

export const escapeHtml = text => String(text)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

/** 转义后把 `代码` 变成 <code>，把 **粗体** 变成 <strong>。 */
export const inline = text => escapeHtml(text)
  .replace(/`([^`]+)`/gu, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/gu, '<strong>$1</strong>')

const list = (items, render = inline) => items.length === 1
  ? `<p>${render(items[0])}</p>`
  : `<ul>${items.map(item => `<li>${render(item)}</li>`).join('')}</ul>`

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
  return `<p>${inline(entry.change)}</p><p class="muted">${escapeHtml(how)}</p>`
}

function whyText(entry, catalogue) {
  const requirements = entry.requirements.map(id => `<li><span class="req">${escapeHtml(id)}</span> ${escapeHtml(catalogue.requirements[id])}</li>`).join('')
  return `<p>${inline(entry.why)}</p><ul class="reqs">${requirements}</ul>`
}

function retireText(entry) {
  const linked = entry.retire.linked.length
    ? `；关联 ${entry.retire.linked.map(id => `<a href="#${escapeHtml(id)}"><code>${escapeHtml(id)}</code></a>`).join('、')}`
    : ''
  return `<p>${inline(entry.retireWhen)}</p><p class="muted">归类：${retireNames[entry.retire.type]}${linked}</p>`
}

function testsText(entry) {
  const parts = []
  const prefix = entry.category === 'plugin' ? `${entry.pluginPath}/` : ''
  parts.push(entry.tests.length
    ? `<p class="label">测试</p>${list(entry.tests.map(test => `\`${prefix}${test}\``))}`
    : '<p class="label">测试</p><p class="warn">没有测试</p>')
  if (entry.cases?.length) parts.push(`<p class="muted">用例：${entry.cases.map(id => `<code>${escapeHtml(id)}</code>`).join(' ')}</p>`)
  parts.push(entry.evidence.length
    ? `<p class="label">证据</p>${list(entry.evidence)}`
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

function chips(entry) {
  const items = [`<span class="chip cat-${entry.category}">${escapeHtml(categoryNames[entry.category])}</span>`, `<span class="chip">${escapeHtml(entry.group)}</span>`]
  if (entry.category === 'code') items.push(`<span class="chip">${escapeHtml(entry.phase)}</span>`, `<span class="chip">${escapeHtml(kindNames[entry.kind])}</span>`)
  if (entry.category === 'plugin') {
    items.push(entry.stale
      ? `<span class="chip warn-chip">核对于 ${escapeHtml(entry.checkedVersion)}，当前 ${escapeHtml(entry.currentVersion)}：需复查</span>`
      : `<span class="chip">核对于 ${escapeHtml(entry.checkedVersion)}</span>`)
  }
  for (const id of entry.requirements) items.push(`<span class="chip req">${escapeHtml(id)}</span>`)
  if (entry.retire.type === 'product') items.push('<span class="chip">只由产品决定删除</span>')
  return items.join('')
}

function renderEntry(entry, catalogue) {
  const title = entry.category === 'code' ? entry.change : entry.title
  const rows = [
    ['上游原本怎样', upstreamText(entry)],
    ['我们改成什么', changeText(entry)],
    ['为什么', whyText(entry, catalogue)],
    ['什么时候可以去掉', retireText(entry)],
    ['上游更新后检查什么', list(entry.recheck)],
    ['测试与证据', testsText(entry)],
    ['位置', locationText(entry)],
  ]
  return [
    `<article class="entry" id="${escapeHtml(entry.id)}" data-cat="${entry.category}" data-group="${escapeHtml(entry.group)}" data-req="${entry.requirements.join(' ')}" data-flags="${entryFlags(entry).join(' ')}">`,
    `<header><a class="eid" href="#${escapeHtml(entry.id)}">${escapeHtml(entry.id)}</a><div class="chips">${chips(entry)}</div><h3>${inline(title)}</h3></header>`,
    `<dl>${rows.map(([label, body]) => `<div class="row"><dt>${label}</dt><dd>${body}</dd></div>`).join('')}</dl>`,
    '</article>',
  ].join('\n')
}

/* ----------------------------- 清单 ----------------------------- */

const checklist = `<ol class="steps">
<li><strong>改 pin 之前先预检</strong>：<code>git -C desktop fetch origin</code> 后运行 <code>yarn product:overlays --upstream-diff desktop=&lt;候选提交&gt; [dsh=&lt;候选提交&gt;] [plugin:&lt;id&gt;=&lt;候选提交&gt;]</code>。它不改 pin、不装配，把被改写的上游文件在当前 pin 与候选提交两个版本取进临时目录逐条试跑，并在每个输入的末尾列出本页对应条目的链接（<code>${'docs/upstream-differences.html#&lt;id&gt;'}</code>）。
<div class="tablewrap"><table class="marks"><thead><tr><th>结果</th><th>含义</th><th>怎么处理</th></tr></thead><tbody>
<tr><td>✔</td><td>覆盖在候选提交上仍生效</td><td>仍要看下面的 ⚠ 片段</td></tr>
<tr><td>○</td><td>覆盖跑完没有任何变化：上游可能已经实现了同一行为</td><td>对照条目的「什么时候可以去掉」，成立就删除覆盖（连同转换函数、测试与 review.json 里的引用）</td></tr>
<tr><td>✖</td><td>锚点失配：上游改了这段代码</td><td>改写覆盖，并重新判断上游新代码是否已经解决问题</td></tr>
<tr><td>⚠</td><td>上游改动落在覆盖改动处附近；<code>≈</code> 表示该条依赖前一条，范围按整条链估计</td><td>逐个判断上游是否新增了功能而我们的修改会盖住或绕开它（同类开关、更新入口、文案、菜单项、路由）；<code>--all-hunks</code> 显示其余片段全文</td></tr>
<tr><td>整文件替换</td><td>上游对该文件的任何改动都会被产品版本盖住</td><td>逐条看，必要时把上游改动并进产品文件</td></tr>
<tr><td>?</td><td>当前 pin 上也无法在源码上试跑（依赖装配步骤或其他输入）</td><td>以改 pin 后的 <code>--doctor</code> 为准</td></tr>
<tr><td>已安装 npm 包</td><td>installed 阶段改的是编译后的包</td><td>DSH 包看包源码目录的改动统计；第三方包（pi-ai、app-builder-lib 等）用 <code>npm diff</code> 比较新旧版本</td></tr>
<tr><td>△ 上游依据有改动</td><td>配置差异或插件绕行登记的上游依据文件（<code>watch</code>）在两次提交之间变了</td><td>打开对应条目，按「上游更新后检查什么」核对上游默认值 / 行为是否变了；变了就改写或删除我们的做法</td></tr>
<tr><td>需复查</td><td>与这个输入相关的配置差异与插件绕行（无法自动试跑）</td><td>逐条按「上游更新后检查什么」核对</td></tr>
</tbody></table></div></li>
<li><strong>改 pin 后跑体检</strong>：<code>yarn product:overlays --doctor</code> 真实装配一次（含 installed / plugins / configure 阶段与已编译 npm 包），处理全部 ✖ 与 ○；<code>◌</code> / <code>·</code> 需 <code>yarn product:check-desktop</code> 完整装配后再判。</li>
<li><strong>逐条评估删除条件</strong>：三类差异都按新上游判断「什么时候可以去掉」是否已成立——不只看 ○。产品定制看上游是否提供了可替代的公开配置；临时修复与插件绕行在临时 staging 停用该条（或去掉插件里的绕行），用同一失败案例验证上游已修复后才删。「只由产品决定」的条目不因上游升级删除，但仍要看 ⚠ 片段。</li>
<li><strong>记录决定</strong>：每条「保留 / 改写 / 删除」的结论与证据写回登记——覆盖写进对应模块 <code>review.json</code> 的 <code>evidence</code> 并把 <code>baseline</code> 更新为新 pin；配置差异写进 <code>build/modules/config-differences.json</code> 该条的 <code>evidence</code>；插件绕行写进 <code>build/modules/plugin-workarounds.json</code> 该条的 <code>evidence</code> 并把 <code>checkedVersion</code> 改成复查过的插件版本。然后运行 <code>yarn product:upstream-differences</code> 重新生成本页。</li>
<li><strong>回归</strong>：<code>yarn test:build</code>、<code>yarn product:overlays --check</code>（含登记完整性与本页是否过期）、<code>yarn product:check</code>，以及<a href="upstream-upgrade.md">上游升级检查指南</a>第 4 节的平台验收。</li>
</ol>
<p>新增差异时必须登记：覆盖写 <code>changes</code>、<code>requirements</code>、<code>why</code>、<code>retireWhen</code>；配置差异与插件绕行另写 <code>upstream</code>（上游原本怎样）、<code>change</code>、<code>recheck</code>（上游更新后检查什么）、<code>location</code>。插件补丁里新出现的上游行（停用、改配置或新增）、新的运行时依赖或 pin 都会被自动推导出来，没有登记认领时 <code>yarn test:build</code> 与 <code>yarn product:overlays --check</code> 失败；本页没重新生成也一样。</p>`

/* ----------------------------- 页面 ----------------------------- */

const styles = `
:root{--bg:#f7f7f5;--surface:#fff;--surface-2:#f0f0ec;--text:#1d1d1b;--muted:#6b6b66;--border:#deded8;--accent:#2f5bd3;--accent-soft:#e6ecfb;--warn:#a2470b;--warn-soft:#fbeee2;--code:#efefea;--cat-code:#2f5bd3;--cat-config:#11795b;--cat-plugin:#8a4bc4;color-scheme:light}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#151614;--surface:#1d1e1c;--surface-2:#262724;--text:#e9e9e4;--muted:#a3a39b;--border:#363732;--accent:#8aa8ff;--accent-soft:#232c45;--warn:#f0a868;--warn-soft:#3a2a1c;--code:#2a2b28;--cat-code:#8aa8ff;--cat-config:#5ccfa6;--cat-plugin:#c9a0f0;color-scheme:dark}}
:root[data-theme="dark"]{--bg:#151614;--surface:#1d1e1c;--surface-2:#262724;--text:#e9e9e4;--muted:#a3a39b;--border:#363732;--accent:#8aa8ff;--accent-soft:#232c45;--warn:#f0a868;--warn-soft:#3a2a1c;--code:#2a2b28;--cat-code:#8aa8ff;--cat-config:#5ccfa6;--cat-plugin:#c9a0f0;color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.6 system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
a{color:var(--accent)}
code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.86em;background:var(--code);padding:.05em .35em;border-radius:4px;overflow-wrap:anywhere}
.wrap{max-width:1120px;margin:0 auto;padding:24px 16px 64px}
.top{display:flex;gap:16px;align-items:flex-start;justify-content:space-between}
h1{font-size:28px;margin:0 0 6px}
h2{font-size:21px;margin:40px 0 4px}
h3{font-size:16px;margin:6px 0 0;font-weight:600}
.lead,.muted{color:var(--muted)}
.lead{margin:0;max-width:80ch}
button,select,input{font:inherit;color:inherit}
.theme{border:1px solid var(--border);background:var(--surface);border-radius:8px;padding:6px 12px;cursor:pointer;white-space:nowrap}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px;margin:22px 0}
.card{border:1px solid var(--border);background:var(--surface);border-radius:10px;padding:12px 14px;text-align:left;cursor:pointer}
.card:hover{border-color:var(--accent)}
.card b{display:block;font-size:26px;line-height:1.2;font-variant-numeric:tabular-nums}
.card span{color:var(--muted);font-size:13px}
.card.cat-code b{color:var(--cat-code)}.card.cat-config b{color:var(--cat-config)}.card.cat-plugin b{color:var(--cat-plugin)}
.card.alert b{color:var(--warn)}
details.box{border:1px solid var(--border);background:var(--surface);border-radius:10px;padding:4px 18px;margin:12px 0}
details.box>summary{cursor:pointer;font-weight:600;font-size:17px;padding:10px 0}
.steps>li{margin:0 0 12px}
table{border-collapse:collapse;width:100%;margin:10px 0;font-size:14px}
th,td{border:1px solid var(--border);padding:6px 8px;text-align:left;vertical-align:top}
th{background:var(--surface-2)}
.tablewrap{overflow-x:auto}
.filters{position:sticky;top:0;z-index:2;background:var(--bg);border-bottom:1px solid var(--border);padding:12px 0;margin-top:28px;display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center}
.filters input[type=search]{flex:1 1 260px;min-width:0;border:1px solid var(--border);background:var(--surface);border-radius:8px;padding:7px 10px}
.filters select{border:1px solid var(--border);background:var(--surface);border-radius:8px;padding:6px 8px;max-width:100%}
.filters label{display:inline-flex;gap:5px;align-items:center;font-size:14px;white-space:nowrap}
.filters .count{color:var(--muted);font-size:14px;margin-left:auto}
.filters .reset{border:1px solid var(--border);background:var(--surface);border-radius:8px;padding:6px 10px;cursor:pointer}
.entry{border:1px solid var(--border);background:var(--surface);border-radius:10px;padding:14px 16px;margin:12px 0;scroll-margin-top:120px}
.entry:target{outline:2px solid var(--accent)}
.entry header{margin-bottom:8px}
.eid{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:14px;font-weight:600;text-decoration:none;overflow-wrap:anywhere}
.chips{display:inline-flex;flex-wrap:wrap;gap:4px;margin-left:8px;vertical-align:middle}
.chip{font-size:12px;border:1px solid var(--border);border-radius:999px;padding:0 8px;color:var(--muted);background:var(--surface-2)}
.chip.cat-code{color:var(--cat-code)}.chip.cat-config{color:var(--cat-config)}.chip.cat-plugin{color:var(--cat-plugin)}
.chip.req{color:var(--accent);background:var(--accent-soft);border-color:transparent}
.chip.warn-chip{color:var(--warn);background:var(--warn-soft);border-color:transparent}
dl{margin:0}
.row{display:grid;grid-template-columns:150px 1fr;gap:12px;border-top:1px solid var(--border);padding:8px 0}
dt{color:var(--muted);font-size:14px}
dd{margin:0;min-width:0}
dd p{margin:0 0 4px}
dd ul{margin:0;padding-left:20px}
ul.reqs{list-style:none;padding:0;margin-top:4px;font-size:14px;color:var(--muted)}
.req{font-weight:600;color:var(--accent)}
.label{font-size:13px;color:var(--muted);margin-top:4px}
.warn{color:var(--warn)}
.section-hint{margin:0 0 8px;color:var(--muted)}
.empty{color:var(--muted);padding:20px 0}
[hidden]{display:none!important}
@media (max-width:640px){.row{grid-template-columns:1fr;gap:2px}.top{flex-direction:column}.filters{position:static}h1{font-size:24px}}
`

const script = `
(function(){
  var root=document.documentElement,button=document.getElementById('theme');
  function label(){var dark=root.getAttribute('data-theme')==='dark'||(!root.getAttribute('data-theme')&&matchMedia('(prefers-color-scheme: dark)').matches);button.textContent=dark?'切换到浅色':'切换到深色';}
  button.addEventListener('click',function(){var dark=root.getAttribute('data-theme')==='dark'||(!root.getAttribute('data-theme')&&matchMedia('(prefers-color-scheme: dark)').matches);var next=dark?'light':'dark';root.setAttribute('data-theme',next);try{localStorage.setItem('upstream-differences-theme',next)}catch(e){}label();});
  label();
  var q=document.getElementById('q'),cat=document.getElementById('f-cat'),group=document.getElementById('f-group'),req=document.getElementById('f-req'),count=document.getElementById('count');
  var flags=[].slice.call(document.querySelectorAll('[data-flag]'));
  var entries=[].slice.call(document.querySelectorAll('.entry'));
  var sections=[].slice.call(document.querySelectorAll('section[data-section]'));
  entries.forEach(function(e){e._text=e.textContent.toLowerCase()});
  function apply(){
    var words=q.value.toLowerCase().split(/\\s+/).filter(Boolean),shown=0;
    var wanted=flags.filter(function(f){return f.checked}).map(function(f){return f.getAttribute('data-flag')});
    entries.forEach(function(e){
      var ok=(!cat.value||e.dataset.cat===cat.value)&&(!group.value||e.dataset.group===group.value)
        &&(!req.value||(' '+e.dataset.req+' ').indexOf(' '+req.value+' ')>=0)
        &&wanted.every(function(f){return (' '+e.dataset.flags+' ').indexOf(' '+f+' ')>=0})
        &&words.every(function(w){return e._text.indexOf(w)>=0});
      e.hidden=!ok;if(ok)shown++;
    });
    sections.forEach(function(s){var visible=s.querySelectorAll('.entry:not([hidden])').length;s.hidden=!visible;var n=s.querySelector('.n');if(n)n.textContent=visible;});
    count.textContent='显示 '+shown+' / '+entries.length+' 条';
    document.getElementById('none').hidden=shown>0;
  }
  function reset(){q.value='';cat.value='';group.value='';req.value='';flags.forEach(function(f){f.checked=false});apply();}
  [q,cat,group,req].concat(flags).forEach(function(el){el.addEventListener('input',apply);el.addEventListener('change',apply)});
  document.getElementById('reset').addEventListener('click',reset);
  [].slice.call(document.querySelectorAll('.card[data-set]')).forEach(function(card){card.addEventListener('click',function(){
    reset();var set=card.getAttribute('data-set').split('=');
    if(set[0]==='cat')cat.value=set[1];else if(set[0]==='flag')flags.forEach(function(f){if(f.getAttribute('data-flag')===set[1])f.checked=true});
    apply();document.getElementById('filters').scrollIntoView();
  })});
  function reveal(){var id=decodeURIComponent(location.hash.slice(1));var target=id&&document.getElementById(id);if(target&&target.classList.contains('entry')&&target.hidden){reset();target.scrollIntoView();}}
  window.addEventListener('hashchange',reveal);
  apply();reveal();
})();
`

const themeBoot = `(function(){try{var t=localStorage.getItem('upstream-differences-theme');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}})();`

/** 把事实渲染为完整的 HTML 页面（\n 换行，结尾一个换行）。 */
export function renderDifferencesHtml({ entries, catalogue, groups, upstream }) {
  const by = category => entries.filter(entry => entry.category === category)
  const count = predicate => entries.filter(predicate).length
  const cards = [
    ['全部差异', entries.length, '', ''],
    [categoryNames.code, by('code').length, 'cat=code', 'cat-code'],
    [categoryNames.config, by('config').length, 'cat=config', 'cat-config'],
    [categoryNames.plugin, by('plugin').length, 'cat=plugin', 'cat-plugin'],
    ['没有测试', count(entry => !entry.tests.length), 'flag=notest', 'alert'],
    ['没有验证证据', count(entry => !entry.evidence.length), 'flag=noevidence', 'alert'],
    ['只由产品决定删除', count(entry => entry.retire.type === 'product'), 'flag=product', ''],
    ['插件版本已变需复查', count(entry => entry.stale), 'flag=stale', count(entry => entry.stale) ? 'alert' : ''],
  ]
  const usedRequirements = Object.keys(catalogue.requirements).filter(id => entries.some(entry => entry.requirements.includes(id)))
  const option = (value, text) => `<option value="${escapeHtml(value)}">${escapeHtml(text)}</option>`
  const groupOptions = Object.entries(groups).map(([category, names]) =>
    `<optgroup label="${escapeHtml(categoryNames[category])}">${names.filter(name => entries.some(entry => entry.category === category && entry.group === name)).map(name => option(name, name)).join('')}</optgroup>`).join('')
  const short = text => text.length > 28 ? `${text.slice(0, 28)}…` : text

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
    '<div class="wrap">',
    '<div class="top"><div>',
    '<h1>与上游的差异</h1>',
    `<p class="lead">TokensCowork 与上游 Desktop / DSH 的每一处不同：改了上游代码、改了上游配置、在自己的插件里绕开上游。上游更新时用它确定要查什么；上游修好了就删掉我们的修改；上游改了相关代码就重新评估我们的修改。当前上游基线：Desktop <code>${escapeHtml(upstream.desktop.slice(0, 10))}</code>，DSH <code>${escapeHtml(upstream.dsh.slice(0, 10))}</code>（运行时 ${escapeHtml(upstream.runtime)}）。</p>`,
    '<p class="muted">由 <code>yarn product:upstream-differences</code> 从 <code>build/modules/*/overlays.mjs</code>、各模块 <code>review.json</code>、<code>build/modules/config-differences.json</code>、<code>build/modules/plugin-workarounds.json</code>、<code>build/modules/requirements.json</code>、<code>product.json</code> 与插件补丁生成，不要手改；过期或登记不完整时 <code>yarn test:build</code> 与 <code>yarn product:overlays --check</code> 失败。</p>',
    '</div><button class="theme" id="theme" type="button">切换主题</button></div>',
    '<div class="cards">',
    ...cards.map(([label, value, set, kind]) => set
      ? `<button class="card ${kind}" type="button" data-set="${set}"><b>${value}</b><span>${escapeHtml(label)}</span></button>`
      : `<div class="card ${kind}"><b>${value}</b><span>${escapeHtml(label)}</span></div>`),
    '</div>',
    '<details class="box" id="checklist" open><summary>上游升级检查清单（必做）</summary>',
    '<p>升级 Desktop 子模块（<code>product.json</code> 的 <code>desktop.commit</code>）、DSH（<code>deepseekHarnessCommit</code> / <code>runtimeVersion</code>）或内置插件 pin 时，按顺序做完，不跳步。目的有两个：找出<strong>上游已经实现、可以删掉</strong>的差异，以及找出<strong>会把上游新功能盖住</strong>的差异。</p>',
    `${checklist}`,
    '</details>',
    '<div class="filters" id="filters" role="search">',
    '<input type="search" id="q" placeholder="搜索 id、文件、需求、原因…" aria-label="搜索">',
    `<select id="f-cat" aria-label="类别">${option('', '全部类别')}${Object.entries(categoryNames).map(([value, text]) => option(value, text)).join('')}</select>`,
    `<select id="f-group" aria-label="模块或插件">${option('', '全部模块 / 插件')}${groupOptions}</select>`,
    `<select id="f-req" aria-label="需求">${option('', '全部需求')}${usedRequirements.map(id => option(id, `${id} ${short(catalogue.requirements[id])}`)).join('')}</select>`,
    '<label><input type="checkbox" data-flag="notest">没有测试</label>',
    '<label><input type="checkbox" data-flag="noevidence">没有证据</label>',
    '<label><input type="checkbox" data-flag="product">只由产品决定删除</label>',
    '<label><input type="checkbox" data-flag="stale">需复查</label>',
    '<button class="reset" id="reset" type="button">清除筛选</button>',
    '<span class="count" id="count"></span>',
    '</div>',
    '<p class="empty" id="none" hidden>没有符合筛选条件的差异。</p>',
  ]
  for (const category of Object.keys(categoryNames)) {
    lines.push(
      `<section data-section="${category}" id="section-${category}">`,
      `<h2>${escapeHtml(categoryNames[category])}（<span class="n">${by(category).length}</span>）</h2>`,
      `<p class="section-hint">${escapeHtml(categoryHints[category])}</p>`,
      ...by(category).map(entry => renderEntry(entry, catalogue)),
      '</section>',
    )
  }
  lines.push('</div>', `<script>${script}</script>`, '</body>', '</html>', '')
  return lines.join('\n')
}
