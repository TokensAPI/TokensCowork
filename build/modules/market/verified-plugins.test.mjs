import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { readProduct, root, stageDir } from '../../pipeline/paths.mjs'
import { verifiedMarket, verifiedPlugins } from './verified-plugins.mjs'

const config = JSON.parse(readFileSync(join(root, 'build/pipeline/plugin-gate.json'), 'utf8'))
const product = readProduct()
const stage = stageDir()
const enabled = verifiedMarket.when({ product })
const original = Object.fromEntries(Object.entries(verifiedMarket.files).map(([key, file]) =>
  [key, readFileSync(join(root, product.harness.path, file), 'utf8').replaceAll('\r\n', '\n')]))

test('review the record on a different host pin and fail on changed anchors', () => {
  assert.equal(verifiedMarket.id, 'market.verified-plugins')
  const { version, commit } = config.verifiedHost
  const matches = runtimeVersion => verifiedMarket.when({ product: { harness: { runtimeVersion } } })
  assert.equal(matches(version), true)
  assert.equal(matches('0.3.0-rc.3'), false)
  assert.equal(matches('0.4.0-rc.2'), false)
  if (!enabled) {
    assert.notEqual(product.harness.runtimeVersion, version)
    return
  }
  assert.equal(product.harness.commit, commit)
  const out = verifiedMarket.apply(original, { product })
  assert.match(out.controller, /@Remote\('page'\)/u)
  assert.match(out.classification, /'session\/page': 'owner-only'/u)
  for (const change of [{ commit: '0'.repeat(40) }, { runtimeVersion: '0.4.0-rc.2' }]) {
    assert.throws(() => verifiedPlugins(original.compatibility, { harness: { ...product.harness, ...change } }), /pin changed/)
  }
  assert.throws(() => verifiedMarket.apply({ ...original, controller: '' }, { product }), /session\/page/)
})

const built = join(stage, 'packages/boot/app-boot/lib/index.js')
test('compiled startup and market agree on exact versions without modifying the profile', {
  skip: !existsSync(built) && !process.env.TCW_REQUIRE_BUILT_HOST && 'before staging',
}, async t => {
  const host = await import(pathToFileURL(built))
  const { createHostCompatibilityCheck } = await import('../../../packages/dsh-market/src/install/compatibility.ts')
  const profile = mkdtempSync(join(tmpdir(), 'tcw-compat-'))
  t.after(() => rmdirSync(profile))
  const current = product.harness.runtimeVersion
  assert.equal(host.getDshRuntimeVersion(), current)
  const expected = enabled ? verifiedMarket.apply(original, { product }) : original
  for (const [key, filename] of Object.entries(verifiedMarket.files)) {
    const contents = readFileSync(join(stage, filename), 'utf8').replaceAll('\r\n', '\n')
    assert.equal(contents, expected[key], 'unexpected staging content: ' + filename)
  }
  for (const item of config.market.filter(entry => entry.verified)) {
    const { version, requirements } = item.verified
    const pkg = { name: item.package, version, ...(requirements['engines.dsh']
      ? { engines: { dsh: requirements['engines.dsh'] } } : { peerDependencies: requirements }) }
    assert.equal(host.evaluatePluginCompatibility(pkg, {}), undefined)
    const verify = async (manifest, runtime, accepted) => {
      const market = createHostCompatibilityCheck(async () => host, runtime)
      const issue = host.evaluatePluginCompatibility(manifest, {}, runtime)
      assert.equal(issue === undefined, accepted)
      assert.equal((await market(manifest, profile)) === undefined, accepted)
    }
    await verify(pkg, current, true)
    await verify(pkg, '0.3.0-rc.3', true)
    await verify(pkg, '0.4.0-rc.2', false)
    if (!enabled) {
      await verify(pkg, config.verifiedHost.version, false)
      continue
    }
    await verify({ ...pkg, name: pkg.name + '-other' }, current, false)
    await verify({ ...pkg, version: '9.9.9' }, current, false)
    await verify({ ...pkg, engines: { dsh: '^0.1.0' } }, current, false)
    const other = { ...pkg, name: 'third-party' }
    assert.equal(host.evaluatePluginCompatibility(other, { ['third-party@' + version]: [current] }, current).exempted, true)
  }
  assert.deepEqual(readdirSync(profile), [])
})
