import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { harnessDir } from '../../pipeline/paths.mjs'
import product from './overlays.mjs'

const stage = harnessDir()
const overlay = product.find(item => item.id === 'product.policy-switch')
test('product.policy-switch keeps the main and preload policy flag in sync', {
  skip: !existsSync(resolve(stage, overlay.files.main)) && 'deepseek-harness not checked out',
}, async () => {
  const input = Object.fromEntries(Object.entries(overlay.files).map(([key, file]) =>
    [key, readFileSync(resolve(stage, file), 'utf8').replaceAll('\r\n', '\n')]))
  const { main, preload, policy } = overlay.apply(input)
  const flag = /additionalArguments: hasPolicy && process.platform === 'win32' \? \['([^']+)'\] : \[\]/u.exec(main)?.[1]
  assert.ok(flag)
  assert.ok(preload.includes("if (process.platform === 'win32' && process.argv.includes('" + flag + "')) installMandatoryUpdateOverlay()"))
  assert.ok(main.includes('createWindow(appPreload, false, true, policyConfig !== undefined)'))

  // 禁用策略时必须在读取部署来源之前返回。启用时保留上游的 HTTPS 校验。
  const code = policy.replace(/^import .*resolveDesktopAutoUpdateEnvironment.*$/mu,
    "const resolveDesktopAutoUpdateEnvironment = env => env.DSH_DESKTOP_AUTO_UPDATE_ENV")
  const { resolveDesktopPolicyEnvironment: resolvePolicy } = await import('data:text/javascript,' + encodeURIComponent(code))
  assert.equal(resolvePolicy({ DSH_DESKTOP_MANDATORY_UPDATE_CONFIG: 'off' }), undefined)
  const env = { DSH_DESKTOP_AUTO_UPDATE_ENV: 'production', DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://updates.example.com' }
  assert.equal(resolvePolicy(env).origin, env.DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN)
  assert.throws(() => resolvePolicy({ ...env, DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'http://updates.example.com' }), /HTTPS/)
})
