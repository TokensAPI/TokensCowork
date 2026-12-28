// scripts/dev-desktop.ps1 辅助脚本的用例：只用临时目录，不碰真实的 ~/.dsh、~/.tokenscowork 与 staging。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fingerprint, requiredOutputs, stamp, status, stampPath, syncMarket } from './dev-desktop.mjs'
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

test('Windows launcher rejects a competing launch and a running Electron before checking build inputs', {
  skip: process.platform !== 'win32',
}, t => {
  const base = workspace(t)
  file(join(base, 'product.json'), JSON.stringify(readProduct()))
  file(join(base, readProduct().harness.path, 'package.json'), '{}')
  file(join(base, 'scripts/dev-desktop.ps1'), readFileSync(new URL('../../scripts/dev-desktop.ps1', import.meta.url)))
  // 仅在临时根目录运行，屏蔽构建和应用入口。模拟窗口不用真实进程。
  file(join(base, 'probe.ps1'), String.raw`
    param($StageName, $Case)
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    function node {
      Write-Host 'STATUS-CALLED'
      $global:LASTEXITCODE = 0
      '{"needsStage":false,"needsInstall":false,"needsBuild":false,"needsMarket":false}'
    }
    function Get-CimInstance {
      if ($Case -eq 'running') {
        [pscustomobject]@{ ExecutablePath = "$env:TOKENSCOWORK_STAGE\electron.exe"; ProcessId = 12345678 }
      }
    }
    function Get-Process { [pscustomobject]@{ Id = 12345678 } }
    function Stop-Process { throw 'unexpected stop' }
    & .\scripts\dev-desktop.ps1 -StageName $StageName -NoLaunch -Sandbox -Force
    exit $LASTEXITCODE
  `)
  const name = 'official-guard-' + process.pid
  const options = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass']
  for (const mode of ['locked', 'running', 'idle']) {
    const command = mode === 'locked' ? ['-Command', `
      [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
      $lock = [Threading.Mutex]::new($true, 'Local\\TokensCowork.Dev.Stage.${name}')
      try {
        & powershell.exe ${options.join(' ')} -File probe.ps1 ${name} locked
        exit $LASTEXITCODE
      } finally { $lock.ReleaseMutex(); $lock.Dispose() }
    `] : ['-File', 'probe.ps1', name, mode]
    const result = spawnSync('powershell.exe', [...options, ...command], {
      cwd: base, encoding: 'utf8', windowsHide: true, timeout: 30000,
    })
    assert.equal(result.status, mode === 'idle' ? 0 : 1, result.stderr + result.stdout)
    if (mode === 'idle') assert.match(result.stdout, /已是最新，直接启动/u)
    else {
      assert.match(result.stdout, mode === 'locked' ? /正在启动或已在运行/u : /PID 12345678/u)
      assert.doesNotMatch(result.stdout, /STATUS-CALLED/u)
    }
  }
})

test('the fingerprint follows staging inputs, not tests, notes or build output', t => {
  const base = workspace(t)
  const first = fingerprint(base)
  file(join(base, 'build/modules/brand/overlays.test.mjs'), 'test')
  file(join(base, 'build/modules/README.md'), 'notes')
  file(join(base, 'packages/dsh-market/lib/index.js'), 'built')
  file(join(base, 'packages/dsh-market/node_modules/x/index.js'), 'dep')
  for (const path of [
    'build/modules/differences-by-feature.json', 'build/modules/requirements.json',
    'build/modules/desktop-capabilities.json', 'build/pipeline/upstream-differences-html.mjs',
    'build/pipeline/desktop-capabilities.mjs', 'build/pipeline/market-entry-contract.mjs',
    'build/pipeline/connect-workspace-fixture.mjs',
    'build/pipeline/plugin-gate.mjs', 'build/pipeline/session-log-contract-fixture.mjs',
    'packages/dsh-market/tests/example.spec.ts', 'packages/dsh-market/tests/fixtures/sample.json',
    'packages/dsh-market/docs/index.html', 'packages/dsh-market/vitest.config.ts',
  ]) file(join(base, path))
  assert.equal(fingerprint(base), first)
  file(join(base, 'build/modules/brand/overlays.mjs'), 'export default [1]')
  assert.notEqual(fingerprint(base), first)
  file(join(base, 'packages/dsh-market/src/index.ts'), 'export const a = 1')
  const third = fingerprint(base)
  file(join(base, 'product.json'), '{"a":1}')
  assert.notEqual(fingerprint(base), third)
})

test('verified market policy changes require core assembly, test-only edits do not', t => {
  const base = workspace(t)
  const path = join(base, 'build/pipeline/plugin-gate.json')
  const policy = { verifiedHost: { version: 'a' }, market: [{ package: 'example' }] }
  const save = () => file(path, JSON.stringify(policy))
  save()
  const before = fingerprint(base, 'core')
  policy.market[0].comment = 'CI only'
  save()
  assert.equal(fingerprint(base, 'core'), before)
  policy.market[0].verified = { version: '1', requirements: { host: 'a' } }
  save()
  const approved = fingerprint(base, 'core')
  assert.notEqual(approved, before)
  policy.verifiedHost.version = 'b'
  save()
  assert.notEqual(fingerprint(base, 'core'), approved)
})

test('delivery code, product assets and the stage engine remain core inputs', t => {
  const base = workspace(t)
  for (const path of ['build/modules/plugins/session-log-delivery.mjs',
    'build/modules/session/assets/lib/index.js', 'build/pipeline/overlay-engine.mjs', 'build/pipeline/product-lock.patch']) {
    const before = fingerprint(base, 'core')
    file(join(base, path), 'changed')
    assert.notEqual(fingerprint(base, 'core'), before, path)
  }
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

test('missing market output alone does not request a desktop rebuild', t => {
  const base = workspace(t)
  const stage = join(base, '.build', 'official')
  const product = readProduct()
  const [main, host, server, client] = requiredOutputs(stage, product)
  for (const path of [main, host, server]) file(path)
  const partial = status({ stage, product, base })
  assert.deepEqual(partial.missingOutputs, [client])
  assert.equal(partial.onlyMarketMissing, true)
  assert.equal(partial.needsBuild, false)
  file(client)
  assert.equal(status({ stage, product, base }).onlyMarketMissing, false)
  rmSync(host)
  assert.equal(status({ stage, product, base }).needsBuild, true)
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
