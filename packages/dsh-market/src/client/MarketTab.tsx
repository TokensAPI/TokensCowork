import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { MarketSurface } from './MarketSettingsTab.js'

export type MarketTabProps = PropsRuntime<'plugins.tab'>
  & PropsLocale<'community-market'>
  & { readLocale: () => string }

/**
 * TokensCowork: the market as the Discover tab of the official Plugins page. Installs and updates stay with the
 * market (they need the TokensAPI Key for the private Registry and the market's rollout answer, which the page's own
 * install dialog cannot carry); an installed plugin opens on the page's Installed tab through `openPackage`.
 */
export function MarketTab({ readLocale, t, openPackage }: MarketTabProps) {
  return (
    <div className="dshMarketTab">
      <MarketSurface embedded readLocale={readLocale} showHeader={false} t={t} onOpenPackage={openPackage} />
    </div>
  )
}
