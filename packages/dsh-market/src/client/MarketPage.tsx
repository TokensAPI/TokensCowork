import { useSyncExternalStore } from 'react'
import { IconPluginPinwheelOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { MarketSurface } from './MarketSettingsTab.js'

/** Counts how often the market page has been opened; the page restarts on Discover each time. */
export function createActivationStore() {
  let generation = 0
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
  return {
    next(): void {
      generation += 1
      for (const listener of listeners) listener()
    },
    use: (): number => useSyncExternalStore(subscribe, () => generation, () => generation),
  }
}

export type MarketPageProps = PropsRuntime<'main'>
  & PropsLocale<'community-market'>
  & {
    readLocale: () => string
    /** The page's open count; a new value starts the surface again on Discover. */
    useActivation: () => number
    openPackage: (packageName: string) => void
    /** Opens the official Plugins page: built-in plugin settings and experimental plugins. */
    openPluginSettings: () => void
  }

/**
 * TokensCowork: the page the sidebar 「插件」 row opens, as in 0.7.x — the market's own title, Discover / Installed /
 * Sources, the 0.7.x reinstall prompt, installs and updates from the private Registry.
 */
export function MarketPage({ readLocale, t, useActivation, openPackage, openPluginSettings }: MarketPageProps) {
  const activation = useActivation()
  return (
    <div className="dshMarketPage">
      <div className="dshMarketPagePanel">
        <MarketSurface key={activation} readLocale={readLocale} t={t} onOpenPackage={openPackage} onOpenPluginSettings={openPluginSettings} />
      </div>
    </div>
  )
}

/** The sidebar row's icon, the one the official Plugins row uses. */
export function MarketPanelIcon({ size }: { readonly size: number }) {
  return <IconPluginPinwheelOutlineRegular size={size} />
}
