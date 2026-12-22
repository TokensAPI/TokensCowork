// rc.3 supports filtered listing natively. Keep the market adapter host-only.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { namedListing, productPluginsUpdateInMarket } from './overlays.mjs'

const root = resolve(import.meta.dirname, '..', '..', '..')
const managerSource = resolve(root, 'deepseek-harness/packages/boot/plugin-manager/src/index.ts')
const product = JSON.parse(readFileSync(resolve(root, 'product.json'), 'utf8'))

test('listNamedBundles lists only the named packages and the remote listBundles() is untouched', { skip: !existsSync(managerSource) && 'deepseek-harness not checked out' }, () => {
  const patched = namedListing(readFileSync(managerSource, 'utf8'))
  assert.match(patched, /listBundles\(options\?: ListBundlesOptions\)/u)
  assert.match(patched, /\n  \}\n\n  listNamedBundles\(names: readonly string\[\]\): Promise<BundleInfo\[\]> \{\n    return this\.listBundles\(\{ names \}\)/u)
  // Composes with the other overlay on the same file (market updates only through the product market).
  assert.ok(productPluginsUpdateInMarket(patched, product).includes('TokensCowork: the product market (private registry, rollout answers)'))
})
