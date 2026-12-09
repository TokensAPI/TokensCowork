import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { MarketLocaleKey } from './locales.js'
import { MarketOverlay, MarketPage, MarketPanelIcon } from './MarketOverlay.js'
import { createMarketViewStore } from './market-view-store.js'
import { en, zh } from './locales.js'
import { installMarketStyles } from './styles.js'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'community-market': MarketLocaleKey
  }
}

export const inject = ['slots', 'locale']
export const NS = 'community-market'
/** 产品覆盖：主区域面板 key 与侧栏行 id。 */
const MARKET_PANEL_ID = 'community-market' as MainPanelId

export function apply(ctx: ClientContext): void {
  const marketView = createMarketViewStore()
  const readLocale = () => ctx.locale.getLocale().active
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'community-market: dictionaries')
  ctx.effect(() => installMarketStyles(), 'community-market: styles')
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'community-market',
    order: 10,
    locale: NS,
    store: marketView,
    inject: () => ({ readLocale }),
  }, MarketOverlay))
  /* TokensCowork: the market opens from the sidebar Plugins row as a main panel. */
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: MARKET_PANEL_ID,
    locale: NS,
    inject: () => ({ readLocale }),
  }, MarketPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: MARKET_PANEL_ID,
    order: 0,
    label: () => ctx.locale.bind(NS)('sidebarEntry'),
    locale: NS,
  }, MarketPanelIcon))
}
