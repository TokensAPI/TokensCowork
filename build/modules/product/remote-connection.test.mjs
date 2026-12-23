import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { harnessDir, readProduct } from '../../pipeline/paths.mjs'
import product from './overlays.mjs'

const remote = product.find(item => item.id === 'product.remote-connection')
const bundle = product.find(item => item.id === 'product.bundle')

test('Desktop ships remote connection while remote config and recommendations stay disabled', () => {
  const { patch } = bundle.apply({}, { product: readProduct() })
  assert.doesNotMatch(patch, /^- id: remote-connection$/mu)
  for (const row of ['remote-config', 'plugin-recommendations', 'client-ui-plugin-recommendations']) {
    assert.ok(patch.replaceAll('\r\n', '\n').includes(`- id: ${row}\n  disabled: true`))
  }
})

test('Desktop exposes the web settings section without changing access checks or Host binding', {
  skip: !existsSync(resolve(harnessDir(), remote.files.client)) && 'deepseek-harness not checked out',
}, () => {
  const read = path => readFileSync(resolve(harnessDir(), path), 'utf8').replaceAll('\r\n', '\n')
  assert.match(read('packages/bundle/web-app/cordis.patch.yml'), /- id: remote-connection\n +name: '@deepseek-ai\/dsh-client-remote-connection'/u)
  const input = Object.fromEntries(Object.entries(remote.files).map(([key, path]) => [key, read(path)]))
  const { client, spec } = remote.apply(input)
  assert.equal(client, input.client.replace("  if ('dshDesktop' in globalThis) return\n", ''))
  assert.match(client, /name: 'settings.section', id: 'remote-connection'/u)
  assert.match(client, /whenAccess\('remoteConnection\/pairingRequests'/u)
  assert.match(read('apps/desktop-host/src/index.ts'), /'--host', '127\.0\.0\.1'/u)
  assert.match(spec, /shows Desktop settings without granting pairing access/u)
})
