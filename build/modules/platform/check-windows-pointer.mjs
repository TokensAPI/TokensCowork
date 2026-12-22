// Real desktop check. Use a disposable test project so the pinned harness stays clean.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { replaceOnce } from '../../pipeline/anchors.mjs'
import { harnessDir } from '../../pipeline/paths.mjs'

if (process.platform !== 'win32' || !process.argv[2]) throw new Error('Expected a Windows animator executable path')
const exe = resolve(process.argv[2])
if (!statSync(exe).isFile()) throw new Error('Expected a file')
const source = join(harnessDir(), 'packages/computer-use/cua-animations/native')
const dir = mkdtempSync(join(tmpdir(), 'tc-pointer-'))
const run = (command, ...args) => execFileSync(command, args, { cwd: dir, stdio: 'inherit', timeout: 180_000 })
try {
  for (const name of ['windows', 'window-border', 'tests/fixtures']) {
    cpSync(join(source, name), join(dir, name), { recursive: true })
  }
  const project = join(dir, 'windows/tests')
  const tests = join(dir, 'bin/CuaAnimator.Tests.exe')
  const build = () => run('dotnet', 'build', project, '-c', 'Release', '-p:RestoreLockedMode=true', '-o', join(dir, 'bin'))
  build()
  run(tests)
  run(tests, '--gpu-border', join(dir, 'gpu'))
  run(tests, '--overlays', exe)

  // Stress only the first point. Keep subsequent operations and all assertions intact.
  const file = join(project, 'OverlayChecks.cs')
  const original = readFileSync(file, 'utf8')
  const point = original.match(/var point = (.+);/u)?.[1]
  if (!point) throw new Error('Missing upstream point request')
  const cold = replaceOnce(point, 'timeoutMs\\":1000', 'timeoutMs\\":50')
  const first = original.indexOf('Send(point);')
  if (first < 0) throw new Error('Missing upstream point dispatch')
  writeFileSync(file, original.replace('Send(point);', () => 'Send(' + cold + ');'))
  build()
  console.log('Checking first point with a 50 ms budget')
  run(tests, '--overlays', exe)
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
}
