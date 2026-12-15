// T0138: the plugin manager gains a host-side listNamedBundles(names); the @Remote listBundles() keeps its upstream
// signature, because the gateway checks the declared argument count and the official 插件 page calls it with none.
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
  // The gateway rejects a zero-argument call to a method declared with a parameter (expected 1 argument(s), got 0).
  assert.match(patched, /@Remote\n {2}listBundles\(\): Promise<BundleInfo\[\]> \{/u)
  assert.doesNotMatch(patched, /listBundles\(names/u)
  // Not exposed to clients: no @Remote right above it.
  assert.match(patched, /\n {2}\}\n\n {2}\/\/ TokensCowork: host-side only[^\n]*\n(?: {2}\/\/[^\n]*\n)* {2}listNamedBundles\(names: readonly string\[\]\): Promise<BundleInfo\[\]> \{\n {4}return Promise\.resolve\(\)\.then\(\(\) => this\.listing\(new Set\(names\)\)\)/u)
  // listing(only) is the upstream filter the plugin-reference channel already uses.
  assert.match(patched, /private listing\(only\?: ReadonlySet<string>\): BundleInfo\[\]/u)
  // Composes with the other overlay on the same file (market updates only through the product market).
  assert.ok(productPluginsUpdateInMarket(patched, product).includes('TokensCowork: the product market (private registry, rollout answers)'))
})
