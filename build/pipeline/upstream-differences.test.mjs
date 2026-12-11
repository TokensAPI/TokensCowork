import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { test } from 'node:test'
import {
  checkDifferences, classifyRetire, collectDifferences, deriveConfigItems, docsPath, parsePatchRows, recheckSteps, validateEntries,
} from './upstream-differences.mjs'
import { entryFlags, renderDifferencesHtml } from './upstream-differences-html.mjs'

const root = resolve(import.meta.dirname, '../..')

test('docs/upstream-differences.html matches the overlay, config and plugin-workaround registries', async () => {
  assert.equal(await checkDifferences(), '', '运行 node build/pipeline/upstream-differences.mjs 重新生成后提交')
})

test('a stale or missing difference page is reported with the regenerate command', async t => {
  const directory = mkdtempSync(resolve(tmpdir(), 'upstream-differences-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const stale = resolve(directory, 'page.html')
  const current = readFileSync(resolve(root, docsPath), 'utf8')
  writeFileSync(stale, current.replace('<h1>与上游的差异</h1>', '<h1>与上游的差异（手改）</h1>'))
  assert.match(await checkDifferences({ path: stale }), /不一致（第 \d+ 行起），运行 node build\/pipeline\/upstream-differences\.mjs/u)
  // 只差换行风格不算过期：Windows 检出的 CRLF 与生成的 LF 等价。
  writeFileSync(stale, current.replace(/\r?\n/gu, '\r\n'))
  assert.equal(await checkDifferences({ path: stale }), '')
  assert.match(await checkDifferences({ path: resolve(directory, 'missing.html') }), /不存在/u)
})

test('every difference of every category is on the page with why, retire condition and re-check steps', async () => {
  const { entries, catalogue, errors } = await collectDifferences()
  assert.deepEqual(errors, [])
  const page = readFileSync(resolve(root, docsPath), 'utf8')
  for (const entry of entries) {
    assert.ok(entry.requirements.every(id => catalogue.requirements[id]), `${entry.id} 引用了目录外的需求`)
    assert.ok(entry.change.trim() && entry.why.trim() && entry.retireWhen.trim() && entry.recheck.length, `${entry.id} 缺少说明`)
    assert.ok(page.includes(`<article class="entry" id="${entry.id}"`), `${entry.id} 没有出现在页面里`)
  }
  assert.equal(new Set(entries.map(entry => entry.id)).size, entries.length)
  for (const category of ['code', 'config', 'plugin']) assert.ok(entries.some(entry => entry.category === category), `${category} 类没有条目`)
})

test('the page is self-contained: no external scripts, styles or fonts, and no timestamps', () => {
  const page = readFileSync(resolve(root, docsPath), 'utf8')
  assert.doesNotMatch(page, /<script[^>]+src=|<link[^>]+href=|@import|url\(\s*['"]?https?:/u)
  assert.doesNotMatch(page, /\b20\d\d-\d\d-\d\dT\d\d:/u)
  assert.match(page, /prefers-color-scheme:dark/u)
  assert.match(page, /:root\[data-theme="dark"\]/u)
})

test('retire conditions are classified as upstream, linked to another difference, or product-only', () => {
  const ids = ['m.a', 'm.b']
  const entry = retireWhen => ({ id: 'm.a', retireWhen })
  assert.equal(classifyRetire(entry('上游提供同等配置后删除。'), ids).type, 'upstream')
  assert.deepEqual(classifyRetire(entry('随 m.b 一起移除。'), ids), { type: 'linked', linked: ['m.b'] })
  assert.equal(classifyRetire(entry('随 m.b 一起删除，或上游支持时删除。'), ids).type, 'upstream')
  assert.equal(classifyRetire(entry('随产品品牌保留。'), ids).type, 'product')
  assert.equal(classifyRetire(entry('插件发布版本与产品运行时一致时，仍保留作为装配约束；不单独删除。'), ids).type, 'product')
})

test('patch rows: top-level ids are changes to upstream rows, insert ids are new rows, comments are ignored', () => {
  const rows = parsePatchRows([
    '# comment with - id: fake',
    '- id: ui-settings-models',
    '  disabled: true',
    '',
    "- id: 'tool-web'",
    '  disabled: false',
    '  config:',
    '    fetch: false  # inline comment',
    '- id: web',
    '  config:',
    '    searchProvider: ddg',
    '- insert:',
    '    - id: tokens-model-manager',
    "      name: '@tokens/dsh-model-manager'",
    '      config:',
    '        upstream: tokensapi',
    '    - id: second',
  ].join('\r\n'))
  assert.deepEqual(rows, [
    { id: 'ui-settings-models', changes: ['disable'] },
    { id: 'tool-web', changes: ['enable', 'config'] },
    { id: 'web', changes: ['config'] },
    { id: 'tokens-model-manager', changes: ['insert'] },
    { id: 'second', changes: ['insert'] },
  ])
  assert.deepEqual(parsePatchRows('- replace:\n    x: 1\n'), [{ unknown: 'replace' }])
})

const product = {
  desktop: { commit: 'a'.repeat(40), deepseekHarnessCommit: 'b'.repeat(40), runtimeVersion: '0.2.1', repository: 'https://example.invalid/desktop.git' },
  plugins: [{ id: 'sample', path: 'plugins/sample', version: '1.0.0', commit: 'c'.repeat(40), patch: 'cordis.patch.yml', runtimeDependencies: { '@deepseek-ai/x': '1.0.0' } }],
}
const files = {
  'cordis.patch.yml': '- id: upstream-row\n  disabled: true\n- insert:\n    - id: sample\n',
  'dsh/index.js': '// code\n',
  'test/test_cases.csv': 'id,title\nCASE-001,works\n',
}
const readerFor = () => file => files[file]

test('config differences are derived from product.json and plugin patches', () => {
  const items = deriveConfigItems(product, root, readerFor)
  assert.deepEqual([...items.keys()].sort(), [
    'dependency:@deepseek-ai/x', 'insert:sample/sample', 'lockfile', 'patch:sample/upstream-row', 'pin:desktop', 'pin:dsh', 'pin:runtime',
  ])
  assert.match(items.get('patch:sample/upstream-row'), /停用 `upstream-row`/u)
  assert.throws(() => deriveConfigItems(product, root, () => () => undefined), /读不到 plugins\/sample\/cordis\.patch\.yml/u)
})

const catalogue = { requirements: { E1: '模型可用' } }
const configEntry = fields => ({
  id: 'config.sample', group: 'sample', title: 't', inputs: ['dsh'], upstream: 'u', change: 'c', requirements: ['E1'], why: 'w',
  retireWhen: '上游提供后删除', recheck: ['查'], tests: [], evidence: [], location: ['product.json'],
  claims: ['pin:desktop', 'pin:dsh', 'pin:runtime', 'dependency:@deepseek-ai/x', 'insert:sample/sample', 'patch:sample/upstream-row', 'lockfile'],
  ...fields,
})
const pluginEntry = fields => ({
  id: 'plugin.sample.thing', plugin: 'sample', checkedVersion: '1.0.0', title: 't', inputs: ['dsh'], files: ['dsh/index.js'], symbol: 's',
  upstream: 'u', change: 'c', requirements: ['E1'], why: 'w', retireWhen: '上游修复后删除', recheck: ['查'], tests: [], cases: ['CASE-001'], evidence: [],
  ...fields,
})
const validate = ({ config = [configEntry({})], workarounds = [pluginEntry({})] } = {}) => validateEntries({
  config: { entries: config }, workarounds: { entries: workarounds }, overlayIds: ['runtime.x'], product, catalogue,
  derived: deriveConfigItems(product, root, readerFor), base: root, readerFor,
})

test('a complete registry validates', () => {
  assert.deepEqual(validate(), [])
})

test('a difference without why, retire condition or re-check steps fails validation', () => {
  assert.match(validate({ config: [configEntry({ why: '' })] }).join('\n'), /config\.sample 缺少 why/u)
  assert.match(validate({ config: [configEntry({ retireWhen: ' ' })] }).join('\n'), /缺少 retireWhen/u)
  assert.match(validate({ workarounds: [pluginEntry({ recheck: [] })] }).join('\n'), /plugin\.sample\.thing 缺少 recheck/u)
  assert.match(validate({ workarounds: [pluginEntry({ upstream: undefined })] }).join('\n'), /缺少 upstream/u)
  assert.match(validate({ config: [configEntry({ requirements: ['Z9'] })] }).join('\n'), /需求编号 Z9/u)
  assert.match(validate({ workarounds: [pluginEntry({ id: 'runtime.x' })] }).join('\n'), /id 必须形如|重复/u)
})

test('a newly disabled or added upstream row without a registry entry fails, and so does a stale claim', () => {
  const unclaimed = validate({ config: [configEntry({ claims: configEntry({}).claims.filter(key => key !== 'patch:sample/upstream-row') })] })
  assert.match(unclaimed.join('\n'), /新出现的上游配置差异 patch:sample\/upstream-row（sample 补丁停用 `upstream-row`）没有登记/u)
  const gone = validate({ config: [configEntry({ claims: [...configEntry({}).claims, 'patch:sample/removed-row'] })] })
  assert.match(gone.join('\n'), /认领的 patch:sample\/removed-row 已不存在/u)
  const twice = validate({ config: [configEntry({}), configEntry({ id: 'config.other', claims: ['lockfile'] })] })
  assert.match(twice.join('\n'), /lockfile 同时被 config\.sample 与 config\.other 认领/u)
})

test('a plugin workaround must point at files, tests and cases that exist at the pinned commit', () => {
  assert.match(validate({ workarounds: [pluginEntry({ files: ['gone.js'] })] }).join('\n'), /plugins\/sample\/gone\.js 在固定提交上不存在/u)
  assert.match(validate({ workarounds: [pluginEntry({ cases: ['CASE-002'] })] }).join('\n'), /用例 CASE-002 不在/u)
  assert.match(validate({ workarounds: [pluginEntry({ plugin: 'nope' })] }).join('\n'), /plugin nope 不在 product\.json/u)
  assert.match(validate({ workarounds: [pluginEntry({ watch: ['dsh:packages/does-not-exist.ts'] })] }).join('\n'), /watch 的上游文件不存在/u)
})

const overlayFact = fields => ({
  id: 'runtime.sample', category: 'code', group: 'runtime', phase: 'prepare', kind: 'workaround', inputs: ['desktop'], action: 'apply',
  conditional: false, targets: ['desktop/a.ts'], locations: [{ kind: 'desktop', input: 'desktop', repo: 'desktop', file: 'a.ts' }],
  change: '改 <a> | b', why: '原因', retireWhen: '上游修复后删除。', retire: { type: 'upstream', linked: [] },
  requirements: ['E1'], tests: ['build/modules/runtime/sample.test.mjs'], evidence: ['2026-12-01：通过'],
  recheck: ['查'], location: ['build/modules/runtime/overlays.mjs'], ...fields,
})

test('the rendered page has summary cards, filters, three sections and escaped entries; output is deterministic', () => {
  const model = {
    catalogue: { requirements: { E1: '模型可用', A1: '产品名' } },
    groups: { code: ['runtime'], config: ['sample'], plugin: ['sample'] },
    upstream: { desktop: 'a'.repeat(40), dsh: 'b'.repeat(40), runtime: '0.2.1' },
    entries: [
      overlayFact({}),
      overlayFact({ id: 'runtime.untested', tests: [], evidence: [], retire: { type: 'product', linked: [] } }),
      { ...configEntry({}), category: 'config', derived: [{ key: 'lockfile', text: '锁文件' }], retire: { type: 'upstream', linked: [] } },
      { ...pluginEntry({}), category: 'plugin', group: 'sample', pluginPath: 'plugins/sample', currentVersion: '1.1.0', stale: true, retire: { type: 'upstream', linked: [] } },
    ],
  }
  const page = renderDifferencesHtml(model)
  assert.equal(page, renderDifferencesHtml(model))
  assert.ok(page.endsWith('</html>\n') && !page.includes('\r'))
  assert.match(page, /<b>4<\/b><span>全部差异/u)
  assert.match(page, /<b>3<\/b><span>没有测试/u)
  assert.match(page, /<b>1<\/b><span>插件版本已变需复查/u)
  for (const id of ['q', 'f-cat', 'f-group', 'f-req', 'theme', 'checklist']) assert.match(page, new RegExp(`id="${id}"`, 'u'))
  for (const flag of ['notest', 'noevidence', 'product', 'stale']) assert.match(page, new RegExp(`data-flag="${flag}"`, 'u'))
  assert.match(page, /<option value="E1">E1 模型可用<\/option>/u)
  assert.doesNotMatch(page, /<option value="A1">/u, '没有条目用到的需求不进筛选')
  assert.match(page, /改 &lt;a&gt; \| b/u)
  assert.match(page, /data-flags="notest noevidence product"/u)
  assert.match(page, /核对于 1\.0\.0，当前 1\.1\.0：需复查/u)
  assert.match(page, /推导项 <code>lockfile<\/code>/u)
  assert.match(page, /用例：<code>CASE-001<\/code>/u)
  for (const title of ['上游原本怎样', '我们改成什么', '为什么', '什么时候可以去掉', '上游更新后检查什么', '测试与证据', '位置']) {
    assert.equal(page.split(`<dt>${title}</dt>`).length - 1, 4, `每条都有「${title}」`)
  }
  assert.ok(page.indexOf('data-section="code"') < page.indexOf('data-section="config"'))
  assert.ok(page.indexOf('data-section="config"') < page.indexOf('data-section="plugin"'))
  assert.deepEqual(entryFlags(model.entries[3]), ['notest', 'noevidence', 'stale'])
})

test('re-check steps follow the overlay action, phase, upstream source and kind', () => {
  const fact = fields => ({ ...overlayFact({}), tests: ['build/modules/runtime/sample.test.mjs'], ...fields })
  const run = recheckSteps(fact({ action: 'run', kind: 'customization' }))
  assert.match(run[0], /product:check-desktop/u)
  assert.ok(run.some(step => /产品定制/u.test(step)))
  assert.match(recheckSteps(fact({ action: 'copy' }))[0], /整文件替换/u)
  const installed = recheckSteps(fact({
    phase: 'installed', kind: 'compatibility',
    locations: [{ kind: 'package', input: 'dsh', package: '@deepseek-ai/dsh-agent' }, { kind: 'package', input: 'package', package: 'pi' }],
  }))
  assert.match(installed[0], /已安装副本/u)
  assert.ok(installed.some(step => /upstream-diff dsh=/u.test(step)))
  assert.ok(installed.some(step => /npm diff/u.test(step)))
  const plugin = recheckSteps(fact({ locations: [{ kind: 'plugin', input: 'plugin:tokens-login', plugin: 'tokens-login', file: 'x.js' }] }))
  assert.ok(plugin.some(step => step.includes('--upstream-diff plugin:tokens-login=')))
  assert.ok(recheckSteps(fact({})).some(step => step.includes('--test-concurrency=1 build/modules/runtime/sample.test.mjs')))
})
