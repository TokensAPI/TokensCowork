// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apply, DISCOVER_TAB_ID, inject, NS } from '../src/client/index.js'
import { MarketTab } from '../src/client/MarketTab.js'
import { en, zh } from '../src/client/locales.js'

interface TestEntry {
  readonly component: unknown
  readonly inject?: (() => unknown) | undefined
  readonly locale?: string | undefined
  readonly options: Record<string, unknown>
}

interface Injection {
  readonly name: string
  readonly factory: () => () => void
  active?: (() => void) | undefined
}

function bench() {
  let locale = 'zh'
  const dictionaries = new Map<string, { zh: Record<string, string>; en: Record<string, string> }>()
  const declarations = new Set<string>()
  const entries = new Map<string, TestEntry[]>()
  const injections: Injection[] = []
  const effects: (() => void)[] = []
  const services: { callback: (scope: unknown) => void | (() => void); dispose?: (() => void) | undefined }[] = []

  const activate = (injection: Injection): void => {
    if (declarations.has(injection.name) && injection.active === undefined) injection.active = injection.factory()
  }
  const deactivate = (injection: Injection): void => {
    injection.active?.()
    injection.active = undefined
  }
  const slots = {
    inject(name: string, factory: () => () => void): void {
      const injection = { name, factory }
      injections.push(injection)
      activate(injection)
    },
    register(options: Record<string, unknown>, component: unknown): () => void {
      const name = String(options.name)
      const entry = {
        component,
        inject: options.inject as (() => unknown) | undefined,
        locale: options.locale as string | undefined,
        options,
      }
      const list = entries.get(name) ?? []
      list.push(entry)
      entries.set(name, list)
      return () => {
        const current = entries.get(name)
        if (current === undefined) return
        const index = current.indexOf(entry)
        if (index >= 0) current.splice(index, 1)
      }
    },
  }
  const localeService = {
    register(namespace: string, next: { zh: Record<string, string>; en: Record<string, string> }): () => void {
      dictionaries.set(namespace, next)
      return () => { dictionaries.delete(namespace) }
    },
    bind(namespace: string): (key: string) => string {
      return key => dictionaries.get(namespace)?.[locale as 'zh' | 'en'][key] ?? key
    },
    getLocale: () => ({ active: locale }),
  }
  const ctx = {
    locale: localeService,
    slots,
    effect(factory: () => void | (() => void)): void {
      const dispose = factory()
      if (dispose !== undefined) effects.push(dispose)
    },
    // Only pluginNavigation is injected; the callback runs when a test provides it.
    inject(_names: readonly string[], callback: (scope: unknown) => void | (() => void)): void {
      services.push({ callback })
    },
  }

  return {
    apply: () => { apply(ctx as never) },
    declare(name: string): () => void {
      declarations.add(name)
      for (const injection of injections) activate(injection)
      return () => {
        declarations.delete(name)
        for (const injection of injections.filter(value => value.name === name)) deactivate(injection)
      }
    },
    provideNavigation(navigation: Record<string, unknown>): void {
      for (const service of services) {
        const dispose = service.callback({ ...ctx, pluginNavigation: navigation })
        if (typeof dispose === 'function') service.dispose = dispose
      }
    },
    dispose(): void {
      for (const service of services) service.dispose?.()
      for (const injection of injections) deactivate(injection)
      for (const dispose of effects.reverse()) dispose()
    },
    entries: (name: string) => entries.get(name) ?? [],
    setLocale: (next: 'zh' | 'en') => { locale = next },
  }
}

beforeEach(() => {
  Object.defineProperty(navigator, 'languages', { value: ['zh-CN'], configurable: true })
  Object.defineProperty(navigator, 'language', { value: 'zh-CN', configurable: true })
})

afterEach(() => {
  const own = navigator as unknown as Record<string, unknown>
  delete own.languages
  delete own.language
  vi.restoreAllMocks()
})

