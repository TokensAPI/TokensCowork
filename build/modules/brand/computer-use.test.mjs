import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { harnessDir, readProduct } from '../../pipeline/paths.mjs'
import brand from './overlays.mjs'

const stage = harnessDir()
test('brand.shell-text covers Computer Use preview, first-use and input permission messages', {
  skip: !existsSync(resolve(stage, 'packages/computer-use/cua')) && 'deepseek-harness not checked out',
}, () => {
  const product = readProduct()
  const overlay = brand.find(item => item.id === 'brand.shell-text')
  const files = overlay.files({ stage })
  const sources = Object.fromEntries(Object.entries(files).map(([key, path]) => [key, readFileSync(resolve(stage, path), 'utf8')]))
  const output = overlay.apply(sources, { product })
  for (const file of ['client/locales.ts', 'first-use.ts', 'system-input-locales.ts']) {
    const key = Object.keys(files).find(key => files[key] === 'packages/computer-use/cua/src/' + file)
    assert.ok(key, file)
    assert.ok(output[key].includes(product.product.name), file)
    assert.ok(!output[key].includes('DeepSeek Harness'), file)
    if (file === 'client/locales.ts') {
      const previews = output[key].split('\n').filter(line => line.includes('showPreviewBody:'))
      assert.equal(previews.length, 8)
      for (const line of previews) assert.ok(line.includes(product.product.name), line)
    }
  }
})
