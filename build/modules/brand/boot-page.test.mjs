// 启动加载页的品牌与文案覆盖：对上游原文生效，结果里不再有 HARNESS。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { bootPageCopy } from './overlays.mjs'
import { harnessDir, readProduct } from '../../pipeline/paths.mjs'

const product = readProduct()
const upstream = execFileSync('git', ['-C', harnessDir(product), 'show', `${product.harness.commit}:packages/client/web/src/boot-page.ts`], { encoding: 'utf8' })

test('the boot page shows the product name and localises its two lines', () => {
  const page = bootPageCopy(upstream)
  assert.doesNotMatch(page, /HARNESS/u)
  assert.match(page, /div\(css\.wordmark, 'TokensCowork'\)/u)
  assert.match(page, /'正在加载插件…' : 'Loading plugins…'/u)
  assert.match(page, /'插件加载失败' : 'Failed to load plugins'/u)
})
