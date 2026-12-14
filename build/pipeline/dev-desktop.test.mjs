// scripts/dev-desktop.ps1 辅助脚本的用例：只用临时目录，不碰真实的 ~/.dsh、~/.tokenscowork 与 staging。
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fingerprint, home, stamp, status, stampPath, syncMarket } from './dev-desktop.mjs'
import { readProduct } from './paths.mjs'

function file(path, text = 'x') {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

function workspace(t) {
  const base = mkdtempSync(join(tmpdir(), 'tcw-dev-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  file(join(base, 'product.json'), '{}')
  file(join(base, 'build/modules/brand/overlays.mjs'), 'export default []')
  file(join(base, 'build/pipeline/stage.mjs'), '// stage')
  file(join(base, 'packages/dsh-market/src/index.ts'), 'export {}')
  return base
}

test('the fingerprint follows staging inputs, not tests, notes or build output', t => {
  const base = workspace(t)
  const first = fingerprint(base)
  file(join(base, 'build/modules/brand/overlays.test.mjs'), 'test')
  file(join(base, 'build/modules/README.md'), 'notes')
  file(join(base, 'packages/dsh-market/lib/index.js'), 'built')
  file(join(base, 'packages/dsh-market/node_modules/x/index.js'), 'dep')
  assert.equal(fingerprint(base), first)
  file(join(base, 'build/modules/brand/overlays.mjs'), 'export default [1]')
  assert.notEqual(fingerprint(base), first)
  file(join(base, 'packages/dsh-market/src/index.ts'), 'export const a = 1')
  const third = fingerprint(base)
  file(join(base, 'product.json'), '{"a":1}')
  assert.notEqual(fingerprint(base), third)
})

test('status asks for a stage without staging or after inputs change, and the stamp sits beside the staging', t => {
  const base = workspace(t)
  const product = readProduct()
  const stage = join(base, '.build', 'official')
  const missing = status({ stage, product, base })
  assert.equal(missing.needsStage, true)
  assert.equal(missing.needsBuild, true)
  assert.match(missing.reasons[0], /不存在/u)

  mkdirSync(join(stage, '.git'), { recursive: true })
  stamp({ stage, base, now: () => new Date('2026-12-10T00:00:00Z') })
  assert.equal(stampPath(stage), `${stage}.dev-stamp.json`)
  assert.equal(JSON.parse(readFileSync(stampPath(stage), 'utf8')).fingerprint, fingerprint(base))
  const stamped = status({ stage, product, base })
  assert.ok(!stamped.reasons.some(reason => /变化|装配记录/u.test(reason)), stamped.reasons.join('; '))
  file(join(base, 'build/pipeline/stage.mjs'), '// changed')
  assert.ok(status({ stage, product, base }).reasons.some(reason => /已变化/u.test(reason)))
})

test('the home dry run reports a migration into a directory holding only 0.7 plugin data and writes nothing', async t => {
  const base = mkdtempSync(join(tmpdir(), 'tcw-dev-home-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const user = join(base, 'user')
  file(join(user, '.dsh/.credentials.yaml'), 'version: 1\n')
  file(join(user, '.dsh/sessions/s/session.v3.jsonl.zstd'), 'v3')
  file(join(user, '.tokenscowork/runzhou-report/r.json'), '{}')
  const appData = join(base, 'appdata', 'TokensCowork')
  mkdirSync(appData, { recursive: true })
  const environment = {}
  const product = readProduct()
  const target = join(user, '.tokenscowork')
  const legacyOptions = { ...product, officialBase: { ...product.officialBase, home: { ...product.officialBase.home, legacyDirectoryName: join(user, '.dsh') } } }
  const plan = await home({ home: target, appData, dryRun: true, product: legacyOptions, environment })
  assert.equal(plan.status, 'would-migrate')
  assert.deepEqual(plan.existingEntriesKept, ['runzhou-report'])

  const done = await home({ home: target, appData, product: legacyOptions, environment })
  assert.equal(done.status, 'migrated')
  assert.equal(readFileSync(join(target, '.credentials.yaml'), 'utf8'), 'version: 1\n')
  assert.equal((await home({ home: target, appData, dryRun: true, product: legacyOptions, environment })).reason, 'home-exists')
})

test('the JSON handed to Windows PowerShell is ASCII-only and parses back to the same value', async () => {
  const { asciiJson } = await import('./dev-desktop.mjs')
  const value = { reasons: ['staging 不存在'], path: 'C:\\用户\\x', emoji: '🙂' }
  const text = asciiJson(value)
  assert.match(text, /^[\x20-\x7e]*$/u)
  assert.deepEqual(JSON.parse(text), value)
})

test('a change only in the market source asks for a market rebuild, not a stage; its package.json still restages', t => {
  const base = workspace(t)
  const product = readProduct()
  const stage = join(base, '.build', 'official')
  mkdirSync(join(stage, '.git'), { recursive: true })
  stamp({ stage, base, product })
  assert.equal(status({ stage, product, base }).needsMarket, false)

  file(join(base, 'packages/dsh-market/src/client/locales.ts'), 'export const a = 2')
  const market = status({ stage, product, base })
  assert.equal(market.needsMarket, true)
  assert.ok(!market.reasons.some(reason => /已变化/u.test(reason)), market.reasons.join('; '))

  file(join(base, 'packages/dsh-market/package.json'), '{"dependencies":{"x":"1"}}')
  const deps = status({ stage, product, base })
  assert.equal(deps.needsMarket, false)
  assert.ok(deps.reasons.some(reason => /已变化/u.test(reason)))

  stamp({ stage, base, product })
  file(join(base, 'build/modules/brand/overlays.mjs'), 'export default [2]')
  file(join(base, 'packages/dsh-market/src/index.ts'), 'export const b = 1')
  const both = status({ stage, product, base })
  assert.equal(both.needsMarket, false)
  assert.ok(both.reasons.some(reason => /已变化/u.test(reason)))
})

test('an old stamp without the split fingerprints restages on any change', t => {
  const base = workspace(t)
  const product = readProduct()
  const stage = join(base, '.build', 'official')
  mkdirSync(join(stage, '.git'), { recursive: true })
  writeFileSync(stampPath(stage), JSON.stringify({ fingerprint: fingerprint(base) }))
  file(join(base, 'packages/dsh-market/src/index.ts'), 'export const c = 1')
  const result = status({ stage, product, base })
  assert.equal(result.needsMarket, false)
  assert.ok(result.reasons.some(reason => /已变化/u.test(reason)))
})

test('sync-market copies the market source into staging without dependencies or build output, dropping deleted files', t => {
  const base = workspace(t)
  const product = readProduct()
  const stage = join(base, '.build', 'official')
  const target = join(stage, 'tokenscowork/packages', product.officialBase.market.directory)
  file(join(target, 'src/old.ts'), 'gone')
  file(join(target, 'lib/index.js'), 'built')
  file(join(target, 'node_modules/x/index.js'), 'dep')
  file(join(base, 'packages/dsh-market/lib/index.js'), 'stale source build')
  file(join(base, 'packages/dsh-market/node_modules/y/index.js'), 'dep')
  syncMarket({ stage, base, product })
  assert.equal(readFileSync(join(target, 'src/index.ts'), 'utf8'), 'export {}')
  assert.equal(existsSync(join(target, 'src/old.ts')), false)
  assert.equal(readFileSync(join(target, 'lib/index.js'), 'utf8'), 'built')
  assert.equal(existsSync(join(target, 'node_modules/x/index.js')), true)
  assert.equal(existsSync(join(target, 'node_modules/y')), false)
})
