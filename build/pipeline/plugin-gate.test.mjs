// 插件真实宿主回归门禁：计划与参数（不启动宿主）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { buildPlan, parseOptions, summarize } from './plugin-gate.mjs'
import { readProduct, root } from './paths.mjs'

const config = JSON.parse(readFileSync(resolve(root, 'build/pipeline/plugin-gate.json'), 'utf8'))
const product = readProduct()

test('contracts cover every built-in plugin and the listed market plugins; cases only the built-ins', () => {
  const builtins = product.plugins.filter(plugin => plugin.officialBase === 'builtin').map(plugin => plugin.id)
  const contracts = buildPlan({ product, config, mode: 'contracts' })
  assert.deepEqual(contracts.filter(item => item.kind === 'builtin').map(item => item.id), builtins)
  assert.deepEqual(contracts.filter(item => item.kind === 'market').map(item => item.id), config.market.map(entry => entry.id))
  assert.ok(buildPlan({ product, config, mode: 'cases' }).every(item => item.kind === 'builtin'))
  assert.deepEqual(buildPlan({ product, config, mode: 'contracts', kind: 'market' }).map(item => item.kind), config.market.map(() => 'market'))
})

test('exemptions name only built-in plugins', () => {
  const builtins = new Set(product.plugins.filter(plugin => plugin.officialBase === 'builtin').map(plugin => plugin.id))
  for (const mode of ['contracts', 'cases']) for (const id of Object.keys(config.exempt[mode])) assert.ok(builtins.has(id), `${mode}: ${id}`)
})

test('options and case counts', () => {
  assert.deepEqual([...parseOptions(['contracts', '--only', 'a, b', '--kind', 'market']).only], ['a', 'b'])
  assert.equal(parseOptions(['cases', '--plan']).plan, true)
  assert.throws(() => parseOptions(['nope']))
  assert.deepEqual(summarize('PASS x\nFAIL y\nNOT EXECUTED z\n\x1b[32mPASS\x1b[0m'), { pass: 2, fail: 1, notExecuted: 1 })
})
