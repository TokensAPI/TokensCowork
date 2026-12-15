// 2026-12-15: Settings 「插件管理」 opens the product market, the same page as the sidebar 「插件」 row.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { noSidebarEntry, settingsEntryOpensMarket } from './overlays.mjs'

const root = resolve(import.meta.dirname, '..', '..', '..')
const clientSource = resolve(root, 'deepseek-harness/packages/client/ui-plugin-manager/src/client/index.ts')
const marketClient = readFileSync(resolve(root, 'packages/dsh-market/src/client/index.ts'), 'utf8')

test('the Settings entry selects the market panel and the official page keeps its navigation', { skip: !existsSync(clientSource) && 'deepseek-harness not checked out' }, () => {
  const patched = settingsEntryOpensMarket(noSidebarEntry(readFileSync(clientSource, 'utf8')))
  const panel = /MARKET_PANEL_ID = '([^']+)'/u.exec(marketClient)?.[1]
  assert.ok(panel !== undefined)
  assert.ok(patched.includes(`openPlugins: () => { ctx.layout.selectPanel('${panel}' as MainPanelId) }`))
  assert.doesNotMatch(patched, /openPlugins: openList/u)
  // The market still reaches the official page (built-in plugin settings) through pluginNavigation.openList.
  assert.match(patched, /reflect\.provide\('pluginNavigation', \{\n {8}openList,/u)
  assert.ok(marketClient.includes('openPluginSettings: () => { navigation?.openList() }'))
})
