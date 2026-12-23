// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apply, inject, MARKET_PANEL_ID, NS } from '../src/client/index.js'
import { MarketPage, MarketPanelIcon } from '../src/client/MarketPage.js'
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
  const services: { names: readonly string[]; callback: (scope: unknown) => void | (() => void) }[] = []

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
    // Optional services (layout, pluginNavigation): the callback runs when a test provides one.
    inject(names: readonly string[], callback: (scope: unknown) => void | (() => void)): void {
      services.push({ names, callback })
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
    provide(name: string, value: unknown): void {
      for (const service of services.filter(item => item.names.includes(name))) service.callback({ ...ctx, [name]: value })
    },
    dispose(): void {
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
  it('links the existing skills panel only when the theme has no top navigation', async () => {
    const b = bench()
    const root = document.documentElement
    const skills = () => b.entries('sidebar.panellist').filter(row => row.options.id === 'tokens-capability:skills')
    try {
      root.dataset.theme = 'clean'
      const stop = b.declare('sidebar.panellist')
      b.apply()
      expect(skills()).toHaveLength(0)
      b.provide('tokensWorkspace', {})
      for (const theme of ['clean', 'unififi', 'electrox', 'runzhou']) {
        root.dataset.theme = theme
        await Promise.resolve()
        expect(skills()).toHaveLength(theme === 'electrox' ? 0 : 1)
        expect(b.entries('sidebar.panellist').filter(row => row.options.id === MARKET_PANEL_ID)).toHaveLength(1)
      }
      const label = skills()[0]?.options.label as () => string
      expect(label()).toBe('技能库')
      b.setLocale('en')
      expect(label()).toBe('Skills')
      stop()
      root.dataset.theme = 'clean'
      await Promise.resolve()
      expect(skills()).toHaveLength(0)
      b.declare('sidebar.panellist')
      expect(skills()).toHaveLength(1)
    } finally {
      b.dispose()
      delete root.dataset.theme
    }
    expect(skills()).toHaveLength(0)
  })

  it('installs the market surface and modal size contract', () => {
    const b = bench()

    b.apply()

    const styles = document.querySelector<HTMLStyleElement>('style[data-plugin="@tokensapi/dsh-market/styles"]')?.textContent ?? ''
    expect(styles).toMatch(/\.dshMarketWideModal\s*\{[^}]*width: min\(800px, calc\(100vw - 48px\)\)/su)
    expect(styles).toMatch(/\.dshMarketConfirmModal\s*\{[^}]*width: min\(600px, calc\(100vw - 48px\)\)/su)
    expect(styles).toMatch(/\.dshMarketSourceModal\s*\{[^}]*width: min\(600px, calc\(100vw - 48px\)\)/su)

    b.dispose()
  })

  it('is the sidebar 「插件」 page: one sidebar row and its main panel, no Plugins page tab or overlay, and fetches nothing', () => {
    const b = bench()
    for (const name of ['plugins.tab', 'sidebar.panellist', 'main', 'shell.overlay', 'sidebar.footer.action']) b.declare(name)
    const fetch = vi.spyOn(globalThis, 'fetch')

    b.apply()

    expect(inject).toEqual(['slots', 'locale'])
    for (const name of ['plugins.tab', 'shell.overlay', 'sidebar.footer.action']) expect(b.entries(name)).toHaveLength(0)
    const rows = b.entries('sidebar.panellist')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.component).toBe(MarketPanelIcon)
    expect(rows[0]?.options).toMatchObject({ id: MARKET_PANEL_ID, order: 0 })
    expect((rows[0]?.options.label as () => string)()).toBe(zh.sidebarEntry)
    const pages = b.entries('main')
    expect(pages).toHaveLength(1)
    expect(pages[0]?.component).toBe(MarketPage)
    expect(pages[0]?.options).toMatchObject({ key: MARKET_PANEL_ID })
    expect(pages[0]?.locale).toBe(NS)
    expect(fetch).not.toHaveBeenCalled()

    const pageInject = pages[0]?.inject?.() as { readLocale: () => string; openPackage: (name: string) => void }
    expect(pageInject.readLocale()).toBe('zh')
    b.setLocale('en')
    expect((rows[0]?.options.label as () => string)()).toBe(en.sidebarEntry)
    expect(pageInject.readLocale()).toBe('en')

    // 「在已安装中管理」 opens the plugin on the official Plugins page once that page provides its navigation.
    pageInject.openPackage('@tokensapi/dsh-connect')
    const openBundle = vi.fn()
    b.provide('pluginNavigation', { openBundle, openList: vi.fn() })
    pageInject.openPackage('@tokensapi/dsh-connect')
    expect(openBundle).toHaveBeenCalledOnce()
    expect(openBundle).toHaveBeenCalledWith('@tokensapi/dsh-connect')

    b.dispose()
    expect(b.entries('main')).toHaveLength(0)
    expect(b.entries('sidebar.panellist')).toHaveLength(0)
    expect(document.querySelector('style[data-plugin="@tokensapi/dsh-market/styles"]')).toBeNull()
  })

  it('follows a late sidebar and its reload', () => {
    const b = bench()
    b.apply()
    expect(b.entries('sidebar.panellist')).toHaveLength(0)

    const stop = b.declare('sidebar.panellist')
    expect(b.entries('sidebar.panellist')).toHaveLength(1)
    stop()
    expect(b.entries('sidebar.panellist')).toHaveLength(0)

    b.declare('sidebar.panellist')
    b.declare('main')
    expect(b.entries('main')[0]?.component).toBe(MarketPage)

    b.dispose()
    expect(b.entries('main')).toHaveLength(0)
  })

  it('starts the page again on Discover every time it is shown', () => {
    const b = bench()
    b.declare('main')
    b.apply()
    let active: string | undefined
    const listeners = new Set<() => void>()
    b.provide('layout', { panelInfo: {
      getSnapshot: () => ({ activePanelId: active }),
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    } })
    const show = (id: string | undefined) => { act(() => { active = id; for (const listener of listeners) listener() }) }
    const { useActivation } = b.entries('main')[0]?.inject?.() as { useActivation: () => number }
    const { result } = renderHook(() => useActivation())
    const first = result.current
    show(MARKET_PANEL_ID)
    expect(result.current).toBe(first + 1)
    // Staying on the page does not restart it; leaving and coming back does.
    show(MARKET_PANEL_ID)
    expect(result.current).toBe(first + 1)
    show('plugins')
    show(MARKET_PANEL_ID)
    expect(result.current).toBe(first + 2)
    b.dispose()
  })
})
