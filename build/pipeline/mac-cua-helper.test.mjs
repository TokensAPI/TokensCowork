import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { prepareMacCuaHelper } from './mac-cua-helper.mjs'
import platform from '../modules/platform/overlays.mjs'

test('the staged helper verifies both executables with the input before -verify_arch', () => {
  const overlay = platform.find(item => item.id === 'platform.mac-cua-lipo')
  const source = readFileSync(join(import.meta.dirname, '../../deepseek-harness', overlay.files.helper), 'utf8')
  const { helper } = overlay.apply({ helper: source })
  const line = helper.split('\n').find(value => value.includes("run('/usr/bin/lipo'"))
  assert.equal(line.trim(), "await run('/usr/bin/lipo', [join(application, executable), '-verify_arch', architecture === 'x64' ? 'x86_64' : 'arm64'])")
  assert.ok(helper.includes("['Contents/MacOS/dsh-cua-native', 'Contents/Helpers/dsh-app-cast-helper']"))
  assert.deepEqual(helper.split('\n').filter(value => value !== line),
    source.split('\n').filter(value => !value.includes("run('/usr/bin/lipo'")))
  assert.throws(() => overlay.apply({ helper }), /CUA helper lipo input/)
})

for (const arch of ['arm64', 'x64']) {
  test(`signed mac-${arch} builds and stages the official helper without reusing the desktop ticket`, () => {
    const environment = { TOKENSCOWORK_NOTARY_RESUME: 'desktop.json', TOKENSCOWORK_MAC_RESUME_APP: 'app.zip',
      TOKENSCOWORK_NOTARY_WAIT_TIMEOUT: '20m' }
    const calls = []
    const run = (command, args, { cwd, env }) => {
      assert.equal(cwd, 'stage')
      assert.deepEqual(env, { CUA_DESKTOP_ARCH: arch, TOKENSCOWORK_NOTARY_WAIT_TIMEOUT: '20m' })
      calls.push([command, ...args])
      if (args.includes('--out')) mkdirSync(args.at(-1))
      if (args.includes('--from')) assert.ok(existsSync(args.at(-1)))
    }
    prepareMacCuaHelper({ stage: 'stage', target: `mac-${arch}`, unsigned: false, environment, run })
    const output = calls[0].at(-1)
    const extracted = join(dirname(output), 'extracted')
    assert.deepEqual(calls, [
      ['pnpm', 'exec', 'tsx', 'scripts/cua-helper/package.ts', '--out', output],
      ['tar', '-xzf', join(output, 'cua-helper.tgz'), '-C', extracted],
      ['pnpm', 'exec', 'tsx', 'scripts/cua-helper/stage.ts', '--from', extracted],
    ])
    assert.equal(existsSync(dirname(output)), false)
    assert.equal(environment.TOKENSCOWORK_NOTARY_RESUME, 'desktop.json')
    assert.equal(environment.TOKENSCOWORK_MAC_RESUME_APP, 'app.zip')
  })
}

test('Windows and unsigned builds do not invoke the Mac signing pipeline', () => {
  const run = () => assert.fail('unexpected signing')
  prepareMacCuaHelper({ target: 'win-x64', unsigned: false, run })
  prepareMacCuaHelper({ target: 'mac-arm64', unsigned: true, run })
  assert.throws(() => prepareMacCuaHelper({ target: 'mac-unknown', unsigned: false, run }), /Unknown Mac target/)
})

test('failure at any step blocks packaging and removes temporary files', () => {
  for (const failure of [1, 2, 3]) {
    let work
    let calls = 0
    const run = (command, args) => {
      work ??= dirname(args.at(-1))
      if (++calls === failure) throw new Error('helper failed')
    }
    assert.throws(() => prepareMacCuaHelper({ target: 'mac-x64', unsigned: false, run }), /helper failed/)
    assert.equal(calls, failure)
    assert.equal(existsSync(work), false)
  }
})
