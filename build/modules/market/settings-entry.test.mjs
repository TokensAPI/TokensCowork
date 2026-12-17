// 2026-12-15: Settings 「插件管理」 opens the product market, the same page as the sidebar 「插件」 row.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import overlays from './overlays.mjs'

const root = resolve(import.meta.dirname, '..', '..', '..')
const clientSource = resolve(root, 'deepseek-harness/packages/client/ui-plugin-manager/src/client/index.ts')
const marketClient = readFileSync(resolve(root, 'packages/dsh-market/src/client/index.ts'), 'utf8')

test('the Settings entry selects the market panel and the official page keeps its navigation', { skip: !existsSync(clientSource) && 'deepseek-harness not checked out' }, () => {
  const entry = overlays.find(item => item.id === 'market.plugins-page-sidebar-entry')
  const { index: patched, locales, settingsSpec } = entry.apply({
    index: readFileSync(clientSource, 'utf8'),
    settingsSpec: readFileSync(resolve(root, 'deepseek-harness', entry.files.settingsSpec), 'utf8'),
    locales: readFileSync(resolve(clientSource, '../locales.ts'), 'utf8'),
  })
  assert.ok(settingsSpec.includes("'models', 'plugins', 'agent-presets'"))
  assert.equal(locales.match(/settingsEntry:/gu)?.length, locales.match(/^  '?panel'?:/gmu)?.length)
  assert.ok(locales.includes("settingsEntry: '插件管理'"))
  assert.ok(patched.includes("label: () => t('settingsEntry')"))
  assert.doesNotMatch(patched, /name: 'sidebar\.panellist'/u)
  const panel = /MARKET_PANEL_ID = '([^']+)'/u.exec(marketClient)?.[1]
  assert.ok(panel !== undefined)
  assert.ok(patched.includes(`openPlugins: () => { ctx.layout.selectPanel('${panel}' as MainPanelId) }`))
  assert.doesNotMatch(patched, /openPlugins: openList/u)
  // The market still reaches the official page (built-in plugin settings) through pluginNavigation.openList.
  assert.match(patched, /reflect\.provide\('pluginNavigation', \{\n {8}openList,/u)
  assert.ok(marketClient.includes('openPluginSettings: () => { navigation?.openList() }'))
})
