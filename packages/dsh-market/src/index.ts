import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-plugin-manager'
import type {} from '@deepseek-ai/dsh-storage-domain'
import { ensureRequiredSource } from './catalog/source-store.js'
import { PRODUCT_SOURCE, registerMarketRoutes } from './host/routes.js'
import { DeferredMarketStateStore } from './catalog/state-store.js'
import { createRestrictedHttpClient } from './network/restricted-http.js'
import {
  createMarketPackageVerifier,
  MarketInstallService,
  type MarketPluginManager,
} from './install/service.js'
import { createHostCompatibilityCheck } from './install/compatibility.js'

export const name = 'community-market'
export const inject = ['webServer']

interface DesktopActionsCapability {
  openTerminal?(): void
  requestRestart?(): Promise<void>
}

let productMarketRegistryKeyReader: (() => Promise<string>) | undefined
const productMarketRegistryOrigin = "https://market.tokensapi.ai"
export function setProductMarketRegistryKeyReader(reader: () => Promise<string>): void { productMarketRegistryKeyReader = reader }
const npmRegistryHttp = createRestrictedHttpClient({
  // Product Registry origin is compiled from the first-party market config.
  syntheticProxyHostnames: ['registry.npmjs.org', "market.tokensapi.ai"],
  authorization: async url => url.origin === productMarketRegistryOrigin
    ? ((key => /^sk-\S{1,509}$/u.test(key) ? 'Bearer ' + key : undefined)(await productMarketRegistryKeyReader?.() ?? ''))
    : undefined,
})

export function apply(ctx: Context): void {
  // Market's routes hold this for their whole lifetime. It starts session-only
  // and swaps itself onto durable storage if and when a storage domain appears,
  // so market browses, adds and selects sources with or without one — without
  // durable storage those choices simply do not survive a restart.
  const state = new DeferredMarketStateStore(message => ctx.logger.warn(message))
  const readMarketKey = async (): Promise<string> => {
    const credentials = ctx.reflect?.get?.('credentials') as { resolve?: (ref: string) => Promise<{ value?: unknown }> } | undefined
    if (!credentials?.resolve) return ''
    const result = await credentials.resolve('TOKENSAPI_API_KEY')
    const key = typeof result?.value === 'string' ? result.value.trim() : ''
    return /^sk-\S{1,509}$/u.test(key) ? key : ''
  }
  setProductMarketRegistryKeyReader(readMarketKey)
  let installService: MarketInstallService | undefined
  let desktopActions: DesktopActionsCapability | undefined
  const installProvider = { get: () => installService }
  const desktopActionsProvider = { get: () => desktopActions }
  ctx.effect(
    async () => {
      await ensureRequiredSource(state, PRODUCT_SOURCE)
      return registerMarketRoutes(ctx, state, installProvider, desktopActionsProvider)
    },
    'community-market: repair product source and register routes',
  )
  // Durable state is optional, so the storage domain is soft-injected like every
  // other optional peer. The domain handle belongs to this effect: the facility
  // only sweeps handles nobody closed.
  ctx.inject(['storageDomain'], (storageCtx) => {
    storageCtx.effect(async () => {
      let close: (() => Promise<void>) | undefined
      try {
        // `@deepseek-ai/dsh-storage-domain` is an optional peer dependency, so
        // the only module that imports it is loaded on demand: a market
        // installed without it must still start.
        const { activateMarketDurableState } = await import('./catalog/domain.js')
        close = await activateMarketDurableState(storageCtx, state)
        await ensureRequiredSource(state, PRODUCT_SOURCE)
      } catch (cause) {
        ctx.logger.warn(`@tokensapi/dsh-market: durable storage is unavailable; market state is session-only: ${
          cause instanceof Error ? cause.message : String(cause)
        }`)
      }
      return () => close?.()
    }, 'community-market: durable state')
  })
  ctx.inject(['desktopActions'], (desktopCtx) => {
    const actions = desktopCtx.get('desktopActions') as DesktopActionsCapability
    desktopCtx.effect(() => {
      desktopActions = actions
      return () => {
        if (desktopActions === actions) desktopActions = undefined
      }
    }, 'community-market: optional desktop actions')
  })
  // Browsing remains portable. Package operations appear whenever the official
  // plugin manager and the profile it manages are live: the Market only verifies
  // catalog identity and delegates every install, enable, disable and removal.
  ctx.inject(['pluginManager', 'profileContext'], (managedCtx) => {
    const manager: MarketPluginManager | undefined = managedCtx.get('pluginManager')
    const profile = managedCtx.get('profileContext')
    if (manager === undefined || profile === undefined) return
    managedCtx.effect(() => {
      const service = new MarketInstallService(
        () => ({ name: profile.name, dir: profile.dir, home: profile.home }),
        manager,
        createMarketPackageVerifier(npmRegistryHttp, { privateRegistryOrigin: productMarketRegistryOrigin }),
        {
          logFailure: message => ctx.logger.error(message),
          registryOrigin: productMarketRegistryOrigin,
          registryToken: readMarketKey,
          // The Host's own rule (`evaluatePluginCompatibility`), so the Market never offers what the installation refuses.
          checkCompatibility: createHostCompatibilityCheck(),
        },
      )
      installService = service
      return () => {
        if (installService === service) installService = undefined
        service.dispose()
      }
    }, 'community-market: official plugin manager operations')
  })
}

export { marketRoutes } from './host/routes.js'
export { BUILT_IN_PROVIDERS, DefaultCatalogService } from './catalog/service.js'
export { dsh1024StoreAdapter } from './adapters/dsh-1024store.js'
export { dshfindAdapter } from './adapters/dshfind.js'
export type * from './api-types.js'
export * from './contracts/index.js'
