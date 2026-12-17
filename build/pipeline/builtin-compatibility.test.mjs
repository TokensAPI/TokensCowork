import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import market from '../modules/market/overlays.mjs'
import { checkBuiltinCompatibility } from './builtin-compatibility.mjs'
import { builtinPackages, readProduct, root, stageDir } from './paths.mjs'

const product = readProduct()
const dir = join(root, product.officialBase.market.source)
const source = {
  manifest: readFileSync(join(dir, 'package.json'), 'utf8'),
  contract: readFileSync(join(dir, 'tests/contracts.spec.ts'), 'utf8'),
}
const overlay = market.find(item => item.id === 'market.runtime-compatibility')
const fixed = JSON.parse(overlay.apply(source).manifest)

test('market explicitly supports the pin without admitting every future prerelease', () => {
  const before = JSON.parse(source.manifest)
  const expected = `${before.engines.dsh} || ${product.harness.runtimeVersion}`
  assert.equal(fixed.engines.dsh, expected)
  for (const [pkg, prior] of Object.entries(before.peerDependencies)) {
    assert.equal(fixed.peerDependencies[pkg], pkg.startsWith('@deepseek-ai/dsh-') ? expected : prior)
  }
  assert.throws(() => overlay.apply({ ...source, manifest: JSON.stringify(fixed) }), /版本声明/)
})

// 纯源码 CI 在安装依赖前也跑 test:build；check 和 package 安装依赖后强制执行实际检查。
const installed = existsSync(join(stageDir(), 'packages/boot/app-boot/node_modules/semver'))
test('app-boot rejects the old market, peer-only conflicts and malformed or missing manifests', {
  skip: !installed && 'requires installed staging dependencies',
}, () => {
  const packages = builtinPackages(product)
  const check = manifest => checkBuiltinCompatibility(product, name =>
    name === fixed.name ? manifest : { name, version: '1.0.0' })
  const failures = manifest => check(manifest).filter(item => !item.ok)
  assert.equal(check(fixed).length, packages.length)
  assert.deepEqual(failures(fixed), [])
  const [old] = failures(JSON.parse(source.manifest))
  assert.match(old.name, /@tokensapi\/dsh-market/)
  assert.match(old.detail, /engines\.dsh/)
  const peerOnly = { ...fixed, engines: {}, peerDependencies: { '@deepseek-ai/dsh-app-boot': '<0.3.0-0' } }
  assert.equal(failures(peerOnly).length, 1)
  assert.equal(failures({ ...peerOnly, engines: fixed.engines }).length, 0)
  for (const invalid of [undefined, { ...fixed, name: 'wrong' }, { ...fixed, engines: { dsh: 1 } }]) {
    assert.equal(failures(invalid).length, 1)
  }
})
