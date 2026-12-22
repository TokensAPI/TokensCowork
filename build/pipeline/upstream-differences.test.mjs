import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { renderDifferencesHtml, statusNames } from './upstream-differences-html.mjs'
import { checkDifferences, collectDifferences, parsePatchRows, validateFeatures } from './upstream-differences.mjs'

const root = resolve(import.meta.dirname, '..', '..')
const catalogue = { requirements: { A1: '品牌', G14: '插件入口' } }

/** 最小正文：一章一节，一个或多个当前差异点。 */
function features(overrides = {}) {
  const point = {
    id: 'P1', kind: 'product', title: '市场', requirements: ['G14'],
    upstream: '上游', ours: '我们', why: '原因', ifUpstream: '上游改了', refs: ['market.package'],
    implementation: { status: 'implemented', how: '市场包' },
  }
  return {
    audit: { review: { A1: '品牌', G14: '入口' } },
    chapters: [{
      id: 'market', prefix: 'P', title: '插件市场', summary: '一句话', intro: '说明',
      sections: [{ id: 'market-source', title: '来源', points: [point, ...overrides.points ?? []] }],
      log: [{ date: '2026-12-11', version: '0.8.1', text: '对照' }],
    }],
    extras: overrides.extras ?? [],
    appendixB: { intro: 'B', groups: [] },
  }
}

test('the generated page is current and every registration is placed', async () => {
  assert.equal(await checkDifferences({ base: root }), '')
})

test('the published architecture page is readable without internal ticket references', () => {
  const page = readFileSync(resolve(root, 'docs/upstream-differences.html'), 'utf8')
  assert.deepEqual(page.match(/(?<![a-z0-9])T[0-9]{4,}(?![a-z0-9])/giu) ?? [], [])
})

test('the registry covers the current product requirements without a historical baseline', async () => {
  const model = await collectDifferences(root)
  assert.deepEqual(model.errors, [])
  const points = model.features.chapters.flatMap(chapter => chapter.sections.flatMap(section => section.points))
  const ids = new Set(points.map(point => point.id))
  assert.deepEqual(Object.keys(model.features.audit.review).sort(), Object.keys(model.catalogue.requirements).sort())
  assert.equal(ids.size, points.length)
  for (const point of points) assert.ok(Object.hasOwn(statusNames, point.implementation.status), point.id)
  // 每个产品 bundle 行都有登记（说明取自补丁里该行上方的注释）。
  const bundle = parsePatchRows(readFileSync(resolve(root, 'build/modules/product/desktop-product.cordis.patch.yml'), 'utf8'))
  for (const row of bundle) assert.ok(model.entries.some(entry => entry.id === `config.bundle.${row.id}` && entry.why), row.id)
})

test('review catches missing mappings, empty notes and stale ids', () => {
  const doc = features()
  doc.audit = { review: { A1: '说明', G14: ' ', Z9: '旧条目' } }
  const errors = validateFeatures(doc, ['market.package'], catalogue).join('\n')
  assert.match(errors, /需求 A1 未关联差异点/u)
  assert.match(errors, /需求 G14 缺少核对说明/u)
  assert.match(errors, /核对说明引用未知需求 Z9/u)
})

test('a point must map to a requirement or explain its technical purpose', () => {
  const doc = features()
  const point = doc.chapters[0].sections[0].points[0]
  point.requirements = []
  assert.match(validateFeatures(doc, ['market.package'], catalogue).join('\n'), /需要关联产品需求/u)
  point.technicalScope = '平台依赖'
  assert.doesNotMatch(validateFeatures(doc, ['market.package'], catalogue).join('\n'), /需要关联产品需求/u)
})

test('a missing point must say what is missing, how to fix it and how much work it is', () => {
  const doc = features()
  doc.chapters[0].sections[0].points[0].implementation = { status: 'missing', how: '只做到一半' }
  const errors = validateFeatures(doc, ['market.package'], catalogue).join('\n')
  assert.match(errors, /implementation\.gap/u)
  assert.match(errors, /implementation\.fix/u)
  assert.match(errors, /implementation\.effort/u)
})

test('a new implementation needs no previous version register', () => {
  const extra = { ...features().chapters[0].sections[0].points[0], id: 'P16', requirements: ['A1'] }
  const doc = features({ points: [extra] })
  assert.deepEqual(validateFeatures(doc, ['market.package'], catalogue), [])
  delete doc.audit.review
  assert.match(validateFeatures(doc, ['market.package'], catalogue).join('\n'), /缺少产品需求核对说明/u)
})

test('unplaced registrations, unknown refs, unknown requirements and dangling [[ids]] fail', () => {
  const doc = features({ extras: [{ id: 'X1', title: '更多', where: '侧栏', text: '见 [[P9]]', suggest: '定' }] })
  doc.chapters[0].sections[0].points[0].requirements.push('Z9')
  doc.chapters[0].sections[0].points[0].refs.push('market.nope')
  const errors = validateFeatures(doc, ['market.package', 'product.bundle'], catalogue).join('\n')
  assert.match(errors, /product\.bundle 没有被任何差异点/u)
  assert.match(errors, /market\.nope 不在/u)
  assert.match(errors, /需求 Z9/u)
  assert.match(errors, /\[\[P9\]\] 不存在/u)
})

test('patch rows carry the comment right above them; a row without one shares its group comment', () => {
  const rows = parsePatchRows([
    '# header', '', '# DeepSeek routes', '- id: llm-deepseek', '  disabled: true', '', '- id: llm-deepseek-account', '  disabled: true',
    '', '# prompt', '- id: system-prompt', '  config:', '    a: 1', '- insert:', '    - id: added',
  ].join('\n'))
  assert.deepEqual(rows.map(row => [row.id, row.changes.join('+'), row.comment]), [
    ['llm-deepseek', 'disable', 'DeepSeek routes'],
    ['llm-deepseek-account', 'disable', 'DeepSeek routes'],
    ['system-prompt', 'config', 'prompt'],
    ['added', 'insert', ''],
  ])
})

test('the page shows current implementation and requirement status', () => {
  const doc = features()
  const html = renderDifferencesHtml({
    entries: [{ id: 'market.package', category: 'code', group: 'market', kind: 'customization', inputs: ['product'], action: 'copy', targets: ['a'], change: '市场包。', retireWhen: '产品决定。', recheck: ['doctor'], tests: [], location: ['build/modules/market/overlays.mjs'], points: [], requirements: ['G14'] }],
    features: { ...doc, audit: { ticket: 'T0134', date: '2026-12-11', method: '截图' } },
    catalogue,
    groups: { code: ['market'], config: [], plugin: [] },
    upstream: { tag: 'dsh-v0.2.3-alpha.4', commit: 'da0d9842537f', runtime: '0.2.3-alpha.4', version: '0.8.1' },
  })
  assert.match(html, /当前功能与实现总表/u)
  assert.match(html, /<td class="pid"><a href="#P1">P1<\/a><\/td><td>市场<\/td><td class="st"><span class="tag st st-implemented">/u)
  assert.match(html, /<div class="row implementation"><dt>当前状态<\/dt>/u)
})
