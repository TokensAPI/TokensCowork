import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { harnessDir } from '../../pipeline/paths.mjs'
import runtime from './overlays.mjs'

test('the product keeps the pinned DSH pi-ai patch and lock hash', () => {
  const upstream = readFileSync(resolve(harnessDir(), 'pnpm-lock.yaml'), 'utf8')
  const patch = readFileSync(new URL('../../pipeline/product-lock.patch', import.meta.url), 'utf8')
  const entry = upstream.match(/'@earendil-works\/pi-ai@[^']+': ([a-f0-9]{64})/u)
  assert.ok(entry)
  assert.ok(!patch.includes('-  ' + entry[0]))
  assert.ok(!runtime.some(item => item.id === 'runtime.output-limit'))
  const tests = runtime.find(item => item.id === 'runtime.model-budget-tests')
  assert.deepEqual(Object.keys(tests.files), ['spec'])
  assert.match(tests.files.spec.path, /\/tests\/tokenscowork-output-limit\.spec\.ts$/u)
})

test('the pinned official summary and threshold defaults match the documented budget', () => {
  const source = readFileSync(resolve(harnessDir(), 'packages/compaction/compaction-basic/src/config.ts'), 'utf8')
  assert.match(source, /const DEFAULT_THRESHOLD_RATIO = 0\.9\b/u)
  assert.match(source, /const DEFAULT_HEADROOM_TOKENS = 32_768\b/u)
  assert.match(source, /const DEFAULT_SUMMARY_TOKENS = 65_536\b/u)
})
