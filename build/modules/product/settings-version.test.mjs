import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { harnessDir, readProduct } from '../../pipeline/paths.mjs'
import product from './overlays.mjs'

const root = harnessDir()
const version = product.find(item => item.id === 'product.settings-version')
const policy = product.find(item => item.id === 'product.policy-switch')
const host = product.find(item => item.id === 'product.version-to-host')

// 两层覆盖共用主窗口参数。用实际生成的表达式串起窗口、预加载和设置行，不依赖 Electron 安装。
test('Settings, About and sidebar share the desktop version in development and packaged builds', {
  skip: !existsSync(resolve(root, version.files.row)) && 'deepseek-harness not checked out',
}, () => {
  const staged = new Map()
  const config = readProduct()
  for (const overlay of [policy, version, host]) {
    const input = Object.fromEntries(Object.entries(overlay.files).map(([key, path]) =>
      [key, staged.get(path) ?? readFileSync(resolve(root, path), 'utf8').replaceAll('\r\n', '\n')]))
    for (const [key, source] of Object.entries(overlay.apply(input, { product: config }))) staged.set(overlay.files[key], source)
  }
  const expr = (key, pattern) => {
    const match = pattern.exec(staged.get(version.files[key]))
    assert.ok(match, key)
    return match[1]
  }
  const productVersion = expr('main', /const tokensCoworkVersion = (.+)/u)
  const args = expr('main', /additionalArguments: (\[.+\]),/u)
  const about = expr('main', /locale.messages.aboutVersion, \{ version: (\S+) \}/u)
  const nativeAbout = expr('main', /applicationVersion: (.+),/u)
  const sidebar = expr('main', /DSH_CLIENT_VERSION: desktopClientVersion\(\), TOKENSCOWORK_VERSION: (\S+) \}/u)
  const bridge = expr('preload', /appVersion: (.+),/u)
  const label = expr('row', /const version = (.+)/u)
  const display = desktop => runInNewContext(label, { desktop, process: { env: { DSH_CLIENT_VERSION: '0.4.0-rc.1' } } })
  for (const [isPackaged, release] of [[false, '0.4.0-rc.1'], [true, '0.9.1'], [true, '0.9.1-test.4']]) {
    const app = { isPackaged, getVersion: () => release }
    const expected = isPackaged ? release : config.product.version
    const scope = { app, tokensCoworkVersion: runInNewContext(productVersion, { app }) }
    for (const expression of [about, nativeAbout, sidebar]) assert.equal(runInNewContext(expression, scope), expected)
    for (const hasPolicy of [true, false]) {
      const argv = runInNewContext(args, { ...scope, hasPolicy, process: { platform: 'win32' } })
      assert.equal(argv.includes('--tokenscowork-mandatory-ui'), hasPolicy)
      const appVersion = runInNewContext(bridge, { process: { argv } })
      assert.equal(display({ protocolVersion: 1, appVersion }), expected)
    }
  }
  assert.equal(display(undefined), '0.4.0-rc.1')
  assert.equal(display({ protocolVersion: 1 }), '0.4.0-rc.1')
  assert.equal(display({ protocolVersion: 2, appVersion: 'other' }), '0.4.0-rc.1')
})
