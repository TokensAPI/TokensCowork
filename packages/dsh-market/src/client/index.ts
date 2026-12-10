import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: the `plugins.tab` slot and its owner props, declared by the official Plugins page.
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { MarketLocaleKey } from './locales.js'
import { MarketTab } from './MarketTab.js'
import { en, zh } from './locales.js'
import { installMarketStyles } from './styles.js'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'community-market': MarketLocaleKey
  }
}

export const inject = ['slots', 'locale']
export const NS = 'community-market'
/**
 * The Discover tab's id on the Plugins page. The product's Plugins page overlay
 * (build/modules/market `market.plugins-page-add-opens-discover`) opens it from "Add plugin".
 */
export const DISCOVER_TAB_ID = 'tokenscowork-market'

/**
 * TokensCowork: the market is the Discover tab of the official Plugins page, the one "Plugins" entry; it has no
 * sidebar row or panel of its own.
 */
export function apply(ctx: ClientContext): void {
  const readLocale = () => ctx.locale.getLocale().active
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'community-market: dictionaries')
  ctx.effect(() => installMarketStyles(), 'community-market: styles')
  ctx.slots.inject('plugins.tab', () => ctx.slots.register({
    name: 'plugins.tab',
    id: DISCOVER_TAB_ID,
    order: 0,
    label: () => ctx.locale.bind(NS)('discoverTab'),
    locale: NS,
    inject: () => ({ readLocale }),
  }, MarketTab))
  // As in 0.7.x, "Plugins" opens on Discover, the market, every time; Installed stays one click away (and the
  // Settings link and "manage in Installed" still go there). 0.7.x upgraders find the reinstall prompt there too.
  ctx.inject(['pluginNavigation'], (scope: ClientContext) => {
    scope.pluginNavigation.selectTab(DISCOVER_TAB_ID)
  })
}
