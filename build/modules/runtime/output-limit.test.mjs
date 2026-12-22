// runtime.output-limit：在固定的上游 pi-ai patch 上叠加 hunk 的转换函数。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { addOutputLimitHunk, OUTPUT_LIMIT_HUNK, PI_AI_PATCH } from './overlays.mjs'

const pinned = resolve(import.meta.dirname, '../../../deepseek-harness', PI_AI_PATCH)

test('appends the clamp hunk to the pinned upstream pi-ai patch, once', { skip: !safeRead(pinned) && 'deepseek-harness 子模块未检出' }, () => {
  const upstream = readFileSync(pinned, 'utf8')
  const patched = addOutputLimitHunk(upstream)
  assert.ok(patched.startsWith(upstream.replaceAll('\r\n', '\n')))
  assert.ok(patched.endsWith(OUTPUT_LIMIT_HUNK))
  assert.throws(() => addOutputLimitHunk(patched), /simple-options\.js/u)
})

test('the hunk keeps the configured limit only when no usage was reported', () => {
  assert.match(OUTPUT_LIMIT_HUNK, /^@@ -13,7 \+13,14 @@/mu)
  assert.match(OUTPUT_LIMIT_HUNK, /^\+    if \(estimate\.lastUsageIndex === null\)$/mu)
  assert.match(OUTPUT_LIMIT_HUNK, /^-    const input = estimateContextTokens\(context\)\.tokens;$/mu)
  const removed = OUTPUT_LIMIT_HUNK.split('\n').filter(line => line.startsWith('-') && !line.startsWith('---'))
  const added = OUTPUT_LIMIT_HUNK.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++'))
  assert.equal(removed.length, 1)
  assert.equal(added.length, 8)
})

test('refuses an upstream patch whose anchor file changed', () => {
  assert.throws(() => addOutputLimitHunk('diff --git a/dist/other.js b/dist/other.js\n'), /openai-completions/u)
})

function safeRead(path) {
  try { return readFileSync(path, 'utf8') } catch { return undefined }
}
