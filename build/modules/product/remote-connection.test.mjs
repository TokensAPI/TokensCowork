import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { harnessDir, readProduct } from '../../pipeline/paths.mjs'
import product from './overlays.mjs'

const remote = product.find(item => item.id === 'product.remote-connection')
const bundle = product.find(item => item.id === 'product.bundle')

test('Product leaves remote connection and repeat reminders to the upstream bundles', () => {
  const { patch } = bundle.apply({}, { product: readProduct() })
  assert.equal(remote, undefined)
  assert.doesNotMatch(patch, /^- id: (remote-connection|repeat-tool-reminder)$|dsh-loop-guard/mu)
  assert.ok(!readProduct().plugins.some(plugin => plugin.id === 'tokens-loop-guard'))
  for (const row of ['remote-config', 'plugin-recommendations', 'client-ui-plugin-recommendations']) {
    assert.ok(patch.replaceAll('\r\n', '\n').includes(`- id: ${row}\n  disabled: true`))
  }
})

const remoteClient = 'packages/client/remote-connection/src/client/index.ts'
test('Desktop skips web pairing, web retains access checks and the host stays local', {
  skip: !existsSync(resolve(harnessDir(), remoteClient)) && 'deepseek-harness not checked out',
}, () => {
  const read = path => readFileSync(resolve(harnessDir(), path), 'utf8').replaceAll('\r\n', '\n')
  assert.match(read('packages/bundle/web-app/cordis.patch.yml'), /- id: remote-connection\n +name: '@deepseek-ai\/dsh-client-remote-connection'/u)
  const client = read(remoteClient)
  assert.ok(client.includes("  if ('dshDesktop' in globalThis) return\n"))
  assert.match(client, /name: 'settings.section', id: 'remote-connection'/u)
  assert.match(client, /whenAccess\('remoteConnection\/pairingRequests'/u)
  assert.match(read('apps/desktop-host/src/index.ts'), /'--host', '127\.0\.0\.1'/u)
  assert.ok(read('packages/bundle/base/cordis.patch.yml').includes("name: '@deepseek-ai/dsh-repeat-tool-reminder'"))
  assert.ok(read('packages/guard/repeat-tool-reminder/src/index.ts').includes('default([3, 5, 8])'))
})
