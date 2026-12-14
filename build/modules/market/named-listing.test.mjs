// T0138: the plugin manager's listBundles takes an optional name list; without it the upstream behaviour is unchanged.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { namedListing, productPluginsUpdateInMarket } from './overlays.mjs'

const root = resolve(import.meta.dirname, '..', '..', '..')
const managerSource = resolve(root, 'deepseek-harness/packages/boot/plugin-manager/src/index.ts')
const product = JSON.parse(readFileSync(resolve(root, 'product.json'), 'utf8'))

test('listBundles(names?) lists only the named packages and keeps the unnamed call', { skip: !existsSync(managerSource) && 'deepseek-harness not checked out' }, () => {
  const patched = namedListing(readFileSync(managerSource, 'utf8'))
  assert.match(patched, /@Remote\n {2}listBundles\(names\?: string\[\]\): Promise<BundleInfo\[\]> \{/u)
  assert.ok(patched.includes('this.listing(names === undefined ? undefined : new Set(names))'))
  // listing(only) is the upstream filter the plugin-reference channel already uses.
  assert.match(patched, /private listing\(only\?: ReadonlySet<string>\): BundleInfo\[\]/u)
  // Composes with the other overlay on the same file (market updates only through the product market).
  assert.ok(productPluginsUpdateInMarket(patched, product).includes('TokensCowork: the product market (private registry, rollout answers)'))
})

test('the runtime form behaves like the upstream listing when no names are given', () => {
  // The patched method body, run against a stand-in listing.
  const seen = []
  const listing = only => { seen.push(only); return [] }
  const listBundles = names => Promise.resolve().then(() => listing(names === undefined ? undefined : new Set(names)))
  return Promise.all([listBundles(), listBundles(['@tokensapi/dsh-connect'])]).then(() => {
    assert.equal(seen[0], undefined)
    assert.deepEqual([...seen[1]], ['@tokensapi/dsh-connect'])
  })
})
