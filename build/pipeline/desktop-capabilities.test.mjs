import assert from 'node:assert/strict'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { hiddenBundles } from '../modules/market/overlays.mjs'
import { validateCapabilities } from './desktop-capabilities.mjs'
import { harnessDir, readProduct, root } from './paths.mjs'

const product = readProduct()
const audit = JSON.parse(readFileSync(resolve(root, 'build/modules/desktop-capabilities.json'), 'utf8'))
const upstream = harnessDir()
const read = path => readFileSync(resolve(upstream, path), 'utf8').replaceAll('\r\n', '\n')
const checked = (kind, status) => audit.groups
  .filter(g => g.kind === kind && (!status || g.status === status)).flatMap(g => g.items)
const source = { skip: !existsSync(resolve(upstream, 'package.json')) && 'deepseek-harness not checked out' }

test('each DSH 0.4 migration guide has exactly one product review', source, () => {
  const guides = globSync('docs/upgrade-guide/v0.4*/**/guide.zh.md', { cwd: upstream })
    .map(file => basename(dirname(file)))
  assert.ok(guides.length > 0)
  assert.deepEqual(audit.migrations.flatMap(group => group.ids).sort(), guides.sort())
  for (const { title, note, ids } of audit.migrations) assert.ok(title && note && ids.length)
})

test('native review covers every declared Desktop patch, including nested preset and Computer Use rows', source, () => {
  const rows = new Set()
  const presets = []
  for (const dir of ['packages/bundle/base', 'packages/bundle/web-app', 'apps/desktop-host']) {
    const { patch } = JSON.parse(read(dir + '/package.json')).dsh.bundle
    for (const path of [patch].flat()) {
      const preset = /presets\/(.+)\.patch\.yml$/u.exec(path)
      if (preset) presets.push(preset[1])
      const ids = [...read(dir + '/' + path).matchAll(/^ *- id:\s*([\w-]+)\s*$/gmu)]
      assert.ok(ids.length, path)
      for (const [, id] of ids) rows.add(id)
    }
  }
  assert.deepEqual(audit.presets.map(p => p.id).sort(), presets.sort())
  assert.deepEqual(checked('rows').sort(), [...rows].sort())
  for (const file of checked('desktop')) assert.ok(read('apps/desktop/src/' + file).length, file)
})

function packages(text, name) {
  const declaration = text.split(new RegExp('export const ' + name + '(?=[: ])', 'u'))[1]?.split('\n]')[0]
  assert.ok(declaration, name)
  const names = [...declaration.matchAll(/'@deepseek-ai\/dsh-([^']+)'/gu)].map(match => match[1])
  assert.ok(names.length, name)
  return names
}

test('optional plugins distinguish upstream visibility, product hiding and separate downloads', source, () => {
  const dir = 'packages/util/official-bundles/src/'
  const list = read(dir + 'bundles.ts')
  const manager = read(dir + 'plugin-manager.ts')
  const optional = packages(list, 'OPTIONAL_BUNDLES')
  const downloaded = packages(list, 'ON_DEMAND_BUNDLES')
  const connectors = packages(list, 'CONNECTOR_BUNDLES')
  assert.deepEqual([optional.length, downloaded.length, connectors.length], [18, 2, 7],
    'Recheck the published counts for Desktop optional, on-demand and connector packages')
  assert.deepEqual(checked('packages').sort(), [...optional, ...downloaded, ...connectors].sort())
  const original = packages(manager, 'HIDDEN_BUNDLES')
  const productHidden = packages(hiddenBundles(manager, product), 'HIDDEN_BUNDLES')
    .filter(name => optional.includes(name) && !original.includes(name))
  assert.deepEqual(checked('packages', 'hidden').sort(), productHidden.sort())
  assert.equal(productHidden.length, 3)
  assert.equal(checked('packages', 'optional').length, 11)
  const unlisted = ['liveshare', 'session-search'].map(dir => {
    const pkg = JSON.parse(read('packages/experimental/' + dir + '/package.json'))
    assert.equal(pkg.dsh.bundle.listedByDefault, false)
    return pkg.name.slice('@deepseek-ai/dsh-'.length)
  })
  assert.deepEqual(checked('packages', 'upstream').sort(),
    [...optional.filter(name => original.includes(name)), ...unlisted, ...connectors].sort())
  assert.deepEqual(checked('packages', 'verified').sort(), downloaded.sort())
})

test('native review links the nine checks and current feature access', source, () => {
  const reviewed = audit.groups.filter(g => g.result)
  assert.equal(reviewed.length, 9)
  assert.ok(reviewed.every(g => g.evidence && g.links.length))
  assert.equal(new Set(audit.featureAccess.map(row => row.title)).size, 6)
  assert.equal(audit.featureAccess.filter(row => ['已恢复', '可选开启'].includes(row.state)).length, 4)
})

test('native review rejects drift, duplicate assignments, dangling links and unreviewed configuration', () => {
  const features = { chapters: [] }
  const group = { ...audit.groups[0], links: ['Z0'] }
  const errors = validateCapabilities({ harness: 'old', groups: [group, group] },
    product, features, [{ category: 'config', id: 'config.bundle.new-feature' }]).join('\n')
  for (const text of ['底座版本已变', '重复', '未知差异点 Z0', 'config.bundle.new-feature']) assert.ok(errors.includes(text), errors)
})
