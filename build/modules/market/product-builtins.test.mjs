// 市场里的内置插件名单（不给停用 / 卸载）必须与 product.json 的内置插件一致（市场自身除外）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { builtinPackages } from '../../pipeline/paths.mjs'

const root = resolve(import.meta.dirname, '../../..')

test('the market read-only built-in list equals product.json built-ins without the market', () => {
  const product = JSON.parse(readFileSync(resolve(root, 'product.json'), 'utf8'))
  const expected = builtinPackages(product).filter(name => name !== product.officialBase.market.package).sort()
  const source = readFileSync(resolve(root, 'packages/dsh-market/src/install/service.ts'), 'utf8')
  const block = /PRODUCT_BUILTIN_BUNDLES: ReadonlySet<string> = new Set\(\[([\s\S]*?)\]\)/u.exec(source)
  assert.ok(block, 'PRODUCT_BUILTIN_BUNDLES 不在 service.ts')
  const listed = [...block[1].matchAll(/'([^']+)'/gu)].map(match => match[1]).sort()
  assert.deepEqual(listed, expected)
})
