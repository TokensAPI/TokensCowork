// brand.preset-persona：Agent 预设的身份句换成产品名（会话实际以预设身份句开头，需求 A5）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { PRESET_PERSONA, PRODUCT_PERSONA, presetPersona } from './overlays.mjs'

const presets = resolve(import.meta.dirname, '../../../deepseek-harness/packages/bundle/web-app/presets')

test('the three product presets open with the TokensCowork identity and never name DeepSeek Harness', () => {
  for (const name of ['standard', 'ptc', 'cordis']) {
    const out = presetPersona(readFileSync(resolve(presets, `${name}.patch.yml`), 'utf8'), name)
    assert.ok(out.includes(PRODUCT_PERSONA), `${name} 应带产品身份`)
    assert.ok(!out.includes(PRESET_PERSONA), `${name} 不应保留上游身份句`)
    assert.doesNotMatch(out, /DeepSeek Harness/u, `${name} 不应出现 DeepSeek Harness`)
  }
})

test('a preset whose persona line moved fails loudly instead of shipping the upstream identity', () => {
  assert.throws(() => presetPersona('plugins:\n  - id: persona\n    config:\n      prefix: Something else.\n', 'moved'))
})
