import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { IconSkillOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
// Type-only: `pluginNavigation`, provided by the official Plugins page (reached from Settings).
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { MarketLocaleKey } from './locales.js'
import { createActivationStore, MarketPage, MarketPanelIcon } from './MarketPage.js'
import { en, zh } from './locales.js'
import { installMarketStyles } from './styles.js'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'community-market': MarketLocaleKey
  }
}

export const inject = ['slots', 'locale']
export const NS = 'community-market'
/** The sidebar row and the main panel it opens: the one 「插件」 entry. */
export const MARKET_PANEL_ID = 'tokenscowork-market' as MainPanelId

/** The product UI owns the skills panel. Only the electrox theme exposes its top navigation. */
function installSkillsEntry(ctx: ClientContext): () => void {
  const root = document.documentElement
  let remove: (() => void) | undefined
  const sync = (): void => {
    if (root.dataset.theme === 'electrox') {
      remove?.()
      remove = undefined
    } else {
      remove ??= ctx.slots.register({
        name: 'sidebar.panellist',
        id: 'tokens-capability:skills' as MainPanelId,
        order: 5,
        label: () => ctx.locale.bind(NS)('skillsEntry'),
        locale: NS,
      }, IconSkillOutlineRegular)
    }
  }
  sync()
  const observer = new MutationObserver(sync)
  observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
  return () => {
    observer.disconnect()
    remove?.()
  }
}

/**
 * TokensCowork: as in 0.7.x, the sidebar 「插件」 row and Settings 「插件管理」 both open the product market, a page of
 * its own (Discover / Installed / Sources) that opens on Discover every time. The official Plugins page (built-in
 * plugin settings, experimental plugins) is reached from the market's Installed view; the product's market overlays
 * remove its sidebar row and point the Settings entry here.
 */
export function apply(ctx: ClientContext): void {
  const readLocale = () => ctx.locale.getLocale().active
  const activation = createActivationStore()
  let navigation: { openList(): void, openBundle(packageName: string): void } | undefined
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'community-market: dictionaries')
  ctx.effect(() => installMarketStyles(), 'community-market: styles')
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: MARKET_PANEL_ID,
    locale: NS,
    inject: () => ({
      readLocale,
      useActivation: activation.use,
      openPackage: (packageName: string) => { navigation?.openBundle(packageName) },
      openPluginSettings: () => { navigation?.openList() },
    }),
  }, MarketPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: MARKET_PANEL_ID,
    order: 0,
    label: () => ctx.locale.bind(NS)('sidebarEntry'),
    locale: NS,
  }, MarketPanelIcon))
  ctx.inject(['tokensWorkspace'], (scope: ClientContext) => {
    scope.slots.inject('sidebar.panellist', () => installSkillsEntry(scope))
  })
  // Each time the page is shown it starts again on Discover, as 0.7.x did.
  ctx.inject(['layout'], (scope: ClientContext) => {
    let active = false
    const update = (): void => {
      const now = scope.layout.panelInfo.getSnapshot().activePanelId === MARKET_PANEL_ID
      if (now && !active) activation.next()
      active = now
    }
    update()
    scope.effect(() => scope.layout.panelInfo.subscribe(update), 'community-market: page activation')
  })
  // 「在已安装中管理」 opens the plugin on the official Plugins page.
  ctx.inject(['pluginNavigation'], (scope: ClientContext) => {
    scope.effect(() => {
      navigation = scope.pluginNavigation
      return () => { navigation = undefined }
    }, 'community-market: plugin navigation')
  })
}
