import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')

test('daily launcher checks the profile and reuses its window before starting a managed process', () => {
  const dev = read('./dev-desktop.ps1')
  const daily = dev.slice(dev.indexOf('if ($PSBoundParameters.Count -eq 0)'), dev.indexOf('$root = Split-Path'))
  assert.match(daily, /--user-data-dir=[\s\S]*?\$Matches\[1\] -eq \$profile/)
  assert.match(daily, /::Activate\(\$owner\)[\s\S]*?return[\s\S]*?::StartAttached\(\$job, \$start\)/)
  assert.match(daily, /finally \{[\s\S]*?\$job\.Dispose\(\)/)
  assert.doesNotMatch(daily, /Stop-Process|Clear-ConflictingApp|yarn|node scripts/)
})

test('closing the Windows launcher job stops its process', { skip: process.platform !== 'win32' }, () => {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    Add-Type -Path ./DesktopLifetime.cs
    $start = [Diagnostics.ProcessStartInfo]::new((Get-Process -Id $PID).Path, '-NoProfile -Command "Start-Sleep 15"')
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $job = [TokensCoworkDesktopLifetime]::CreateJob()
    try {
      $child = [TokensCoworkDesktopLifetime]::StartAttached($job, $start)
      if ($child.WaitForExit(200)) { throw 'Test process exited early' }
    } finally { $job.Dispose() }
    if (-not $child.WaitForExit(5000)) { throw 'Test process outlived the job' }
  `], { cwd: new URL('.', import.meta.url), encoding: 'utf8', windowsHide: true, timeout: 20000 })
  assert.equal(result.status, 0, result.stderr || String(result.error))
})

test('development synchronizes derived manifests before validation and process shutdown', () => {
  const dev = read('./dev-desktop.ps1')
  const sync = "'node scripts\\generate-market-catalog.mjs'"
  assert.equal(dev.split(sync).length, 2)
  assert.ok(dev.indexOf(sync) < dev.indexOf("'node build\\pipeline\\repo-layout-verify.mjs --working-tree'"))
  assert.ok(dev.indexOf(sync) < dev.indexOf('if (-not (Clear-ConflictingApp))'))
})
test('development validates checkout pins while CI retains strict index and cleanliness checks', () => {
  const dev = read('./dev-desktop.ps1')
  const ci = read('../build/build.mjs')
  const command = "'node build\\pipeline\\repo-layout-verify.mjs --working-tree'"
  assert.equal(dev.split(command).length, 2)
  assert.match(ci, /repo-layout-verify\.mjs'\), '--require-clean'/)
  assert.doesNotMatch(dev, /Invoke-Step[^\n]*--require-clean/)
  assert.ok(dev.indexOf(command) < dev.indexOf('if (-not (Clear-ConflictingApp))'))
  assert.ok(dev.indexOf(command) < dev.indexOf('if ($Prepare)'))
  assert.match(dev, /if \(\$code -ne 0\) \{[\s\S]*?exit 1/)
})

test('working-tree mode permits unstaged pins, not non-submodules; default remains strict', () => {
  const shared = read('../build/pipeline/repo-layout-verify.mjs')
  const body = shared.slice(shared.indexOf('function assertGitlink('), shared.indexOf('\nif (manifest.schemaVersion'))
  const check = (workingTree, mode, object) => {
    const run = new Function('git', 'root', 'workingTree', 'fail', `${body}; assertGitlink('plugin', 'new')`)
    return () => run(() => `${mode} ${object} 0\tplugin`, '.', workingTree, message => { throw new Error(message) })
  }
  assert.doesNotThrow(check(true, '160000', 'old'))
  assert.doesNotThrow(check(false, '160000', 'new'))
  assert.throws(check(false, '160000', 'old'), /gitlink differs/)
  assert.throws(check(true, '100644', 'new'), /gitlink differs/)
  assert.match(shared, /if \(requireClean && workingTree\) fail/)
  assert.match(shared, /git\(pluginPath, 'rev-parse', 'HEAD'\) !== plugin.commit/)
  assert.match(shared, /git\(desktopPath, 'rev-parse', 'HEAD'\) !== manifest.desktop.commit/)
})

test('shared verification checks version and generated market data', () => {
  const shared = read('../build/pipeline/repo-layout-verify.mjs')
  assert.match(shared, /VERSION, product.json, and package.json versions must match/)
  assert.match(shared, /market-catalog-verify\.mjs/)
  assert.match(shared, /checkout differs from product.json/)
})
test('plugin tests are opt-in and block the launch before the app starts', () => {
  const dev = read('./dev-desktop.ps1')
  assert.match(dev, /\[switch\]\$TestPlugins/)
  assert.match(dev, /\[switch\]\$TestMarketPlugins/)
  const builtin = 'node scripts\\test-product-plugins.mjs'
  const market = 'node scripts\\test-market-plugins.mjs --profile'
  const launch = dev.indexOf("Write-Host '==> 启动 TokensCowork")
  for (const command of [builtin, market]) {
    assert.equal(dev.split(command).length, 2)
    assert.ok(dev.indexOf(command) < launch)
  }
  assert.match(dev, /if \(\$TestPlugins\)/)
  assert.match(dev, /if \(\$TestMarketPlugins\)/)
})

test('the fast compatibility check is opt-in and runs before the app starts', () => {
  const dev = read('./dev-desktop.ps1')
  assert.match(dev, /\[switch\]\$CheckPlugins/)
  const command = 'node scripts\\check-plugin-compatibility.mjs --profile'
  assert.equal(dev.split(command).length, 2)
  assert.ok(dev.indexOf(command) < dev.indexOf("Write-Host '==> 启动 TokensCowork"))
  // The check reads the same Profile the app will open, sandbox included.
  assert.match(dev, /if \(\$CheckPlugins\) \{[\s\S]*?if \(\$Sandbox\) \{ \$sandboxHome \}/)
})
