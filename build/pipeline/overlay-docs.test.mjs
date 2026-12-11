import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { test } from 'node:test'
import {
  checkOverlayDocs, classifyRetire, collectOverlayFacts, docsPath, recheckSteps, renderOverlayDocs,
} from './overlay-docs.mjs'

const root = resolve(import.meta.dirname, '../..')

test('docs/overlays.md matches the overlay registry, reviews and requirement catalogue', async () => {
  assert.equal(await checkOverlayDocs(), '', '运行 node build/pipeline/overlay-docs.mjs 重新生成后提交')
})

test('a stale or missing overlay document is reported with the regenerate command', async t => {
  const directory = mkdtempSync(resolve(tmpdir(), 'overlay-docs-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const stale = resolve(directory, 'overlays.md')
  const current = readFileSync(resolve(root, docsPath), 'utf8')
  writeFileSync(stale, current.replace('## 概览', '## 概览（手改）'))
  assert.match(await checkOverlayDocs({ path: stale }), /不一致（第 \d+ 行起），运行 node build\/pipeline\/overlay-docs\.mjs/u)
  // 只差换行风格不算过期：Windows 检出的 CRLF 与生成的 LF 等价。
  writeFileSync(stale, current.replace(/\r?\n/gu, '\r\n'))
  assert.equal(await checkOverlayDocs({ path: stale }), '')
  assert.match(await checkOverlayDocs({ path: resolve(directory, 'missing.md') }), /不存在/u)
})

test('every registered overlay is documented under a catalogued requirement with its retire condition', async () => {
  const { facts, catalogue } = await collectOverlayFacts()
  const document = readFileSync(resolve(root, docsPath), 'utf8')
  for (const fact of facts) {
    assert.ok(fact.requirements.every(id => catalogue.requirements[id]), `${fact.id} 引用了目录外的需求`)
    assert.ok(fact.changes.trim() && fact.why.trim() && fact.retireWhen.trim(), `${fact.id} 缺少说明`)
    assert.ok(document.includes(`##### \`${fact.id}\``), `${fact.id} 没有出现在文档里`)
  }
  assert.equal(new Set(facts.map(fact => fact.id)).size, facts.length)
})

test('retire conditions are classified as upstream, linked to another overlay, or product-only', () => {
  const ids = ['m.a', 'm.b']
  const overlay = retireWhen => ({ id: 'm.a', retireWhen })
  assert.equal(classifyRetire(overlay('上游提供同等配置后删除。'), ids).type, 'upstream')
  assert.deepEqual(classifyRetire(overlay('随 m.b 一起移除。'), ids), { type: 'linked', linked: ['m.b'] })
  assert.equal(classifyRetire(overlay('随 m.b 一起删除，或上游支持时删除。'), ids).type, 'upstream')
  assert.equal(classifyRetire(overlay('随产品品牌保留。'), ids).type, 'product')
  assert.equal(classifyRetire(overlay('插件发布版本与产品运行时一致时，仍保留作为装配约束；不单独删除。'), ids).type, 'product')
})

const fact = fields => ({
  id: 'runtime.sample', module: 'runtime', phase: 'prepare', kind: 'workaround', upstream: ['desktop'], action: 'apply',
  conditional: false, targets: ['desktop/a.ts'], locations: [{ kind: 'desktop', input: 'desktop', repo: 'desktop', file: 'a.ts' }],
  changes: '改 a | b', why: '原因', retireWhen: '上游修复后删除。', retire: { type: 'upstream', linked: [] },
  requirements: ['E5'], tests: ['build/modules/runtime/sample.test.mjs'], stagingSpecs: [], evidence: ['2026-12-01：通过'],
  ...fields,
})

test('the rendered document summarises gaps, groups by requirement and cross-links secondary requirements', () => {
  const catalogue = {
    categories: { A: '品牌', E: '运行时' },
    requirements: { A1: '显示产品名', E5: '回答不被截断', E6: '带会话头' },
  }
  const facts = [
    fact({}),
    fact({ id: 'runtime.untested', requirements: ['E6', 'E5'], tests: [], evidence: [], retire: { type: 'product', linked: [] }, retireWhen: '随产品品牌保留。' }),
  ]
  const text = renderOverlayDocs({ facts, catalogue, upstream: { desktop: 'a'.repeat(40), dsh: 'b'.repeat(40), runtime: '0.2.1' } })
  assert.match(text, /\| runtime \| 2 \| 2 \| 0 \| 0 \| 0 \| 0 \| 0 \| 0 \| 2 \| 0 \| 1 \| 1 \| 1 \|/u)
  assert.match(text, /\*\*没有构建测试的覆盖（1）\*\*\n\n- \[`runtime\.untested`\]/u)
  assert.match(text, /\*\*没有删除条件的覆盖（0）\*\*：无/u)
  assert.match(text, /## 上游升级检查清单（必做）/u)
  assert.doesNotMatch(text, /### A\. 品牌/u, '没有覆盖的需求分类不出现')
  assert.ok(text.indexOf('#### E5 回答不被截断') < text.indexOf('##### `runtime.sample`'))
  assert.match(text, /#### E5 回答不被截断\n\n另见：\[`runtime\.untested`\]/u)
  assert.match(text, /\| 改 a \\\| b \|/u, '附录表格里的竖线要转义')
  assert.ok(text.endsWith('\n') && !text.includes('\r'))
})

test('re-check steps follow the overlay action, phase, upstream source and kind', () => {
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
