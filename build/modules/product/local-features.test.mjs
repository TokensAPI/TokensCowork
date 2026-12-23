import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { harnessDir, readProduct } from '../../pipeline/paths.mjs'
import { installPolicy } from '../market/install-policy.mjs'
import runtime from '../runtime/overlays.mjs'

const product = readProduct()
const read = file => readFileSync(resolve(harnessDir(), file), 'utf8').replaceAll('\r\n', '\n')
const transform = overlay => overlay.apply(Object.fromEntries(Object.entries(overlay.files)
  .map(([name, path]) => [name, read(path)])), { product })

test('every preset limits summary generation in its own compaction scope', () => {
  const presets = transform(runtime.find(o => o.id === 'runtime.preset-compaction-limit'))
  const manifest = JSON.parse(read('packages/bundle/web-app/package.json'))
  const names = manifest.dsh.bundle.patch.flatMap(p => p.match(/presets\/(.+)\.patch\.yml$/u)?.slice(1) ?? [])
  assert.deepEqual(Object.keys(presets).sort(), names.sort())
  for (const [name, text] of Object.entries(presets)) {
    assert.match(text, /- id: compaction-basic\s+name: '@deepseek-ai\/dsh-compaction-basic'\s+config:\s+maxTokens: 32768\b/u, name)
    assert.doesNotMatch(text, /maxTokens: 32768\s+config:/u)
  }
})

test('Desktop guards public calls before approval or removal and exposes no install override via Remote', () => {
  const { manager, tools, creator } = transform(installPolicy)
  assert.match(manager, /profile\.name === 'desktop' .*startedBundles\.includes\("@tokenscowork\/desktop-product"\)/u)
  for (const name of ['installBundle', 'updateBundle']) {
    const method = manager.slice(manager.indexOf(name + '(', manager.indexOf('  @Remote\n  ' + (name === 'updateBundle' ? 'async ' : '') + name)))
    assert.match(method, /^[^{]+\{\s+if \(this\.productMarketOnly\) return/u)
  }
  assert.doesNotMatch(manager, /@Remote\s+(?:async )?installProductBundle/u)
  assert.match(manager, /productMarketOnly \? \[\] : OFFICIAL_ON_DEMAND_CATALOG/u)
  assert.ok(tools.indexOf('ctx.pluginManager.productMarketOnly') >= 0)
  assert.ok(tools.indexOf('ctx.pluginManager.productMarketOnly') < tools.indexOf('await approveEscalation'))
  assert.match(creator, /await validateGeneratedBundle\(directory, bundleName\)[\s\S]+manager\.installProductBundle/u)
})
