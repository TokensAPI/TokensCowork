// brand.preset-persona：Agent 预设的身份句换成产品名（会话实际以预设身份句开头，需求 A5）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import brand, { PRESET_PERSONA, presetPersona } from './overlays.mjs'

const presets = resolve(import.meta.dirname, '../../../deepseek-harness/packages/bundle/web-app/presets')

test('every shipped preset uses the product identity without changing its tools', () => {
  const overlay = brand.find(item => item.id === 'brand.preset-persona')
  const { patch } = JSON.parse(readFileSync(resolve(presets, '../package.json'), 'utf8')).dsh.bundle
  const files = patch.filter(path => path.includes('/presets/')).map(path => path.replace('./', 'packages/bundle/web-app/'))
  assert.deepEqual(Object.values(overlay.files).sort(), files.sort())
  const input = Object.fromEntries(Object.keys(overlay.files).map(name => [name,
    readFileSync(resolve(presets, `${name}.patch.yml`), 'utf8')]))
  const output = overlay.apply(input)
  for (const name of Object.keys(input)) {
    const out = output[name]
    assert.ok(out.includes('TokensCowork'), `${name} 应带产品身份`)
    assert.ok(!out.includes(PRESET_PERSONA), `${name} 不应保留上游身份句`)
    assert.doesNotMatch(out, /DeepSeek|深度求索/u)
    const tools = text => text.slice(text.indexOf('\n          - id:', text.indexOf('prefix:')))
    assert.equal(tools(out), tools(input[name]))
    if (name === 'chat' || name === 'minimal') {
      assert.match(out, /complete: true\s+includeRuntimeContext: false/u)
    }
  }
})

test('a preset whose persona line moved fails loudly instead of shipping the upstream identity', () => {
  assert.throws(() => presetPersona('plugins:\n  - id: persona\n    config:\n      prefix: Something else.\n', 'moved'))
})
