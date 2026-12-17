import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { harnessDir } from '../../pipeline/paths.mjs'
import product from './overlays.mjs'

const root = harnessDir()
const version = product.find(item => item.id === 'product.settings-version')
const policy = product.find(item => item.id === 'product.policy-switch')

// 两层覆盖共用主窗口参数。用实际生成的表达式串起窗口、预加载和设置行，不依赖 Electron 安装。
test('Desktop settings follow About without changing the web version or policy flag', {
  skip: !existsSync(resolve(root, version.files.row)) && 'deepseek-harness not checked out',
}, () => {
  const staged = new Map()
  for (const overlay of [policy, version]) {
    const input = Object.fromEntries(Object.entries(overlay.files).map(([key, path]) =>
      [key, staged.get(path) ?? readFileSync(resolve(root, path), 'utf8').replaceAll('\r\n', '\n')]))
    for (const [key, source] of Object.entries(overlay.apply(input))) staged.set(overlay.files[key], source)
  }
  const expr = (key, pattern) => {
    const match = pattern.exec(staged.get(version.files[key]))
    assert.ok(match, key)
    return match[1]
  }
  const args = expr('main', /additionalArguments: (\[.+\]),/u)
  const bridge = expr('preload', /appVersion: (.+),/u)
  const label = expr('row', /const version = (.+)/u)
  const display = desktop => runInNewContext(label, { desktop, process: { env: { DSH_CLIENT_VERSION: '0.3.0-rc.3' } } })
  for (const release of ['0.8.3', '0.8.3-test.20261217.4']) {
    for (const hasPolicy of [true, false]) {
      const app = { getVersion: () => release }
      const argv = runInNewContext(args, { app, hasPolicy, process: { platform: 'win32' } })
      assert.equal(argv.includes('--tokenscowork-mandatory-ui'), hasPolicy)
      const appVersion = runInNewContext(bridge, { process: { argv } })
      assert.equal(display({ protocolVersion: 1, appVersion }), app.getVersion())
    }
  }
  assert.equal(display(undefined), '0.3.0-rc.3')
  assert.equal(display({ protocolVersion: 1 }), '0.3.0-rc.3')
  assert.equal(display({ protocolVersion: 2, appVersion: 'other' }), '0.3.0-rc.3')
})
