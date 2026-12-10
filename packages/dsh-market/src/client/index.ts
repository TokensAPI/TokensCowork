import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: the `plugins.tab` slot and its owner props, declared by the official Plugins page.
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { readMarketMigration } from './api.js'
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
  // After a 0.7.x upgrade with plugins still to reinstall, the Plugins page opens on Discover, where the reinstall
  // prompt is, instead of Installed -- until the person answers the prompt (reinstall or dismiss).
  ctx.inject(['pluginNavigation'], (scope: ClientContext) => {
    const controller = new AbortController()
    void readMarketMigration(controller.signal).then((migration) => {
      if (controller.signal.aborted || migration.handled || migration.packages.length === 0) return
      scope.pluginNavigation.selectTab(DISCOVER_TAB_ID)
    }).catch(() => { /* No answer from the market host: the page keeps its default tab. */ })
    return () => { controller.abort() }
  })
}