describe('community market browser plugin', () => {
  it('installs the market surface and modal size contract', () => {
    const b = bench()

    b.apply()

    const styles = document.querySelector<HTMLStyleElement>('style[data-plugin="@tokensapi/dsh-market/styles"]')?.textContent ?? ''
    expect(styles).toMatch(/\.dshMarketWideModal\s*\{[^}]*width: min\(800px, calc\(100vw - 48px\)\)/su)
    expect(styles).toMatch(/\.dshMarketConfirmModal\s*\{[^}]*width: min\(600px, calc\(100vw - 48px\)\)/su)
    expect(styles).toMatch(/\.dshMarketSourceModal\s*\{[^}]*width: min\(600px, calc\(100vw - 48px\)\)/su)

    b.dispose()
  })

  it('is one Discover tab on the Plugins page, with no sidebar row, panel or overlay of its own, and fetches nothing', () => {
    const b = bench()
    for (const name of ['plugins.tab', 'sidebar.panellist', 'main', 'shell.overlay', 'sidebar.footer.action']) b.declare(name)
    const fetch = vi.spyOn(globalThis, 'fetch')

    b.apply()

    expect(inject).toEqual(['slots', 'locale'])
    const tabs = b.entries('plugins.tab')
    expect(tabs).toHaveLength(1)
    for (const name of ['sidebar.panellist', 'main', 'shell.overlay', 'sidebar.footer.action']) expect(b.entries(name)).toHaveLength(0)
    expect(tabs[0]?.component).toBe(MarketTab)
    expect(tabs[0]?.options).toMatchObject({ id: DISCOVER_TAB_ID })
    expect(tabs[0]?.locale).toBe(NS)
    expect((tabs[0]?.options.label as () => string)()).toBe(zh.discoverTab)
    expect(fetch).not.toHaveBeenCalled()

    const tabInject = tabs[0]?.inject?.() as { readLocale: () => string }
    expect(tabInject.readLocale()).toBe('zh')
    b.setLocale('en')
    expect((tabs[0]?.options.label as () => string)()).toBe(en.discoverTab)
    expect(tabInject.readLocale()).toBe('en')

    b.dispose()
    expect(b.entries('plugins.tab')).toHaveLength(0)
    expect(document.querySelector('style[data-plugin="@tokensapi/dsh-market/styles"]')).toBeNull()
  })

  it('follows a late Plugins page and its reload', () => {
    const b = bench()
    b.apply()
    expect(b.entries('plugins.tab')).toHaveLength(0)

    const stop = b.declare('plugins.tab')
    expect(b.entries('plugins.tab')).toHaveLength(1)
    stop()
    expect(b.entries('plugins.tab')).toHaveLength(0)

    b.declare('plugins.tab')
    expect(b.entries('plugins.tab')[0]?.component).toBe(MarketTab)

    b.dispose()
    expect(b.entries('plugins.tab')).toHaveLength(0)
  })

  it('opens the Plugins page on Discover while 0.7.x plugins wait for reinstall, and not once answered', async () => {
    const answers = [
      { packages: [{ packageName: '@tokensapi/dsh-connect', previousSpec: '2.10.2' }], handled: false },
      { packages: [{ packageName: '@tokensapi/dsh-connect', previousSpec: '2.10.2' }], handled: true },
      { packages: [], handled: false },
    ]
    for (const [index, answer] of answers.entries()) {
      const b = bench()
      b.declare('plugins.tab')
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(answer), {
        status: 200, headers: { 'content-type': 'application/json' } }))
      const selectTab = vi.fn()
      b.apply()
      b.provideNavigation({ selectTab, openList: vi.fn(), openBundle: vi.fn() })
      await vi.waitFor(() => { expect(fetch).toHaveBeenCalledTimes(1) })
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(String(fetch.mock.calls[0]?.[0])).toBe('/api/community-market/migration')
      if (index === 0) expect(selectTab).toHaveBeenCalledWith(DISCOVER_TAB_ID)
      else expect(selectTab).not.toHaveBeenCalled()
      b.dispose()
      vi.restoreAllMocks()
    }
  })
})
