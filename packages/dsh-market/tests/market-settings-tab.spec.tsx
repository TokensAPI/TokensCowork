// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  MarketCatalogResponse,
  MarketInstallableResponse,
  MarketSourceView,
  MarketStateResponse,
} from '../src/api-types.js'
import type { CatalogSnapshot } from '../src/contracts/generated/catalog-snapshot.js'
import { MarketSettingsTab, MarketSurface, type MarketSettingsTabProps } from '../src/client/MarketSettingsTab.js'
import { MarketPage, type MarketPageProps } from '../src/client/MarketPage.js'

/** The page as the sidebar row opens it: its first activation. */
const page = (props: Record<string, unknown>) => ({ readLocale: () => 'en', useActivation: () => 1, ...props }) as unknown as MarketPageProps
import {
  executeMarketOperation,
  mutateMarketSource,
  openMarketTerminal,
  previewMarketOperation,
  readMarketCatalog,
  readMarketInstallable,
  readMarketInstallations,
  readMarketMigration,
  readMarketState,
  readMoreMarketCatalog,
  requestMarketRestart,
  setMarketInstallationEnabled,
  settleMarketMigration,
} from '../src/client/api.js'
import { en, type MarketLocaleKey } from '../src/client/locales.js'
import { readMarketPluginNotes } from '../src/client/api.js'
import { openMarketDocsLink } from '../src/client/api.js'

vi.mock('../src/client/api.js', () => ({
  executeMarketOperation: vi.fn(),
  mutateMarketSource: vi.fn(),
  openMarketTerminal: vi.fn(),
  previewMarketOperation: vi.fn(),
  readMarketCatalog: vi.fn(),
  readMarketInstallable: vi.fn(),
  readMarketInstallations: vi.fn(),
  readMoreMarketCatalog: vi.fn(),
  readMarketState: vi.fn(),
  requestMarketRestart: vi.fn(),
  openMarketDocsLink: vi.fn(),
  readMarketPluginNotes: vi.fn(),
  setMarketInstallationEnabled: vi.fn(),
  readMarketMigration: vi.fn(),
  settleMarketMigration: vi.fn(),
}))

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

beforeEach(() => {
  vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [] })
  vi.mocked(readMarketMigration).mockResolvedValue({ packages: [], handled: false })
})

const t = ((key: MarketLocaleKey): string => en[key]) as MarketSettingsTabProps['t']
const props = { initialView: 'discover', t, readLocale: () => 'en' } as MarketSettingsTabProps
const desktopActions = { openTerminal: true, restart: true } as const
const emptyState: MarketStateResponse = { sources: [], builtIns: [], desktopActions }

function expectMarketModal(dialog: HTMLElement, sizeClass: string): void {
  expect(dialog.classList.contains('dshMarketModal')).toBe(true)
  expect(dialog.classList.contains(sizeClass)).toBe(true)
  expect(dialog.querySelector('.dshMarketModalContent')).not.toBeNull()
  expect(dialog.querySelector('.dshMarketModalActions')).not.toBeNull()
}

const firstSource: MarketSourceView = {
  sourceRecordId: '018f1f77-a5c4-7b73-a9ae-0242ac120002',
  registrationKind: 'built-in',
  adapterId: 'fixture',
  providerId: 'fixture',
  builtInProviderKey: 'fixture',
  enabled: true,
  order: 0,
  name: 'Fixture catalog',
  endpoint: 'https://catalog.example/v1/plugins',
  attribution: {
    name: 'Fixture provider',
    url: 'https://catalog.example',
    notice: 'Catalog metadata is maintained by Fixture provider.',
  },
  partnership: false,
}

function makeSecondSource(enabled = false): MarketSourceView {
  return {
    ...firstSource,
    sourceRecordId: '028f1f77-a5c4-7b73-a9ae-0242ac120003',
    providerId: 'fixture-second',
    builtInProviderKey: 'fixture-second',
    enabled,
    order: 1,
    name: 'Second catalog',
    endpoint: 'https://second.example/v1/plugins',
    attribution: {
      name: 'Second provider',
      url: 'https://second.example',
      notice: 'Catalog metadata is maintained by Second provider.',
    },
  }
}

const enabledState: MarketStateResponse = { sources: [firstSource], builtIns: [], desktopActions }
const availableState: MarketStateResponse = {
  sources: [],
  desktopActions,
  builtIns: [{
    key: 'fixture',
    adapterId: 'fixture',
    providerId: 'fixture',
    name: 'Fixture catalog',
    description: 'Fixture catalog description',
    endpoint: 'https://catalog.example/v1/plugins',
    attribution: {
      name: 'Fixture provider',
      url: 'https://catalog.example',
      notice: 'Built-in catalog attribution notice.',
    },
    partnership: false,
  }],
}

function makeItem(
  source: MarketSourceView,
  id = 'fixture-plugin',
  displayName = 'Fixture Plugin',
  categories: readonly string[] = ['interface'],
): CatalogSnapshot['items'][number] {
  return {
    id,
    name: id,
    displayName,
    summary: 'A plugin used by the settings page test.',
    description: `${displayName} details`,
    categories: [...categories],
    repository: { url: `https://github.com/example/${id}` },
    ...(id === 'fixture-plugin'
      ? {
          media: {
            icon: {
              assetRef: 'mktimg_0123456789abcdefghijklmnopqrstuv',
              role: 'plugin-icon' as const,
              alt: 'Fixture Plugin icon',
            },
          },
        }
      : {}),
    provenance: {
      sourceRecordId: source.sourceRecordId,
      providerId: source.providerId,
      itemId: id,
    },
  }
}

function makeInstallableItem(
  source: MarketSourceView,
  id = 'installable-plugin',
  displayName = 'Installable Plugin',
  packageName = 'dsh-plugin-installable',
  version = '1.2.3',
  categories: readonly string[] = ['tools'],
): CatalogSnapshot['items'][number] {
  const {
    repository,
    package: _package,
    latestVersion: _latestVersion,
    ...item
  } = makeItem(source, id, displayName, categories)
  return {
    ...item,
    ...(repository === undefined ? {} : { repository }),
    latestVersion: version,
    package: { registry: 'npm', name: packageName },
  }
}

interface PackageOperationTarget {
  readonly profileName: string
  readonly packageName: string
  readonly version: string
  readonly itemId: string
  readonly displayName: string
}

function makeOperationTarget(overrides: Partial<PackageOperationTarget> = {}): PackageOperationTarget {
  return {
    profileName: 'web',
    packageName: 'dsh-plugin-installed',
    version: '2.3.4',
    itemId: 'installed-plugin',
    displayName: 'Installed Plugin',
    ...overrides,
  }
}

function installableResponse(
  items: readonly CatalogSnapshot['items'][number][],
  source: MarketSourceView = firstSource,
  overrides: Partial<NonNullable<MarketInstallableResponse['metadata']>> = {},
): MarketInstallableResponse {
  return {
    source,
    items: [...items],
    categories: [...new Set(items.flatMap(item => item.categories ?? []))],
    manualInstall: [],
    fetchedAt: '2026-08-18T01:00:00.000Z',
    metadata: {
      scannedAt: '2026-08-18T01:00:00.000Z',
      expiresAt: '2026-08-18T01:05:00.000Z',
      providerRevision: 'fixture-revision-7',
      cacheStatus: 'cached',
      ...overrides,
    },
  }
}

function catalogForSource(
  source: MarketSourceView,
  items: readonly CatalogSnapshot['items'][number][] = [makeItem(source)],
  nextCursor?: string,
): MarketCatalogResponse {
  return {
    query: {},
    categories: [...new Set(items.flatMap(item => item.categories ?? []))],
    manualInstall: [],
    fetchedAt: '2026-08-17T00:00:00Z',
    results: [{
      source,
      stale: false,
      snapshot: {
        schemaVersion: '1.0.0',
        source: {
          sourceRecordId: source.sourceRecordId,
          providerId: source.providerId,
          adapterId: source.adapterId,
          registrationKind: source.registrationKind,
          fetchedAt: '2026-08-17T00:00:00Z',
          finalUrl: source.endpoint,
          providerRevision: '1',
        },
        items: [...items],
        page: nextCursor === undefined ? {} : { nextCursor },
      },
    }],
  }
}

const catalog = catalogForSource(firstSource)

describe('MarketSettingsTab', () => {
  it('opens on Discover by default', async () => {
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketInstallable).mockResolvedValue(installableResponse([]))
    vi.mocked(readMarketCatalog).mockResolvedValue(catalog)

    render(<MarketSettingsTab {...({ t, readLocale: () => 'en' } as MarketSettingsTabProps)} />)

    expect((await screen.findByRole('button', { name: en.discover })).getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => expect(readMarketCatalog).toHaveBeenCalledOnce())
    expect(readMarketInstallable).not.toHaveBeenCalled()
  })

  it('loads the default Discover catalog', async () => {
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketInstallable).mockResolvedValue(installableResponse([]))
    vi.mocked(readMarketCatalog).mockResolvedValue(catalog)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalog)
    render(<MarketSettingsTab {...({ t, readLocale: () => 'en' } as MarketSettingsTabProps)} />)

    await waitFor(() => expect(readMarketCatalog).toHaveBeenCalledOnce())
    fireEvent.click(screen.getByRole('button', { name: en.discover }))

    expect(await screen.findByRole('button', { name: /Fixture Plugin/u })).toBeTruthy()
    expect(readMarketCatalog).toHaveBeenCalledWith(
      firstSource.sourceRecordId,
      '',
      'en',
      [],
      expect.any(AbortSignal),
    )
  })

  it.each(['pending', 'resolved before commit'] as const)('loads Discover when source state is %s', async timing => {
    let resolveState!: (value: MarketStateResponse) => void
    vi.mocked(readMarketState).mockImplementation(() => new Promise(resolve => { resolveState = resolve }))
    vi.mocked(readMarketInstallable).mockResolvedValue(installableResponse([]))
    vi.mocked(readMarketCatalog).mockResolvedValue(catalog)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalog)
    render(<MarketSettingsTab {...({ initialView: 'sources', t, readLocale: () => 'en' } as MarketSettingsTabProps)} />)

    await act(async () => {
      if (timing === 'pending') fireEvent.click(screen.getByRole('button', { name: en.discover }))
      resolveState(enabledState)
      // Finish loadState while React still batches its state updates.
      await Promise.resolve()
      if (timing === 'resolved before commit') fireEvent.click(screen.getByRole('button', { name: en.discover }))
    })

    expect(await screen.findByRole('button', { name: /Fixture Plugin/u })).toBeTruthy()
    expect(readMarketCatalog).toHaveBeenCalledOnce()
  })

  it('shows a persisted first page while refreshing it for the new Host generation', async () => {
    const persisted = {
      ...catalog,
      results: catalog.results.map(result => ({ ...result, stale: true })),
      metadata: {
        scannedAt: '2026-08-18T03:00:00.000Z',
        expiresAt: '2026-08-18T03:05:00.000Z',
        cacheStatus: 'cached' as const,
      },
    }
    let resolveRefresh: ((value: MarketCatalogResponse) => void) | undefined
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog)
      .mockResolvedValueOnce(persisted)
      .mockImplementationOnce(() => new Promise(resolve => { resolveRefresh = resolve }))

    render(<MarketSettingsTab {...props} />)

    expect(await screen.findByRole('button', { name: /Fixture Plugin/u })).toBeTruthy()
    await waitFor(() => expect(readMarketCatalog).toHaveBeenCalledTimes(2))
    expect(readMarketCatalog).toHaveBeenNthCalledWith(
      2,
      firstSource.sourceRecordId,
      '',
      'en',
      [],
      expect.any(AbortSignal),
      true,
    )

    await act(async () => { resolveRefresh?.(catalog) })
    await waitFor(() => expect(screen.getByRole('button', { name: en.refresh }).hasAttribute('disabled')).toBe(false))
  })

  it('loads source state on mount and avoids catalog I/O when none are selected', async () => {
    vi.mocked(readMarketState).mockResolvedValue(emptyState)
    render(<MarketSettingsTab {...props} />)

    expect(await screen.findByRole('heading', { name: en.emptyTitle })).toBeTruthy()
    expect(readMarketState).toHaveBeenCalledOnce()
    expect(readMarketCatalog).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: en.sources }))
    expect(screen.getByRole('heading', { name: en.sources })).toBeTruthy()
  })

  it('renders catalog metadata, forces an explicit refresh, and opens details in the official modal', async () => {
    const catalogWithMetadata: MarketCatalogResponse = {
      ...catalog,
      metadata: {
        scannedAt: '2026-08-18T03:00:00.000Z',
        expiresAt: '2026-08-18T03:05:00.000Z',
        providerRevision: 'discover-revision-9',
        cacheStatus: 'cached',
      },
    }
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogWithMetadata)
    render(<MarketSettingsTab {...props} />)

    const plugin = await screen.findByRole('button', { name: /Fixture Plugin/u })
    // 产品覆盖：右上角与卡片来源换成「教程」，指向插件文档。
    expect(screen.getByRole('link', { name: `${en.currentDocs}: TokensCowork` })).toBeTruthy()
    expect(within(plugin).getByText(`${en.docsLabel}: TokensCowork`)).toBeTruthy()
    expect(screen.getByText(`${en.scannedAt}: ${new Date(catalogWithMetadata.metadata!.scannedAt).toLocaleString(undefined, { hour12: false })}`)).toBeTruthy()
    expect(screen.getByText(`${en.cacheExpiresAt}: ${new Date(catalogWithMetadata.metadata!.expiresAt).toLocaleString(undefined, { hour12: false })}`)).toBeTruthy()
    expect(screen.getByText(`${en.providerRevision}: ${catalogWithMetadata.metadata!.providerRevision}`)).toBeTruthy()
    expect(screen.getByText(en.cachedScan)).toBeTruthy()
    expect(plugin.querySelector('img')?.getAttribute('src')).toBe('/api/community-market/assets?ref=mktimg_0123456789abcdefghijklmnopqrstuv')
    expect(readMarketCatalog).toHaveBeenCalledWith(
      firstSource.sourceRecordId,
      '',
      'en',
      [],
      expect.any(AbortSignal),
    )
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    await waitFor(() => {
      expect(readMarketCatalog).toHaveBeenNthCalledWith(
        2,
        firstSource.sourceRecordId,
        '',
        'en',
        [],
        expect.any(AbortSignal),
        true,
      )
    })
    fireEvent.click(plugin)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Fixture Plugin' })).toBeTruthy()
    expect(screen.getByText('Fixture Plugin details')).toBeTruthy()
    expect(within(screen.getByRole('dialog')).getByRole('link', {
      name: `${en.source}: Fixture catalog · Fixture provider`,
    })).toBeTruthy()
  })

  it('keeps the official plugin glyph when a same-origin icon cannot be loaded', async () => {
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalog)
    render(<MarketSettingsTab {...props} />)

    const plugin = await screen.findByRole('button', { name: /Fixture Plugin/u })
    const image = plugin.querySelector('img')
    expect(image).not.toBeNull()
    fireEvent.error(image!)
    expect(plugin.querySelector('img')).toBeNull()
    expect(plugin.querySelector('[aria-hidden="true"]')).not.toBeNull()
  })

  it('falls back in the same dialog to a Host-derived manual command and opens DSH Terminal', async () => {
    const item = makeItem(firstSource, 'manual-github-plugin', 'Manual GitHub Plugin', ['tools'])
    const manualCatalog: MarketCatalogResponse = {
      ...catalogForSource(firstSource, [item]),
      manualInstall: [{
        sourceRecordId: firstSource.sourceRecordId,
        providerId: firstSource.providerId,
        itemId: item.id,
        kind: 'github',
        mutable: true,
        desktopVerification: 'not-verified',
        displayCommand: 'dsh plugin add github:example/manual-github-plugin',
      }],
    }
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(manualCatalog)
    vi.mocked(previewMarketOperation).mockRejectedValue(new Error('managed install unavailable'))
    vi.mocked(openMarketTerminal).mockResolvedValue({ ok: true })
    render(<MarketSettingsTab {...props} />)

    const card = await screen.findByRole('button', { name: /Manual GitHub Plugin/u })
    expect(card.getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(card)

    expect(await screen.findByText('dsh plugin add github:example/manual-github-plugin')).toBeTruthy()
    const dialog = screen.getByRole('dialog', { name: item.displayName })
    expectMarketModal(dialog, 'dshMarketWideModal')
    const sourceLink = within(dialog).getByRole('link', { name: `${en.source}: Fixture catalog · Fixture provider` }) as HTMLAnchorElement
    expect(sourceLink.href).toBe('https://catalog.example/')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByText(en.manualNotVerified)).toBeTruthy()
    expect(screen.getByText(en.mutableGithubWarning)).toBeTruthy()
    expect(screen.getByText(en.operationWarning)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.openTerminal }))
    await waitFor(() => {
      expect(openMarketTerminal).toHaveBeenCalledWith(expect.any(AbortSignal))
    })
  })

  it('supports an explicit legacy Installable view with remote pages and forwards filters and refreshes', async () => {
    const availableItem = makeInstallableItem(
      firstSource,
      'available-plugin',
      'Available Plugin',
      'dsh-plugin-available',
      '1.4.0',
      ['tools'],
    )
    const filler = Array.from({ length: 49 }, (_, index) => makeInstallableItem(
      firstSource,
      `filler-${index}`,
      `Filler ${index}`,
      `dsh-plugin-filler-${index}`,
      '1.0.0',
      ['utility'],
    ))
    const secondInstallable = makeInstallableItem(
      firstSource,
      'second-installable',
      'Second Installable',
      'dsh-plugin-second',
      '3.0.0',
      ['interface'],
    )
    const initialIndex = {
      ...installableResponse([availableItem, ...filler]),
      categories: ['interface', 'tools', 'utility'],
      nextCursor: 'page-2',
    }
    const secondPage = {
      ...installableResponse([secondInstallable]),
      categories: initialIndex.categories,
    }
    const combinedFilter = {
      ...installableResponse([availableItem, secondInstallable]),
      categories: initialIndex.categories,
    }
    const freshIndex = installableResponse([secondInstallable], firstSource, {
      scannedAt: '2026-08-18T02:00:00.000Z',
      cacheStatus: 'fresh',
    })
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(firstSource, [
      makeItem(firstSource, 'browse-only', 'Browse Only', ['interface']),
    ]))
    vi.mocked(readMarketInstallable).mockImplementation(async (_locale, options = {}) => {
      if (options.refresh === true) return freshIndex
      if (options.cursor === 'page-2') return secondPage
      if (options.q === 'Second') return secondPage
      if (options.categories?.includes('interface') === true) return combinedFilter
      if (options.categories?.includes('tools') === true) return {
        ...installableResponse([availableItem]),
        categories: initialIndex.categories,
      }
      return initialIndex
    })
    render(<MarketSettingsTab {...props} initialView="installable" />)

    expect(screen.getByRole('button', { name: en.discover })).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.installable })).toBeNull()
    expect(screen.getByRole('button', { name: en.installed })).toBeTruthy()
    expect(screen.getByRole('button', { name: en.sources })).toBeTruthy()

    expect(await screen.findByRole('button', { name: `${en.install}: Available Plugin` })).toBeTruthy()
    expect(screen.queryByRole('button', { name: `${en.install}: Second Installable` })).toBeNull()
    expect(screen.getByText(`${en.scannedAt}: ${new Date(initialIndex.metadata!.scannedAt).toLocaleString(undefined, { hour12: false })}`)).toBeTruthy()
    expect(screen.getByText(`${en.providerRevision}: ${initialIndex.metadata!.providerRevision}`)).toBeTruthy()
    expect(screen.getByText(en.cachedScan)).toBeTruthy()
    expect(readMarketInstallable).toHaveBeenCalledWith('en', { refresh: false }, expect.any(AbortSignal))
    expect(readMarketInstallations).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: en.loadMore }))
    expect(await screen.findByRole('button', { name: `${en.install}: Second Installable` })).toBeTruthy()
    expect(readMarketInstallable).toHaveBeenLastCalledWith('en', {
      sourceRecordId: firstSource.sourceRecordId,
      cursor: 'page-2',
      refresh: false,
    }, expect.any(AbortSignal))
    expect(readMoreMarketCatalog).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'tools' }))
    expect(await screen.findByRole('button', { name: `${en.install}: Available Plugin` })).toBeTruthy()
    expect(screen.queryByRole('button', { name: `${en.install}: Second Installable` })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'interface' }))
    expect(await screen.findByRole('button', { name: `${en.install}: Second Installable` })).toBeTruthy()
    expect(readMarketInstallable).toHaveBeenLastCalledWith('en', {
      categories: ['tools', 'interface'],
      refresh: false,
    }, expect.any(AbortSignal))

    fireEvent.change(screen.getByPlaceholderText(en.search), { target: { value: 'Second' } })
    fireEvent.click(screen.getByRole('button', { name: en.searchAction }))
    await waitFor(() => expect(screen.queryByRole('button', { name: `${en.install}: Available Plugin` })).toBeNull())
    expect(readMarketInstallable).toHaveBeenLastCalledWith('en', {
      q: 'Second',
      categories: ['tools', 'interface'],
      refresh: false,
    }, expect.any(AbortSignal))

    fireEvent.click(screen.getByRole('button', { name: en.rescanInstallable }))
    expect(await screen.findByText(en.freshScan)).toBeTruthy()
    expect(readMarketInstallable).toHaveBeenLastCalledWith('en', {
      q: 'Second',
      categories: ['tools', 'interface'],
      refresh: true,
    }, expect.any(AbortSignal))
  })

  it('previews an exact package and profile before install, executes only its preview id, and announces completion', async () => {
    const linkedSource = { ...firstSource, homepage: 'https://fixture-home.example/catalog' }
    const item = makeInstallableItem(linkedSource)
    const installCatalog = catalogForSource(linkedSource, [item])
    const target = makeOperationTarget({
      packageName: item.package!.name,
      version: item.latestVersion!,
      itemId: item.id,
      displayName: item.displayName,
    })
    vi.mocked(readMarketState).mockResolvedValue({ ...enabledState, sources: [linkedSource] })
    vi.mocked(readMarketCatalog).mockResolvedValue(installCatalog)
    vi.mocked(readMarketInstallable).mockResolvedValue(installableResponse([item], linkedSource))
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [] })
    const preview = {
      action: 'install',
      profileName: 'web',
      packageName: target.packageName,
      version: target.version,
      displayName: target.displayName,
      expiresAt: '2026-08-18T00:05:00.000Z',
      previewId: 'opaque-install-preview',
    } as const
    let resolvePreview: ((value: typeof preview) => void) | undefined
    vi.mocked(previewMarketOperation).mockReturnValue(new Promise(resolve => { resolvePreview = resolve }))
    vi.mocked(executeMarketOperation).mockResolvedValue({
      action: 'install',
      packageName: target.packageName,
      version: target.version,
      application: 'restart-required',
    })
    render(<MarketSettingsTab {...props} />)

    await screen.findByRole('button', { name: /Installable Plugin/u })
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(item.displayName) }))
    const detailsDialog = screen.getByRole('dialog', { name: item.displayName })
    expectMarketModal(detailsDialog, 'dshMarketWideModal')
    expect(detailsDialog.classList.contains('dshMarketConfirmModal')).toBe(false)
    const detailsSource = within(detailsDialog).getByRole('link', { name: `${en.source}: Fixture catalog · Fixture provider` }) as HTMLAnchorElement
    expect(detailsSource.href).toBe('https://fixture-home.example/catalog')
    expect(detailsSource.target).toBe('_blank')
    expect(detailsSource.rel).toContain('noopener')
    expect(detailsSource.rel).toContain('noreferrer')
    expect(await screen.findByText(en.checkingInstallMethod)).toBeTruthy()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    await waitFor(() => {
      expect(previewMarketOperation).toHaveBeenCalledWith({
        action: 'install',
        sourceRecordId: firstSource.sourceRecordId,
        itemId: item.id,
      }, expect.any(AbortSignal))
    })
    await act(async () => { resolvePreview?.(preview) })
    const previewDialog = await screen.findByRole('dialog', { name: en.confirmInstallTitle })
    expect(previewDialog).toBe(detailsDialog)
    expectMarketModal(previewDialog, 'dshMarketWideModal')
    expect(previewDialog.classList.contains('dshMarketConfirmModal')).toBe(false)
    const previewSource = within(previewDialog).getByRole('link', { name: `${en.source}: Fixture catalog · Fixture provider` }) as HTMLAnchorElement
    expect(previewSource.href).toBe('https://fixture-home.example/catalog')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByText(target.packageName)).toBeTruthy()
    // The confirmation's expiry reads in local time, not as the raw UTC ISO string (2026-12-14 self-test).
    expect(within(previewDialog).queryByText(preview.expiresAt)).toBeNull()
    expect(within(previewDialog).getByText(new Date(preview.expiresAt).toLocaleString(undefined, { hour12: false }))).toBeTruthy()
    expect(screen.getByText(target.version)).toBeTruthy()
    expect(screen.getByText('web')).toBeTruthy()
    expect(screen.getByText(en.operationWarning)).toBeTruthy()
    const support = screen.getByRole('link', { name: en.contactUs }) as HTMLAnchorElement
    expect(support.parentElement?.textContent).toBe(
      `${en.operationRiskBeforeContact}${en.contactUs}${en.operationRiskAfterContact}`,
    )
    expect(support.href).toBe('https://github.com/TokensAPI/TokensCowork/issues')
    expect(support.target).toBe('_blank')
    expect(support.rel).toContain('noopener')
    expect(screen.queryByText(/restart/iu)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: en.confirmInstall }))
    await waitFor(() => {
      expect(executeMarketOperation).toHaveBeenCalledWith('opaque-install-preview', expect.any(AbortSignal))
    })
    // The official manager applied the change live; the Market announces it instead of asking for a restart.
    expect(await screen.findByText(`${en.installComplete} ${en.restartHint}`)).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => {
      expect(readMarketInstallable).not.toHaveBeenCalled()
      // The manager still reports an empty list pending restart. Only read local inventory on open and refresh.
      expect(readMarketInstallations).toHaveBeenCalledTimes(2)
      expect(readMarketInstallations).not.toHaveBeenCalledWith(expect.any(AbortSignal), true)
      expect(readMarketState).toHaveBeenCalledTimes(1)
      expect(readMarketCatalog).toHaveBeenCalledTimes(1)
    })
  })

  it('enables, disables, and uninstalls profile bundles from the Installed view by package name', async () => {
    const installed = {
      kind: 'profile' as const,
      packageName: 'dsh-plugin-installed',
      version: '2.3.4',
      enabled: true,
      installed: true,
      toggleable: true,
      removable: true,
    }
    const core = {
      kind: 'profile' as const,
      packageName: 'dsh-plugin-locked',
      enabled: true,
      installed: true,
      toggleable: false,
      removable: false,
    }
    vi.mocked(readMarketState).mockResolvedValue(emptyState)
    // Each re-read after an official change returns the inventory the Host now reports.
    let inventory = [installed, core]
    vi.mocked(readMarketInstallations).mockImplementation(async () => ({ installations: inventory }))
    vi.mocked(setMarketInstallationEnabled).mockImplementation(async () => {
      inventory = [{ ...installed, enabled: false }, core]
      return { packageName: installed.packageName, enabled: false, application: 'applied' }
    })
    vi.mocked(previewMarketOperation).mockResolvedValue({
      action: 'uninstall',
      profileName: 'web',
      packageName: installed.packageName,
      version: installed.version,
      displayName: installed.packageName,
      expiresAt: '2026-08-18T00:05:00.000Z',
      previewId: 'opaque-uninstall-preview',
    })
    vi.mocked(executeMarketOperation).mockImplementation(async () => {
      inventory = [core]
      return { action: 'uninstall', packageName: installed.packageName, application: 'applied' }
    })
    render(<MarketSettingsTab {...props} />)

    await screen.findByRole('heading', { name: en.emptyTitle })
    fireEvent.click(screen.getByRole('button', { name: en.installed }))
    const toggle = await screen.findByRole('switch', { name: `${en.enablePlugin}: ${installed.packageName}` })
    expect((toggle as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText(`${en.pluginVersion}: ${installed.version}`)).toBeTruthy()
    expect(screen.getByText(en.immutablePlugin)).toBeTruthy()
    expect(screen.queryByRole('switch', { name: `${en.enablePlugin}: ${core.packageName}` })).toBeNull()
    expect(screen.queryByRole('button', { name: `${en.uninstall}: ${core.packageName}` })).toBeNull()

    fireEvent.click(toggle)
    await waitFor(() => {
      expect(setMarketInstallationEnabled).toHaveBeenCalledWith(installed.packageName, false, expect.any(AbortSignal))
    })
    expect(await screen.findByText(en.disableComplete)).toBeTruthy()
    await waitFor(() => {
      expect((screen.getByRole('switch', { name: `${en.enablePlugin}: ${installed.packageName}` }) as HTMLInputElement).checked).toBe(false)
    })
    expect(vi.mocked(readMarketInstallations).mock.calls.length).toBeGreaterThan(1)

    fireEvent.click(screen.getByRole('button', { name: `${en.uninstall}: ${installed.packageName}` }))
    await waitFor(() => {
      expect(previewMarketOperation).toHaveBeenCalledWith(
        { action: 'uninstall', packageName: installed.packageName },
        expect.any(AbortSignal),
      )
    })
    const confirmation = await screen.findByRole('dialog', { name: en.confirmUninstallTitle })
    expectMarketModal(confirmation, 'dshMarketConfirmModal')
    expect(within(confirmation).queryByText(/restart/iu)).toBeNull()
    fireEvent.click(within(confirmation).getByRole('button', { name: en.confirmUninstall }))
    await waitFor(() => {
      expect(executeMarketOperation).toHaveBeenCalledWith('opaque-uninstall-preview', expect.any(AbortSignal))
    })
    expect(await screen.findByText(en.uninstallComplete)).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: `${en.uninstall}: ${installed.packageName}` })).toBeNull()
    })
    expect(screen.getByRole('heading', { name: core.packageName })).toBeTruthy()
  })

  it('settles a toggle after the locale hands out a new translate function mid-flight', async () => {
    const installed = {
      kind: 'profile' as const,
      packageName: 'dsh-plugin-client',
      version: '1.0.0',
      enabled: true,
      installed: true,
      toggleable: true,
      removable: true,
    }
    vi.mocked(readMarketState).mockResolvedValue(emptyState)
    vi.mocked(readMarketInstallations)
      .mockResolvedValueOnce({ installations: [installed] })
      .mockResolvedValue({ installations: [{ ...installed, enabled: false }] })
    let settle: ((value: { packageName: string; enabled: boolean; application: 'applied' }) => void) | undefined
    vi.mocked(setMarketInstallationEnabled).mockReturnValue(new Promise(resolve => { settle = resolve }))
    const { rerender } = render(<MarketSettingsTab {...props} />)

    await screen.findByRole('heading', { name: en.emptyTitle })
    fireEvent.click(screen.getByRole('button', { name: en.installed }))
    const toggle = await screen.findByRole('switch', { name: `${en.enablePlugin}: ${installed.packageName}` })
    fireEvent.click(toggle)
    await waitFor(() => { expect(setMarketInstallationEnabled).toHaveBeenCalledOnce() })
    expect((toggle as HTMLInputElement).disabled).toBe(true)
    // Unloading the plugin's client dictionary bumps the locale revision: every slot gets a fresh `t`.
    const freshT = ((key: MarketLocaleKey): string => en[key]) as MarketSettingsTabProps['t']
    rerender(<MarketSettingsTab {...props} t={freshT} />)
    expect(readMarketState).toHaveBeenCalledTimes(1)

    await act(async () => { settle?.({ packageName: installed.packageName, enabled: false, application: 'applied' }) })
    expect(await screen.findByText(en.disableComplete)).toBeTruthy()
    const settled = screen.getByRole('switch', { name: `${en.enablePlugin}: ${installed.packageName}` }) as HTMLInputElement
    expect(settled.checked).toBe(false)
    expect(settled.disabled).toBe(false)
  })

  it('shows the saved selection after a failed toggle and clears the failure on refresh', async () => {
    const installed = {
      kind: 'profile' as const,
      packageName: 'dsh-plugin-flaky',
      enabled: false,
      installed: true,
      toggleable: true,
      removable: true,
    }
    vi.mocked(readMarketState).mockResolvedValue(emptyState)
    let inventory = [installed]
    vi.mocked(readMarketInstallations).mockImplementation(async () => ({ installations: inventory }))
    vi.mocked(setMarketInstallationEnabled).mockImplementation(async () => {
      inventory = [{ ...installed, enabled: true }]
      throw new Error('The plugin could not be enabled.')
    })
    render(<MarketSettingsTab {...props} />)

    await screen.findByRole('heading', { name: en.emptyTitle })
    fireEvent.click(screen.getByRole('button', { name: en.installed }))
    fireEvent.click(await screen.findByRole('switch', { name: `${en.enablePlugin}: ${installed.packageName}` }))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'The plugin could not be enabled.')
    // The Host saved the selection even though it reported a failure: the switch shows what it saved.
    await waitFor(() => {
      expect((screen.getByRole('switch', { name: `${en.enablePlugin}: ${installed.packageName}` }) as HTMLInputElement).checked).toBe(true)
    })
    expect(screen.getByRole('alert')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: en.checkUpdates }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(readMarketInstallations).not.toHaveBeenCalledWith(expect.any(AbortSignal), true)
  })

  it('shows detailed output and a terminal handoff after installation fails', async () => {
    const item = makeInstallableItem(firstSource, 'retry-install', 'Retry Install Plugin', 'dsh-plugin-retry-install')
    const target = makeOperationTarget({
      packageName: item.package!.name,
      version: item.latestVersion!,
      itemId: item.id,
      displayName: item.displayName,
    })
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(firstSource, [item]))
    vi.mocked(readMarketInstallable).mockResolvedValue(installableResponse([item]))
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [] })
    vi.mocked(previewMarketOperation).mockResolvedValue({
      action: 'install',
      profileName: target.profileName,
      packageName: target.packageName,
      version: target.version,
      displayName: target.displayName,
      expiresAt: '2026-08-18T00:05:00.000Z',
      previewId: 'opaque-retry-install-preview',
    })
    vi.mocked(executeMarketOperation).mockRejectedValue(Object.assign(
      new Error('The package manager failed while changing the active Profile.'),
      { details: 'exitCode: 1\n\nstderr:\nERR_PNPM_BUILD_SCRIPT_FAILURE native dependency failed' },
    ))
    vi.mocked(openMarketTerminal).mockResolvedValue({ ok: true })
    render(<MarketSettingsTab {...props} />)

    fireEvent.click(await screen.findByRole('button', { name: new RegExp(item.displayName) }))
    const confirmation = await screen.findByRole('dialog', { name: en.confirmInstallTitle })
    fireEvent.click(within(confirmation).getByRole('button', { name: en.confirmInstall }))

    await waitFor(() => expect(executeMarketOperation).toHaveBeenCalledWith(
      'opaque-retry-install-preview',
      expect.any(AbortSignal),
    ))
    const failure = await screen.findByRole('dialog', { name: en.installFailedTitle })
    expect(within(failure).getByRole('alert').textContent).toContain(
      'The package manager failed while changing the active Profile.',
    )
    expect(within(failure).getByText(/ERR_PNPM_BUILD_SCRIPT_FAILURE native dependency failed/u)).toBeTruthy()
    expect(within(failure).getByText(
      `dsh plugin add --save-exact ${target.packageName}@${target.version}`,
    )).toBeTruthy()
    expect(within(failure).getByText(en.installFailureTerminalHint)).toBeTruthy()
    expect(within(failure).queryByRole('button', { name: en.confirmInstall })).toBeNull()

    fireEvent.click(within(failure).getByRole('button', { name: en.openTerminal }))
    await waitFor(() => expect(openMarketTerminal).toHaveBeenCalledWith(expect.any(AbortSignal)))
    expect(executeMarketOperation).toHaveBeenCalledTimes(1)
  })

  it('renders an unsafe item source as plain text without an external link', async () => {
    const unsafeSource: MarketSourceView = {
      ...firstSource,
      homepage: 'http://unsafe.example/catalog',
      attribution: {
        name: 'Unsafe provider claim',
        url: 'https://user@example.com/catalog',
      },
    }
    const item = makeItem(unsafeSource, 'unsafe-source-plugin', 'Unsafe Source Plugin')
    vi.mocked(readMarketState).mockResolvedValue({ ...enabledState, sources: [unsafeSource] })
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(unsafeSource, [item]))
    vi.mocked(previewMarketOperation).mockRejectedValue(new Error('managed install unavailable'))
    render(<MarketSettingsTab {...props} />)

    fireEvent.click(await screen.findByRole('button', { name: /Unsafe Source Plugin/u }))
    const dialog = await screen.findByRole('dialog', { name: item.displayName })
    expect(within(dialog).getByText('Fixture catalog · Unsafe provider claim')).toBeTruthy()
    expect(within(dialog).queryByRole('link', { name: `${en.source}: Fixture catalog · Unsafe provider claim` })).toBeNull()
  })

  it('falls back to a safe attribution link when the item homepage is unsafe', async () => {
    const sourceWithUnsafeHomepage: MarketSourceView = {
      ...firstSource,
      homepage: 'javascript:alert(1)',
      attribution: {
        name: 'Safe provider attribution',
        url: 'https://safe.example/catalog',
      },
    }
    const item = makeItem(sourceWithUnsafeHomepage, 'unsafe-homepage-plugin', 'Unsafe Homepage Plugin')
    vi.mocked(readMarketState).mockResolvedValue({ ...enabledState, sources: [sourceWithUnsafeHomepage] })
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(sourceWithUnsafeHomepage, [item]))
    vi.mocked(previewMarketOperation).mockRejectedValue(new Error('managed install unavailable'))
    render(<MarketSettingsTab {...props} />)

    fireEvent.click(await screen.findByRole('button', { name: /Unsafe Homepage Plugin/u }))
    const dialog = await screen.findByRole('dialog', { name: item.displayName })
    const sourceLink = within(dialog).getByRole('link', {
      name: `${en.source}: Fixture catalog · Safe provider attribution`,
    }) as HTMLAnchorElement
    expect(sourceLink.href).toBe('https://safe.example/catalog')
    expect(sourceLink.target).toBe('_blank')
    expect(sourceLink.rel).toContain('noopener')
  })

  it('links failed install verification to the standard-plugin requirements', async () => {
    const item = makeInstallableItem(firstSource)
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(firstSource, [item]))
    vi.mocked(readMarketInstallable).mockResolvedValue(installableResponse([item]))
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [] })
    vi.mocked(previewMarketOperation).mockRejectedValue(new Error('not a standard plugin'))
    render(<MarketSettingsTab {...props} />)

    await screen.findByRole('button', { name: /Installable Plugin/u })
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(item.displayName) }))

    expect(await screen.findByText('not a standard plugin')).toBeTruthy()
    const details = screen.getByRole('link', { name: en.verificationDetails }) as HTMLAnchorElement
    expect(details.href).toBe(
      'https://github.com/anywhere-labs/deepseek-harness-desktop/blob/master/dsh-community-market/docs/install-and-uninstall.md',
    )
    expect(details.target).toBe('_blank')
    expect(details.rel).toContain('noopener')
  })

  it('ignores a late inventory result after switching the selected catalog item', async () => {
    const firstItem = makeInstallableItem(firstSource, 'race-first', 'Race First Plugin', 'dsh-plugin-race-first')
    const secondItem = makeInstallableItem(firstSource, 'race-second', 'Race Second Plugin', 'dsh-plugin-race-second')
    let resolveFirstInventory: ((value: { installations: readonly [] }) => void) | undefined
    let resolveSecondInventory: ((value: { installations: readonly [] }) => void) | undefined
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(firstSource, [firstItem, secondItem]))
    vi.mocked(readMarketInstallable).mockResolvedValue(installableResponse([firstItem, secondItem]))
    vi.mocked(readMarketInstallations)
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockImplementationOnce(() => new Promise(resolve => { resolveFirstInventory = resolve }))
      .mockImplementationOnce(() => new Promise(resolve => { resolveSecondInventory = resolve }))
    vi.mocked(previewMarketOperation).mockResolvedValue({
      action: 'install',
      profileName: 'web',
      packageName: secondItem.package!.name,
      version: secondItem.latestVersion!,
      displayName: secondItem.displayName,
      expiresAt: '2026-08-18T00:05:00.000Z',
      previewId: 'opaque-race-install-preview',
    })
    render(<MarketSettingsTab {...props} />)

    const firstButton = await screen.findByRole('button', { name: new RegExp(firstItem.displayName) })
    const secondButton = await screen.findByRole('button', { name: new RegExp(secondItem.displayName) })
    fireEvent.click(firstButton)
    expect(await screen.findByRole('dialog', { name: firstItem.displayName })).toBeTruthy()
    fireEvent.click(secondButton)
    expect(await screen.findByRole('dialog', { name: secondItem.displayName })).toBeTruthy()

    await act(async () => { resolveFirstInventory?.({ installations: [] }) })
    expect(previewMarketOperation).not.toHaveBeenCalled()

    await act(async () => { resolveSecondInventory?.({ installations: [] }) })
    await waitFor(() => expect(previewMarketOperation).toHaveBeenCalledWith(
      {
        action: 'install',
        sourceRecordId: firstSource.sourceRecordId,
        itemId: secondItem.id,
      },
      expect.any(AbortSignal),
    ))
    expect(previewMarketOperation).toHaveBeenCalledTimes(1)
  })

  it('explains that package operations require Desktop when the optional Host capability returns 503', async () => {
    vi.mocked(readMarketState).mockResolvedValue(emptyState)
    vi.mocked(readMarketInstallations).mockRejectedValue(Object.assign(new Error('unavailable'), { status: 503 }))
    render(<MarketSettingsTab {...props} />)

    await screen.findByRole('heading', { name: en.emptyTitle })
    fireEvent.click(screen.getByRole('button', { name: en.installed }))
    expect(await screen.findByRole('heading', { name: en.desktopRequiredTitle })).toBeTruthy()
    expect(screen.getByText(en.desktopUnavailable)).toBeTruthy()
    expect(screen.queryByText('unavailable')).toBeNull()
  })

  it('fails closed without offering locally guessed candidates when Host validation fails', async () => {
    const item = makeInstallableItem(firstSource)
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(firstSource, [item]))
    vi.mocked(readMarketInstallable).mockRejectedValue(new Error('private index failure'))
    render(<MarketSettingsTab {...props} initialView="installable" />)

    expect(await screen.findByRole('heading', { name: en.installableError })).toBeTruthy()
    expect(screen.getByRole('button', { name: en.retry })).toBeTruthy()
    expect(screen.queryByRole('button', { name: new RegExp(item.displayName) })).toBeNull()
    expect(screen.queryByText('private index failure')).toBeNull()
  })

  it('shows source attribution, endpoint, adapter type, and last result', async () => {
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalog)
    render(<MarketSettingsTab {...props} />)

    await screen.findByRole('button', { name: /Fixture Plugin/u })
    fireEvent.click(screen.getByRole('button', { name: en.sources }))
    const attribution = screen.getByRole('link', { name: 'Fixture provider' }) as HTMLAnchorElement
    expect(attribution.href).toBe('https://catalog.example/')
    expect(attribution.target).toBe('_blank')
    expect(attribution.rel).toContain('noopener')
    expect(screen.getByText('Catalog metadata is maintained by Fixture provider.')).toBeTruthy()
    expect(screen.getByText('catalog.example')).toBeTruthy()
    expect(screen.getByText(en.builtIn)).toBeTruthy()
    expect(screen.getByText(en.available)).toBeTruthy()
  })

  it('shows attribution text and notice without creating an unsafe external link', async () => {
    const unsafe = {
      sources: [{
        ...firstSource,
        enabled: false,
        attribution: {
          name: 'Unsafe provider claim',
          url: 'javascript:alert(1)',
          notice: 'This notice remains visible.',
        },
      }],
      builtIns: [],
      desktopActions,
    } as MarketStateResponse
    vi.mocked(readMarketState).mockResolvedValue(unsafe)
    render(<MarketSettingsTab {...props} />)

    await screen.findByRole('heading', { name: en.emptyTitle })
    fireEvent.click(screen.getByRole('button', { name: en.sources }))
    expect(screen.getByText('Unsafe provider claim')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Unsafe provider claim' })).toBeNull()
    expect(screen.getByText('This notice remains visible.')).toBeTruthy()
  })

  it.skip('links source teams to the partnership contact and catalog adapter guide', async () => {
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalog)
    render(<MarketSettingsTab {...props} />)

    await screen.findByRole('button', { name: /Fixture Plugin/u })
    fireEvent.click(screen.getByRole('button', { name: en.sources }))

    const contact = screen.getByRole('link', { name: en.sourcePartnershipContact }) as HTMLAnchorElement
    expect(contact.href).toBe('https://github.com/TokensAPI/TokensCowork/issues')
    expect(contact.target).toBe('_blank')
    expect(contact.rel).toContain('noopener')
    const guide = screen.getByRole('link', { name: en.sourcePartnershipGuide }) as HTMLAnchorElement
    expect(guide.href).toBe(
      'https://github.com/anywhere-labs/deepseek-harness-desktop/blob/master/dsh-community-market/docs/catalog-adapter-guide.md',
    )
    expect(guide.target).toBe('_blank')
    expect(guide.rel).toContain('noopener')
  })

  it('moves sources in either direction and disables controls at the list boundaries', async () => {
    const first = { ...firstSource, enabled: false, order: 0, name: 'First catalog' }
    const second = { ...makeSecondSource(false), order: 1 }
    const initial = { sources: [first, second], builtIns: [], desktopActions } as MarketStateResponse
    const movedUp = [{ ...second, order: 0 }, { ...first, order: 1 }]
    vi.mocked(readMarketState).mockResolvedValue(initial)
    vi.mocked(mutateMarketSource)
      .mockResolvedValueOnce(movedUp)
      .mockResolvedValueOnce(initial.sources)
    render(<MarketSettingsTab {...props} />)

    await screen.findByRole('heading', { name: en.emptyTitle })
    fireEvent.click(screen.getByRole('button', { name: en.sources }))
    let up = screen.getAllByRole('button', { name: en.moveUp }) as HTMLButtonElement[]
    let down = screen.getAllByRole('button', { name: en.moveDown }) as HTMLButtonElement[]
    expect(up.map(button => button.disabled)).toEqual([true, false])
    expect(down.map(button => button.disabled)).toEqual([false, true])

    fireEvent.click(up[1]!)
    await waitFor(() => {
      expect(mutateMarketSource).toHaveBeenNthCalledWith(1, {
        action: 'move',
        sourceRecordId: second.sourceRecordId,
        direction: 'up',
      }, expect.any(AbortSignal))
    })
    await waitFor(() => {
      expect(screen.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent))
        .toEqual(['Second catalog', 'First catalog'])
    })
    up = screen.getAllByRole('button', { name: en.moveUp }) as HTMLButtonElement[]
    down = screen.getAllByRole('button', { name: en.moveDown }) as HTMLButtonElement[]
    expect(up.map(button => button.disabled)).toEqual([true, false])
    expect(down.map(button => button.disabled)).toEqual([false, true])

    fireEvent.click(down[0]!)
    await waitFor(() => {
      expect(mutateMarketSource).toHaveBeenNthCalledWith(2, {
        action: 'move',
        sourceRecordId: second.sourceRecordId,
        direction: 'down',
      }, expect.any(AbortSignal))
    })
  })

  it('selects exactly one source and clears the previous source while the new catalog loads', async () => {
    const second = makeSecondSource(false)
    const initial = { sources: [firstSource, second], builtIns: [], desktopActions } as MarketStateResponse
    const selected = {
      sources: [{ ...firstSource, enabled: false }, { ...second, enabled: true }],
      builtIns: [],
      desktopActions,
    } as MarketStateResponse
    let resolveSecond: ((value: MarketCatalogResponse) => void) | undefined
    const pendingSecond = new Promise<MarketCatalogResponse>(resolve => { resolveSecond = resolve })
    vi.mocked(readMarketState).mockResolvedValue(initial)
    vi.mocked(readMarketCatalog)
      .mockResolvedValueOnce(catalogForSource(firstSource, [makeItem(firstSource, 'first-plugin', 'First Plugin', ['interface'])], 'first-next'))
      .mockReturnValueOnce(pendingSecond)
    vi.mocked(mutateMarketSource).mockResolvedValue(selected.sources)
    render(<MarketSettingsTab {...props} />)

    expect(await screen.findByRole('button', { name: /First Plugin/u })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.sources }))
    const group = screen.getByRole('radiogroup', { name: en.sourceSelection })
    const radios = within(group).getAllByRole('radio')
    expect(radios.map(radio => radio.getAttribute('aria-checked'))).toEqual(['true', 'false'])

    fireEvent.click(radios[0]!)
    expect(mutateMarketSource).not.toHaveBeenCalled()
    fireEvent.click(radios[1]!)
    await waitFor(() => {
      expect(mutateMarketSource).toHaveBeenCalledWith(
        { action: 'select', sourceRecordId: second.sourceRecordId },
        expect.any(AbortSignal),
      )
      expect(readMarketCatalog).toHaveBeenCalledTimes(2)
    })

    fireEvent.click(screen.getByRole('button', { name: en.discover }))
    expect(screen.queryByRole('button', { name: /First Plugin/u })).toBeNull()
    expect(screen.queryByRole('button', { name: 'interface' })).toBeNull()
    expect(screen.getByText(en.loading)).toBeTruthy()

    await act(async () => {
      resolveSecond?.(catalogForSource(second, [makeItem(second, 'second-plugin', 'Second Plugin', ['tools'])]))
      await pendingSecond
    })
    expect(await screen.findByRole('button', { name: /Second Plugin/u })).toBeTruthy()
    // 产品覆盖：右上角固定显示「当前教程: TokensCowork」（文档入口），切换由列表内容体现。
    expect(screen.getByText(`${en.currentDocs}: TokensCowork`)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /First Plugin/u })).toBeNull()
    expect(screen.getByRole('button', { name: 'tools' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.loadMore })).toBeNull()
    expect(readMarketCatalog).toHaveBeenNthCalledWith(
      2,
      second.sourceRecordId,
      '',
      'en',
      [],
      expect.any(AbortSignal),
    )
  })

  it('resets a submitted search before fetching a newly selected source', async () => {
    const second = makeSecondSource(false)
    const selectedSources = [{ ...firstSource, enabled: false }, { ...second, enabled: true }]
    vi.mocked(readMarketState).mockResolvedValue({ sources: [firstSource, second], builtIns: [], desktopActions })
    vi.mocked(readMarketCatalog)
      .mockResolvedValueOnce(catalog)
      .mockResolvedValueOnce(catalogForSource(firstSource, [makeItem(firstSource, 'matched-plugin', 'Matched Plugin')]))
      .mockResolvedValueOnce(catalogForSource(second, [makeItem(second, 'second-plugin', 'Second Plugin')]))
    vi.mocked(mutateMarketSource).mockResolvedValue(selectedSources)
    render(<MarketSettingsTab {...props} />)

    await screen.findByRole('button', { name: /Fixture Plugin/u })
    const search = screen.getByPlaceholderText(en.search) as HTMLInputElement
    fireEvent.change(search, { target: { value: '  matched  ' } })
    fireEvent.click(screen.getByRole('button', { name: en.searchAction }))
    expect(await screen.findByRole('button', { name: /Matched Plugin/u })).toBeTruthy()
    expect(readMarketCatalog).toHaveBeenNthCalledWith(
      2,
      firstSource.sourceRecordId,
      'matched',
      'en',
      [],
      expect.any(AbortSignal),
    )

    fireEvent.click(screen.getByRole('button', { name: en.sources }))
    fireEvent.click(screen.getByRole('radio', { name: en.selectSource }))
    await waitFor(() => {
      expect(readMarketCatalog).toHaveBeenNthCalledWith(
        3,
        second.sourceRecordId,
        '',
        'en',
        [],
        expect.any(AbortSignal),
      )
    })
    fireEvent.click(screen.getByRole('button', { name: en.discover }))
    expect((screen.getByPlaceholderText(en.search) as HTMLInputElement).value).toBe('')
    expect(await screen.findByRole('button', { name: /Second Plugin/u })).toBeTruthy()
  })

  it('adds an available source without fetching it, then fetches only after explicit selection', async () => {
    const added = { ...firstSource, enabled: false }
    vi.mocked(readMarketState).mockResolvedValue(availableState)
    vi.mocked(mutateMarketSource)
      .mockResolvedValueOnce([added])
      .mockResolvedValueOnce([firstSource])
    vi.mocked(readMarketCatalog).mockResolvedValue(catalog)
    render(<MarketSettingsTab {...props} />)

    await screen.findByRole('heading', { name: en.emptyTitle })
    fireEvent.click(screen.getByRole('button', { name: en.sources }))
    expect(screen.getByRole('link', { name: 'Fixture provider' }).getAttribute('href')).toBe('https://catalog.example/')
    expect(screen.getByText('Built-in catalog attribution notice.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.add }))
    await waitFor(() => {
      expect(mutateMarketSource).toHaveBeenCalledWith(
        { action: 'add-builtin', key: 'fixture' },
        expect.any(AbortSignal),
      )
    })
    expect(readMarketCatalog).not.toHaveBeenCalled()

    fireEvent.click(await screen.findByRole('radio', { name: en.selectSource }))
    await waitFor(() => {
      expect(mutateMarketSource).toHaveBeenNthCalledWith(
        2,
        { action: 'select', sourceRecordId: firstSource.sourceRecordId },
        expect.any(AbortSignal),
      )
      expect(readMarketCatalog).toHaveBeenCalledOnce()
    })
    fireEvent.click(screen.getByRole('button', { name: en.discover }))
    expect(await screen.findByRole('button', { name: /Fixture Plugin/u })).toBeTruthy()
  })

  it('loads one more page for the selected source, deduplicates items, and accumulates categories', async () => {
    const firstPage = catalogForSource(firstSource, [makeItem(firstSource, 'fixture-plugin', 'Fixture Plugin', ['interface'])], 'cursor-2')
    const secondPage = catalogForSource(firstSource, [
      makeItem(firstSource, 'fixture-plugin', 'Fixture Plugin', ['interface']),
      makeItem(firstSource, 'second-page-plugin', 'Second Page Plugin', ['tools']),
    ])
    let resolvePage: ((value: MarketCatalogResponse) => void) | undefined
    const pendingPage = new Promise<MarketCatalogResponse>(resolve => { resolvePage = resolve })
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(firstPage)
    vi.mocked(readMoreMarketCatalog).mockReturnValue(pendingPage)
    render(<MarketSettingsTab {...props} />)

    expect(await screen.findByRole('button', { name: /Fixture Plugin/u })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.loadMore }))
    await waitFor(() => {
      expect(readMoreMarketCatalog).toHaveBeenCalledWith(
        firstSource.sourceRecordId,
        'cursor-2',
        '',
        'en',
        [],
        expect.any(AbortSignal),
      )
    })
    expect(screen.getByRole('button', { name: /Fixture Plugin/u })).toBeTruthy()
    expect(screen.getByRole('button', { name: en.loadingMore })).toBeTruthy()

    await act(async () => {
      resolvePage?.(secondPage)
      await pendingPage
    })
    expect(await screen.findByRole('button', { name: /Second Page Plugin/u })).toBeTruthy()
    expect(screen.getAllByText('Fixture Plugin')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'interface' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'tools' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.loadMore })).toBeNull()
  })

  it('keeps an unsubmitted search draft out of the current pagination request', async () => {
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(firstSource, [makeItem(firstSource)], 'cursor-2'))
    vi.mocked(readMoreMarketCatalog).mockResolvedValue(catalogForSource(firstSource, [
      makeItem(firstSource),
      makeItem(firstSource, 'second-page-plugin', 'Second Page Plugin'),
    ]))
    render(<MarketSettingsTab {...props} />)

    await screen.findByRole('button', { name: /Fixture Plugin/u })
    fireEvent.change(screen.getByPlaceholderText(en.search), { target: { value: 'draft only' } })
    fireEvent.click(screen.getByRole('button', { name: en.loadMore }))
    await waitFor(() => {
      expect(readMoreMarketCatalog).toHaveBeenCalledWith(
        firstSource.sourceRecordId,
        'cursor-2',
        '',
        'en',
        [],
        expect.any(AbortSignal),
      )
    })
    expect((screen.getByPlaceholderText(en.search) as HTMLInputElement).value).toBe('draft only')
    expect(await screen.findByRole('button', { name: /Second Page Plugin/u })).toBeTruthy()
  })

  it('keeps loaded items and the retry affordance when loading another page fails', async () => {
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(firstSource, [makeItem(firstSource)], 'cursor-2'))
    vi.mocked(readMoreMarketCatalog).mockRejectedValue(new Error('offline'))
    render(<MarketSettingsTab {...props} />)

    expect(await screen.findByRole('button', { name: /Fixture Plugin/u })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.loadMore }))
    expect(await screen.findByText(en.loadMoreError)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Fixture Plugin/u })).toBeTruthy()
    expect(screen.getByRole('button', { name: en.loadMore })).toBeTruthy()
  })

  it('uses multi-select category filters with OR query semantics and resets the current page', async () => {
    const initial = catalogForSource(firstSource, [makeItem(firstSource, 'fixture-plugin', 'Fixture Plugin', ['interface', 'tools'])], 'unfiltered-next')
    const interfaceOnly = {
      ...catalogForSource(firstSource, [makeItem(firstSource, 'interface-plugin', 'Interface Plugin', ['interface'])], 'interface-next'),
      categories: ['interface', 'tools'],
    }
    const both = {
      ...catalogForSource(firstSource, [makeItem(firstSource, 'both-plugin', 'Both Categories Plugin', ['tools'])], 'both-next'),
      categories: ['interface', 'tools'],
    }
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog)
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(interfaceOnly)
      .mockResolvedValueOnce(both)
      .mockRejectedValueOnce(new Error('offline'))
    render(<MarketSettingsTab {...props} />)

    await screen.findByRole('button', { name: /Fixture Plugin/u })
    fireEvent.click(screen.getByRole('button', { name: 'interface' }))
    await waitFor(() => {
      expect(readMarketCatalog).toHaveBeenNthCalledWith(
        2,
        firstSource.sourceRecordId,
        '',
        'en',
        ['interface'],
        expect.any(AbortSignal),
      )
    })
    expect(await screen.findByRole('button', { name: /Interface Plugin/u })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'interface' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'tools' })).toBeTruthy()
    expect(screen.getByRole('button', { name: en.loadMore })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'tools' }))
    await waitFor(() => {
      expect(readMarketCatalog).toHaveBeenNthCalledWith(
        3,
        firstSource.sourceRecordId,
        '',
        'en',
        ['interface', 'tools'],
        expect.any(AbortSignal),
      )
    })
    expect(await screen.findByRole('button', { name: /Both Categories Plugin/u })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'interface' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'tools' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: en.loadMore })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'interface' }))
    await waitFor(() => {
      expect(readMarketCatalog).toHaveBeenNthCalledWith(
        4,
        firstSource.sourceRecordId,
        '',
        'en',
        ['tools'],
        expect.any(AbortSignal),
      )
    })
    expect(await screen.findByRole('heading', { name: en.catalogError })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Both Categories Plugin/u })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'interface' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'tools' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: en.loadMore })).toBeTruthy()
  })

  it('shows a bounded failure, retries, and aborts an unfinished read on unmount', async () => {
    vi.mocked(readMarketState)
      .mockRejectedValueOnce(new Error('private transport detail'))
      .mockResolvedValueOnce(emptyState)
    const view = render(<MarketSettingsTab {...props} />)

    expect(await screen.findByRole('heading', { name: en.catalogError })).toBeTruthy()
    expect(screen.queryByText('private transport detail')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(await screen.findByRole('heading', { name: en.emptyTitle })).toBeTruthy()
    expect(readMarketState).toHaveBeenCalledTimes(2)
    view.unmount()

    let signal: AbortSignal | undefined
    vi.mocked(readMarketState).mockImplementationOnce((nextSignal) => {
      signal = nextSignal
      return new Promise<MarketStateResponse>(() => {})
    })
    const pending = render(<MarketSettingsTab {...props} />)
    await waitFor(() => { expect(signal).toBeDefined() })
    await act(async () => { pending.unmount() })
    expect(signal?.aborted).toBe(true)
  })

  it('identifies the selected source and a bounded catalog failure reason', async () => {
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockRejectedValue({
      status: 504,
      code: 'catalog-timeout',
      message: 'private upstream URL and response detail',
    })
    render(<MarketSettingsTab {...props} />)

    expect(await screen.findByRole('heading', { name: en.catalogError })).toBeTruthy()
    expect(screen.getByText('Source: Fixture catalog. The catalog request timed out.')).toBeTruthy()
    expect(screen.queryByText(/private upstream URL/u)).toBeNull()
  })

  it('does not let reads interrupt a pending source selection and aborts it on unmount', async () => {
    const second = makeSecondSource(false)
    vi.mocked(readMarketState).mockResolvedValue({ sources: [firstSource, second], builtIns: [], desktopActions })
    vi.mocked(readMarketCatalog).mockResolvedValue(catalog)
    let signal: AbortSignal | undefined
    vi.mocked(mutateMarketSource).mockImplementation((_mutation, nextSignal) => {
      signal = nextSignal
      return new Promise(() => {})
    })
    const view = render(<MarketSettingsTab {...props} />)
    await screen.findByRole('button', { name: /Fixture Plugin/u })
    fireEvent.click(screen.getByRole('button', { name: en.sources }))
    fireEvent.click(screen.getByRole('radio', { name: en.selectSource }))
    await waitFor(() => { expect(signal).toBeDefined() })
    expect(screen.getAllByRole('radio').every(radio => (radio as HTMLButtonElement).disabled)).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en.discover }))
    expect((screen.getByRole('button', { name: en.refresh }) as HTMLButtonElement).disabled).toBe(true)
    expect(readMarketState).toHaveBeenCalledOnce()

    view.unmount()
    expect(signal?.aborted).toBe(true)
  })

  it('is the sidebar 「插件」 page: Discover / Installed / Sources, installed plugins open on the official Plugins page', async () => {
    const installed = makeInstallableItem(firstSource, 'connect', 'Connect Center', '@tokensapi/dsh-connect', '2.10.2')
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(firstSource, [installed]))
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [{
      kind: 'profile', packageName: '@tokensapi/dsh-connect', version: '2.10.2',
      enabled: true, installed: true, toggleable: true, removable: true,
    }] })
    vi.mocked(readMarketPluginNotes).mockResolvedValue({ items: [] })
    const openPackage = vi.fn()
    render(<MarketPage {...page({ t, openPackage })} />)

    // As in 0.7.x: the market's own title and views.
    expect(screen.getByRole('heading', { name: en.title })).toBeTruthy()
    expect(screen.getByRole('button', { name: en.sources })).toBeTruthy()
    expect(screen.getByRole('button', { name: en.installed })).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: /Connect Center/u }))
    fireEvent.click(await screen.findByRole('button', { name: en.managePlugin }))
    expect(openPackage).toHaveBeenCalledWith('@tokensapi/dsh-connect')
    expect(readMarketMigration).toHaveBeenCalledOnce()
  })

  it('offers to reinstall the 0.7.x plugins the catalog still carries, at the version the market answers now', async () => {
    const connect = makeInstallableItem(firstSource, 'connect', 'Connect Center', '@tokensapi/dsh-connect', '2.10.2')
    const report = makeInstallableItem(firstSource, 'report', 'Report', '@tokensapi/report', '0.3.39')
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(firstSource, [connect, report]))
    // A package the catalog no longer lists is not offered.
    vi.mocked(readMarketMigration).mockResolvedValue({ packages: [
      { packageName: '@tokensapi/dsh-connect', previousSpec: '2.9.0' },
      { packageName: '@tokensapi/report' },
      { packageName: 'retired-plugin' },
    ], handled: false })
    vi.mocked(settleMarketMigration).mockResolvedValue()
    vi.mocked(previewMarketOperation).mockImplementation(async request => {
      const packageName = request.action === 'install' && request.itemId === 'connect' ? '@tokensapi/dsh-connect' : '@tokensapi/report'
      const version = packageName === '@tokensapi/report' ? '0.3.39' : '2.10.2'
      return { action: 'install', profileName: 'desktop', packageName, version, displayName: packageName,
        expiresAt: '2026-12-10T01:00:00.000Z', previewId: `preview-${packageName}` }
    })
    vi.mocked(executeMarketOperation).mockImplementation(async previewId => ({
      action: 'install', packageName: previewId.replace('preview-', ''), version: previewId.endsWith('report') ? '0.3.39' : '2.10.2',
      application: previewId.endsWith('report') ? 'restart-required' : 'applied',
    }))
    render(<MarketPage {...page({ t, openPackage: vi.fn() })} />)

    const banner = (await screen.findByText(en.migrationTitle)).closest('[role="status"]') as HTMLElement
    expect(within(banner).getByText(/Connect Center, Report/u)).toBeTruthy()
    expect(within(banner).queryByText(/retired-plugin/u)).toBeNull()
    fireEvent.click(within(banner).getByRole('button', { name: en.migrationReinstall }))
    const dialog = await screen.findByRole('dialog', { name: en.migrationConfirmTitle })
    await waitFor(() => { expect(within(dialog).getAllByText(en.migrationReady)).toHaveLength(2) })
    expect(within(dialog).getByText('v0.3.39')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: en.migrationConfirm }))
    await waitFor(() => { expect(within(dialog).getAllByText(en.migrationDone)).toHaveLength(2) })
    expect(vi.mocked(executeMarketOperation).mock.calls.map(([previewId]) => previewId))
      .toEqual(['preview-@tokensapi/dsh-connect', 'preview-@tokensapi/report'])
    expect(settleMarketMigration).toHaveBeenCalledWith('reinstalled')
    // A plugin that applies at the next start raises the restart banner.
    expect(await screen.findByText(en.restartBannerTitle)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: en.close }))
    await waitFor(() => { expect(screen.queryByText(en.migrationTitle)).toBeNull() })
  })

  it('stops prompting once the person dismisses the reinstall, and never prompts after an earlier answer', async () => {
    const connect = makeInstallableItem(firstSource, 'connect', 'Connect Center', '@tokensapi/dsh-connect', '2.10.2')
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(firstSource, [connect]))
    vi.mocked(readMarketMigration).mockResolvedValue({ packages: [{ packageName: '@tokensapi/dsh-connect' }], handled: false })
    vi.mocked(settleMarketMigration).mockResolvedValue()
    const view = render(<MarketPage {...page({ t, openPackage: vi.fn() })} />)
    fireEvent.click(await screen.findByRole('button', { name: en.migrationDismiss }))
    await waitFor(() => { expect(screen.queryByText(en.migrationTitle)).toBeNull() })
    expect(settleMarketMigration).toHaveBeenCalledWith('dismissed')
    expect(previewMarketOperation).not.toHaveBeenCalled()
    view.unmount()

    vi.mocked(readMarketMigration).mockResolvedValue({ packages: [{ packageName: '@tokensapi/dsh-connect' }], handled: true })
    render(<MarketPage {...page({ t, openPackage: vi.fn() })} />)
    await screen.findByRole('button', { name: /Connect Center/u })
    expect(screen.queryByText(en.migrationTitle)).toBeNull()
  })
})

describe('product market update UI', () => {
  const managed = {
    kind: 'profile' as const,
    packageName: '@tokensapi/tool',
    version: '1.9.0',
    enabled: true,
    installed: true,
    toggleable: true,
    removable: true,
  }
  /** 更新检查就是带 updates 标记的那一次读取。 */
  const checks = () => vi.mocked(readMarketInstallations).mock.calls.filter(([, updates]) => updates === true).length

  it('renders local inventory while the update lookup is pending and retains it on failure', async () => {
    vi.mocked(readMarketState).mockResolvedValue(emptyState)
    let rejectUpdates!: (error: Error) => void
    // 更新检查就是带 updates 标记的那一次读取。发现页挂载也会先读一次清单给
    // 卡片的「+ / ✓」，所以按参数作答，不按调用次序排夹具。
    vi.mocked(readMarketInstallations).mockImplementation(async (_signal, updates) => {
      if (updates !== true) return { installations: [managed] }
      return await new Promise<never>((_resolve, reject) => { rejectUpdates = reject })
    })
    render(<MarketSettingsTab {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: en.installed }))
    expect(await screen.findByRole('heading', { name: managed.packageName })).toBeTruthy()
    expect(screen.queryByText(en.loadingInstallations)).toBeNull()
    expect(screen.getByRole('button', { name: en.checkingUpdates })).toBeTruthy()
    // 进入「已安装」时市场打开那次检查还在途：等它，不另起一次。
    expect(checks()).toBe(1)
    rejectUpdates(new Error('offline'))
    expect(await screen.findByText(en.updateCheckFailed)).toBeTruthy()
    expect(screen.getByRole('heading', { name: managed.packageName })).toBeTruthy()
    expect(screen.getByRole('button', { name: en.checkUpdates })).toBeTruthy()
  })

  it('shows an available version, confirms explicitly, and keeps the plugin after the update', async () => {
    vi.mocked(readMarketState).mockResolvedValue(emptyState)
    let inventory: readonly import('../src/api-types.js').MarketInstallationView[] = [
      { ...managed, updateVersion: '1.10.0', updateStatus: 'available' },
    ]
    vi.mocked(readMarketInstallations).mockImplementation(async () => ({ installations: inventory }))
    vi.mocked(previewMarketOperation).mockResolvedValue({ action: 'update', previewId: 'update-token', profileName: 'default',
      packageName: managed.packageName, displayName: managed.packageName, version: '1.10.0', updateFrom: '1.9.0', expiresAt: '2099-01-01' })
    vi.mocked(executeMarketOperation).mockImplementation(async () => {
      // 更新成功之后 Host 报的是新版本、而且已经是最新，更新按钮随之消失。
      inventory = [{ ...managed, version: '1.10.0', updateStatus: 'current' }]
      return { action: 'update', packageName: managed.packageName, version: '1.10.0', application: 'applied' }
    })
    render(<MarketSettingsTab {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: en.installed }))
    const button = await screen.findByRole('button', { name: `${en.updatePlugin}: ${managed.packageName}` })
    expect(screen.getByText(`${en.updateAvailable} → 1.10.0`)).toBeTruthy()
    expect(executeMarketOperation).not.toHaveBeenCalled()
    fireEvent.click(button)
    expect(await screen.findByRole('heading', { name: en.confirmUpdateTitle })).toBeTruthy()
    expect(previewMarketOperation).toHaveBeenCalledWith({ action: 'update', packageName: managed.packageName }, expect.any(AbortSignal))
    // The confirmation names both versions and says the old one is uninstalled first.
    expect(screen.getByText('1.9.0')).toBeTruthy()
    expect(screen.getByText(en.confirmUpdateBody)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.confirmUpdate }))
    expect(await screen.findByText(en.updateComplete)).toBeTruthy()
    expect(screen.getByRole('heading', { name: managed.packageName })).toBeTruthy()
    expect(screen.queryByRole('button', { name: `${en.updatePlugin}: ${managed.packageName}` })).toBeNull()
    expect(screen.getByText(en.upToDate)).toBeTruthy()
    // 市场打开时查一次，更新成功后再查一次。
    await waitFor(() => expect(checks()).toBe(2))
  })

  it('offers retry for a failed check and no update button for an unavailable one', async () => {
    vi.mocked(readMarketState).mockResolvedValue(emptyState)
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [
      { ...managed, updateStatus: 'failed' },
      { ...managed, packageName: '@tokensapi/other', updateStatus: 'unavailable' },
    ] })
    render(<MarketSettingsTab {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: en.installed }))
    expect(await screen.findByText(en.updateCheckFailed)).toBeTruthy()
    expect(screen.getByText(en.updateUnavailable)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Update:/u })).toBeNull()
    // 进入「已安装」不重查，用市场打开时那一次；手动「检查更新」才再查一次。
    expect(checks()).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: en.checkUpdates }))
    await waitFor(() => expect(checks()).toBe(2))
  })
})

describe('product Discover home and installed details', () => {
  const localPlugin = {
    kind: 'profile' as const,
    packageName: '@tokensapi/home-plugin',
    version: '1.0.0',
    enabled: true,
    installed: true,
    toggleable: true,
    removable: true,
  }
  const homeProps = { t, readLocale: () => 'en' } as MarketSettingsTabProps
  const installedItem = makeInstallableItem(firstSource, 'installed-card', 'Installed Card', localPlugin.packageName)
  const freshItem = makeInstallableItem(firstSource, 'fresh-card', 'Fresh Card', '@tokensapi/fresh-card')

  /** 卡片右上角的状态标记：install =「+」，installed =「✓」，update = 刷新图标，没有则 undefined。 */
  const markOf = (card: HTMLElement) => card.querySelector('.dshMarketCardMark')?.getAttribute('data-mark')
  /** 卡片自身的状态（决定已安装的略深底色）：install / installed / update，清单未到为 null。 */
  const stateOf = (card: HTMLElement) => card.getAttribute('data-state')
  /** 卡片底部标签行里的状态标签：[类名, 文字]，没有则 undefined；断言它是这一行的最后一格且只有一个。 */
  const badgeOf = (card: HTMLElement) => {
    const badges = card.querySelectorAll('.dshMarketInstallableBadge, .dshMarketInstalledBadge, .dshMarketUpdatableBadge')
    expect(badges.length).toBeLessThanOrEqual(1)
    const badge = badges[0] ?? null
    if (badge === null) return undefined
    expect(badge.parentElement?.className).toBe('dshMarketTags')
    expect(badge.parentElement?.lastElementChild).toBe(badge)
    return [badge.className, badge.textContent]
  }

  function browse() {
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(firstSource, [installedItem, freshItem]))
  }

  it.each(['en', 'zh-CN'])('opens on native Discover with one card skeleton, + / ✓ marks and no Installable tab in %s', async locale => {
    const { en, zh } = await import('../src/client/locales.js')
    const messages = locale === 'en' ? en : zh
    const translate = ((key: MarketLocaleKey) => messages[key]) as MarketSettingsTabProps['t']
    browse()
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [localPlugin] })
    render(<MarketSettingsTab {...homeProps} t={translate} readLocale={() => locale} />)
    const installed = await screen.findByRole('button', { name: /Installed Card/ })
    const fresh = screen.getByRole('button', { name: /Fresh Card/ })
    expect(screen.getByRole('button', { name: messages.discover }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('button', { name: messages.installable })).toBeNull()
    expect(installed.className).toBe('dshMarketCard')
    expect(installed.parentElement?.className).toBe('dshMarketGrid')
    expect(markOf(installed)).toBe('installed')
    expect(markOf(fresh)).toBe('install')
    // Same upstream card for both: same class and attributes; only data-state differs, not disabled.
    expect([...installed.attributes].map(attribute => attribute.name)).toEqual([...fresh.attributes].map(attribute => attribute.name))
    expect(stateOf(installed)).toBe('installed')
    expect(stateOf(fresh)).toBe('install')
    // The state is also spelled out as the last upstream Pill on the card's bottom tag row.
    expect(badgeOf(installed)).toEqual(['dshMarketInstalledBadge', messages.installed])
    expect(badgeOf(fresh)).toEqual(['dshMarketInstallableBadge', messages.installable])
    expect(installed.hasAttribute('disabled')).toBe(false)
    // The marks are drawn inside the card button: no extra control on the page.
    expect(installed.querySelector('.dshMarketCardMark')?.getAttribute('aria-hidden')).toBe('true')
    expect(within(installed).queryAllByRole('button')).toHaveLength(0)
    expect(screen.getByRole('textbox')).toBeTruthy()
    expect(readMarketInstallable).not.toHaveBeenCalled()
    // Discover also runs the existing update check so a newer version shows on the card;
    // a plugin without one stays ✓.
    expect(readMarketInstallations).toHaveBeenCalledWith(expect.any(AbortSignal), true)
    expect(markOf(installed)).toBe('installed')
  })

  it.each(['en', 'zh-CN'])('marks an installed plugin with a newer version as updatable on Discover (%s)', async locale => {
    const { en, zh } = await import('../src/client/locales.js')
    const messages = locale === 'en' ? en : zh
    const translate = ((key: MarketLocaleKey) => messages[key]) as MarketSettingsTabProps['t']
    browse()
    const current = { ...localPlugin, packageName: freshItem.package!.name }
    let resolveUpdates!: () => void
    const checked = new Promise<void>(resolve => { resolveUpdates = resolve })
    vi.mocked(readMarketInstallations).mockImplementation(async (_signal, updates) => {
      if (!updates) return { installations: [localPlugin, current] }
      await checked
      return { installations: [
        { ...localPlugin, updateStatus: 'available' as const, updateVersion: '1.1.0' },
        { ...current, updateStatus: 'current' as const, updateVersion: '1.0.0' },
      ] }
    })
    render(<MarketSettingsTab {...homeProps} t={translate} readLocale={() => locale} />)
    const outdated = await screen.findByRole('button', { name: /Installed Card/ })
    const latest = screen.getByRole('button', { name: /Fresh Card/ })
    // The local inventory paints ✓ first; the version check never holds the cards back.
    await waitFor(() => expect(markOf(outdated)).toBe('installed'))
    await act(async () => { resolveUpdates() })
    await waitFor(() => expect(markOf(outdated)).toBe('update'))
    expect(stateOf(outdated)).toBe('update')
    expect(badgeOf(outdated)).toEqual(['dshMarketUpdatableBadge', messages.updateAvailable])
    expect(outdated.querySelector('.dshMarketCardMark')?.getAttribute('aria-hidden')).toBe('true')
    expect(within(outdated).queryAllByRole('button')).toHaveLength(0)
    // Up to date stays the plain installed state.
    expect(markOf(latest)).toBe('installed')
    expect(stateOf(latest)).toBe('installed')
    expect(badgeOf(latest)).toEqual(['dshMarketInstalledBadge', messages.installed])
    // The mark only opens the same details; the update itself still needs its confirmation.
    fireEvent.click(outdated)
    const details = await screen.findByRole('dialog', { name: installedItem.displayName })
    expect(await within(details).findByRole('button', { name: `${messages.updatePlugin}: ${localPlugin.packageName}` })).toBeTruthy()
    expect(previewMarketOperation).not.toHaveBeenCalled()
    expect(executeMarketOperation).not.toHaveBeenCalled()
  })

  it('shows Discover cards without marks while local inventory is pending, then marks them', async () => {
    browse()
    let resolveInventory!: (value: { installations: [typeof localPlugin] }) => void
    // The local read is held; the update check that follows it reports nothing new.
    vi.mocked(readMarketInstallations).mockImplementation((_signal, updates) => updates
      ? Promise.resolve({ installations: [localPlugin] })
      : new Promise(resolve => { resolveInventory = resolve }))
    render(<MarketSettingsTab {...homeProps} />)
    const installed = await screen.findByRole('button', { name: /Installed Card/ })
    expect(markOf(installed)).toBeUndefined()
    expect(stateOf(installed)).toBeNull()
    expect(badgeOf(installed)).toBeUndefined()
    expect(markOf(screen.getByRole('button', { name: /Fresh Card/ }))).toBeUndefined()
    expect(badgeOf(screen.getByRole('button', { name: /Fresh Card/ }))).toBeUndefined()
    await act(async () => { resolveInventory({ installations: [localPlugin] }) })
    expect(markOf(installed)).toBe('installed')
    expect(stateOf(installed)).toBe('installed')
    expect(badgeOf(installed)).toEqual(['dshMarketInstalledBadge', en.installed])
  })

  it('keeps the native install confirmation and turns + into ✓ after success', async () => {
    browse()
    let inventory: readonly import('../src/api-types.js').MarketInstallationView[] = []
    const installed = { ...localPlugin, packageName: freshItem.package!.name }
    vi.mocked(readMarketInstallations).mockImplementation(async () => ({ installations: inventory }))
    vi.mocked(previewMarketOperation).mockResolvedValue({
      action: 'install', previewId: 'discover-install', ...makeOperationTarget({ packageName: installed.packageName }), expiresAt: '2099-01-01',
    })
    vi.mocked(executeMarketOperation).mockImplementation(async () => {
      inventory = [installed]
      return { action: 'install', packageName: installed.packageName, version: '2.3.4', application: 'applied' }
    })
    render(<MarketSettingsTab {...homeProps} />)
    const card = await screen.findByRole('button', { name: /Fresh Card/ })
    fireEvent.click(card)
    const confirmation = await screen.findByRole('dialog', { name: en.confirmInstallTitle })
    expect(confirmation.classList.contains('dshMarketWideModal')).toBe(true)
    expect(previewMarketOperation).toHaveBeenCalledWith({ action: 'install', sourceRecordId: firstSource.sourceRecordId, itemId: freshItem.id }, expect.any(AbortSignal))
    expect(executeMarketOperation).not.toHaveBeenCalled()
    fireEvent.click(within(confirmation).getByRole('button', { name: en.confirmInstall }))
    expect(await screen.findByText(en.installComplete)).toBeTruthy()
    await waitFor(() => expect(markOf(card)).toBe('installed'))
    expect(badgeOf(card)).toEqual(['dshMarketInstalledBadge', en.installed])
    fireEvent.click(card)
    const details = await screen.findByRole('dialog', { name: freshItem.displayName })
    expect(await within(details).findByRole('heading', { name: installed.packageName })).toBeTruthy()
    expect(within(details).queryByRole('button', { name: en.confirmInstall })).toBeNull()
    expect(previewMarketOperation).toHaveBeenCalledTimes(1)
    expect(executeMarketOperation).toHaveBeenCalledWith('discover-install', expect.any(AbortSignal))
  })

  it.each(['en', 'zh-CN'])('shows live versions and uses the existing update confirmation in Discover details (%s)', async locale => {
    const { en, zh } = await import('../src/client/locales.js')
    const messages = locale === 'en' ? en : zh
    const translate = ((key: MarketLocaleKey) => messages[key]) as MarketSettingsTabProps['t']
    browse()
    let updated = false
    vi.mocked(readMarketInstallations).mockImplementation(async (_signal, updates) => ({ installations: [{
      ...localPlugin, version: updated ? '1.1.0' : '1.0.0',
      ...(updates ? { updateStatus: updated ? 'current' as const : 'available' as const, updateVersion: '1.1.0' } : {}),
    }] }))
    vi.mocked(previewMarketOperation).mockResolvedValue({
      action: 'update', previewId: 'discover-update', ...makeOperationTarget({ packageName: localPlugin.packageName, version: '1.1.0' }), updateFrom: '1.0.0', expiresAt: '2099-01-01',
    })
    vi.mocked(executeMarketOperation).mockImplementation(async () => {
      updated = true
      return { action: 'update', packageName: localPlugin.packageName, version: '1.1.0', application: 'applied' }
    })
    render(<MarketSettingsTab {...homeProps} t={translate} readLocale={() => locale} />)
    const card = await screen.findByRole('button', { name: /Installed Card/ })
    await waitFor(() => expect(markOf(card)).toBe('update'))
    fireEvent.click(card)
    const details = await screen.findByRole('dialog', { name: installedItem.displayName })
    const update = await within(details).findByRole('button', { name: `${messages.updatePlugin}: ${localPlugin.packageName}` })
    expect(within(details).getByText(`${messages.pluginVersion}: 1.0.0`)).toBeTruthy()
    expect(within(details).getByText(`${messages.updateAvailable} → 1.1.0`)).toBeTruthy()
    expect(within(details).queryByRole('button', { name: messages.checkUpdates })).toBeNull()
    expect(within(details).queryByRole('button', { name: messages.retry })).toBeNull()
    expect(readMarketInstallations).toHaveBeenCalledWith(expect.any(AbortSignal), true)
    expect(within(details).queryByRole('button', { name: messages.confirmInstall })).toBeNull()
    expect(previewMarketOperation).not.toHaveBeenCalled()
    fireEvent.click(update)
    const confirmation = await screen.findByRole('dialog', { name: messages.confirmUpdateTitle })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    // The copy states the two steps and that configuration survives them.
    expect(within(confirmation).getByText(messages.confirmUpdateBody)).toBeTruthy()
    expect(previewMarketOperation).toHaveBeenCalledWith({ action: 'update', packageName: localPlugin.packageName }, expect.any(AbortSignal))
    expect(executeMarketOperation).not.toHaveBeenCalled()
    fireEvent.click(within(confirmation).getByRole('button', { name: messages.cancel }))
    const returned = await screen.findByRole('dialog', { name: installedItem.displayName })
    fireEvent.click(within(returned).getByRole('button', { name: `${messages.updatePlugin}: ${localPlugin.packageName}` }))
    const confirmed = await screen.findByRole('dialog', { name: messages.confirmUpdateTitle })
    fireEvent.click(within(confirmed).getByRole('button', { name: messages.confirmUpdate }))
    expect(await screen.findByText(messages.updateComplete)).toBeTruthy()
    fireEvent.click(card)
    const current = await screen.findByRole('dialog', { name: installedItem.displayName })
    expect(await within(current).findByText(messages.upToDate)).toBeTruthy()
    expect(within(current).queryByRole('button', { name: messages.checkUpdates })).toBeNull()
    expect(within(current).queryByRole('button', { name: messages.retry })).toBeNull()
    expect(within(current).getByText(`${messages.pluginVersion}: 1.1.0`)).toBeTruthy()
    expect(within(current).queryByRole('button', { name: `${messages.updatePlugin}: ${localPlugin.packageName}` })).toBeNull()
    expect(executeMarketOperation).toHaveBeenCalledWith('discover-update', expect.any(AbortSignal))
    expect(markOf(card)).toBe('installed')
  })

  it('renders the local receipt while updates are pending, then offers retry after an update read fails', async () => {
    browse()
    let rejectUpdates!: (cause: Error) => void
    vi.mocked(readMarketInstallations).mockImplementation(async (_signal, updates) => updates
      ? await new Promise<{ installations: readonly typeof localPlugin[] }>((_resolve, reject) => { rejectUpdates = reject })
      : { installations: [localPlugin] })
    render(<MarketSettingsTab {...homeProps} />)
    fireEvent.click(await screen.findByRole('button', { name: /Installed Card/ }))
    const details = await screen.findByRole('dialog', { name: installedItem.displayName })
    expect(await within(details).findByRole('heading', { name: localPlugin.packageName })).toBeTruthy()
    await waitFor(() => expect(rejectUpdates).toBeDefined())
    await act(async () => { rejectUpdates(new Error('updates offline')) })
    expect(await within(details).findByText(en.updateCheckFailed)).toBeTruthy()
    expect(within(details).getByRole('button', { name: `${en.uninstall}: ${localPlugin.packageName}` })).toBeTruthy()
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [{ ...localPlugin, updateVersion: '1.1.0', updateStatus: 'available' }] })
    fireEvent.click(within(details).getByRole('button', { name: en.retry }))
    expect(await within(details).findByRole('button', { name: `${en.updatePlugin}: ${localPlugin.packageName}` })).toBeTruthy()
    expect(within(details).queryByText(en.updateCheckFailed)).toBeNull()
  })

  it('keeps update authorization errors in the details and executes nothing', async () => {
    browse()
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [{ ...localPlugin, updateVersion: '1.1.0', updateStatus: 'available' }] })
    vi.mocked(previewMarketOperation).mockRejectedValue(new Error('Plugin is no longer authorized'))
    render(<MarketSettingsTab {...homeProps} />)
    fireEvent.click(await screen.findByRole('button', { name: /Installed Card/ }))
    const details = await screen.findByRole('dialog', { name: installedItem.displayName })
    fireEvent.click(await within(details).findByRole('button', { name: `${en.updatePlugin}: ${localPlugin.packageName}` }))
    expect(await within(details).findByText('Plugin is no longer authorized')).toBeTruthy()
    expect(executeMarketOperation).not.toHaveBeenCalled()
    expect(within(details).getByRole('button', { name: `${en.uninstall}: ${localPlugin.packageName}` })).toBeTruthy()
  })

  it('retries a failed update status returned by Host without a transport error', async () => {
    browse()
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [{ ...localPlugin, updateStatus: 'failed' }] })
    render(<MarketSettingsTab {...homeProps} />)
    fireEvent.click(await screen.findByRole('button', { name: /Installed Card/ }))
    const details = await screen.findByRole('dialog', { name: installedItem.displayName })
    expect(await within(details).findByText(en.updateCheckFailed)).toBeTruthy()
    expect(within(details).queryByRole('button', { name: en.checkUpdates })).toBeNull()
    const retry = await within(details).findByRole('button', { name: en.retry })
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [{ ...localPlugin, updateStatus: 'available', updateVersion: '1.1.0' }] })
    fireEvent.click(retry)
    expect(await within(details).findByRole('button', { name: `${en.updatePlugin}: ${localPlugin.packageName}` })).toBeTruthy()
    expect(within(details).getByText(`${en.updateAvailable} → 1.1.0`)).toBeTruthy()
    expect(within(details).queryByRole('button', { name: en.retry })).toBeNull()
  })

  it('keeps failed updates in the confirmation and returns to details on cancel', async () => {
    browse()
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [{ ...localPlugin, updateVersion: '1.1.0', updateStatus: 'available' }] })
    vi.mocked(previewMarketOperation).mockResolvedValue({ action: 'update', previewId: 'failed-update', ...makeOperationTarget({ packageName: localPlugin.packageName }), expiresAt: '2099-01-01' })
    vi.mocked(executeMarketOperation).mockRejectedValue(new Error('Update failed'))
    render(<MarketSettingsTab {...homeProps} />)
    fireEvent.click(await screen.findByRole('button', { name: /Installed Card/ }))
    const details = await screen.findByRole('dialog', { name: installedItem.displayName })
    fireEvent.click(await within(details).findByRole('button', { name: `${en.updatePlugin}: ${localPlugin.packageName}` }))
    const confirmation = await screen.findByRole('dialog', { name: en.confirmUpdateTitle })
    fireEvent.click(within(confirmation).getByRole('button', { name: en.confirmUpdate }))
    expect(await within(confirmation).findByText('Update failed')).toBeTruthy()
    fireEvent.click(within(confirmation).getByRole('button', { name: en.cancel }))
    expect(await screen.findByRole('dialog', { name: installedItem.displayName })).toBeTruthy()
    // The update failed, so the card still offers it.
    expect(markOf(await screen.findByRole('button', { name: /Installed Card/ }))).toBe('update')
  })

  it('uses native uninstall confirmation from Discover details and turns ✓ back into +', async () => {
    browse()
    let inventory: readonly typeof localPlugin[] = [localPlugin]
    vi.mocked(readMarketInstallations).mockImplementation(async () => ({ installations: inventory }))
    vi.mocked(previewMarketOperation).mockResolvedValue({ action: 'uninstall', previewId: 'discover-uninstall', ...makeOperationTarget({ packageName: localPlugin.packageName }), expiresAt: '2099-01-01' })
    vi.mocked(executeMarketOperation).mockImplementation(async () => {
      inventory = []
      return { action: 'uninstall', packageName: localPlugin.packageName, application: 'applied' }
    })
    render(<MarketSettingsTab {...homeProps} />)
    const card = await screen.findByRole('button', { name: /Installed Card/ })
    fireEvent.click(card)
    const details = await screen.findByRole('dialog', { name: installedItem.displayName })
    fireEvent.click(await within(details).findByRole('button', { name: `${en.uninstall}: ${localPlugin.packageName}` }))
    const confirmation = await screen.findByRole('dialog', { name: en.confirmUninstallTitle })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    fireEvent.click(within(confirmation).getByRole('button', { name: en.confirmUninstall }))
    expect(await screen.findByText(en.uninstallComplete)).toBeTruthy()
    await waitFor(() => expect(markOf(card)).toBe('install'))
    expect(stateOf(card)).toBe('install')
    expect(badgeOf(card)).toEqual(['dshMarketInstallableBadge', en.installable])
    expect(previewMarketOperation).toHaveBeenCalledWith({ action: 'uninstall', packageName: localPlugin.packageName }, expect.any(AbortSignal))
  })

  it('does not give read-only components update, uninstall or install actions', async () => {
    browse()
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [{
      ...localPlugin, toggleable: false, removable: false, updateStatus: 'available', updateVersion: '2.0.0',
    }] })
    render(<MarketSettingsTab {...homeProps} />)
    const readOnly = await screen.findByRole('button', { name: /Installed Card/ })
    // A built-in component is installed but cannot be removed: installed tint, but no + and no ✓.
    await waitFor(() => expect(markOf(screen.getByRole('button', { name: /Fresh Card/ }))).toBe('install'))
    expect(markOf(readOnly)).toBeUndefined()
    expect(badgeOf(readOnly)).toBeUndefined()
    expect(stateOf(readOnly)).toBe('installed')
    fireEvent.click(readOnly)
    const details = await screen.findByRole('dialog', { name: installedItem.displayName })
    expect(await within(details).findByRole('heading', { name: localPlugin.packageName })).toBeTruthy()
    expect(within(details).getByText(en.immutablePlugin)).toBeTruthy()
    expect(within(details).queryByRole('switch')).toBeNull()
    expect(within(details).queryByRole('button', { name: `${en.uninstall}: ${localPlugin.packageName}` })).toBeNull()
    expect(within(details).queryByRole('button', { name: en.confirmInstall })).toBeNull()
    expect(previewMarketOperation).not.toHaveBeenCalled()
    // A bundle the market cannot remove is never offered an update, not even from a stray
    // `available`: no card mark (asserted above) and no update action in its details.
    expect(within(details).queryByRole('button', { name: `${en.updatePlugin}: ${localPlugin.packageName}` })).toBeNull()
    fireEvent.click(within(details).getByRole('button', { name: en.close }))
    fireEvent.click(screen.getByRole('button', { name: en.installed }))
    expect(await screen.findByRole('heading', { name: localPlugin.packageName })).toBeTruthy()
  })

  it('opens the same dialog from a mark as from its card and runs nothing by itself', async () => {
    browse()
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [localPlugin] })
    vi.mocked(previewMarketOperation).mockResolvedValue({
      action: 'install', previewId: 'mark-install', ...makeOperationTarget({ packageName: freshItem.package!.name }), expiresAt: '2099-01-01',
    })
    render(<MarketSettingsTab {...homeProps} />)
    const installed = await screen.findByRole('button', { name: /Installed Card/ })
    await waitFor(() => expect(markOf(installed)).toBe('installed'))
    fireEvent.click(installed.querySelector('.dshMarketCardMark')!)
    const details = await screen.findByRole('dialog', { name: installedItem.displayName })
    expect(await within(details).findByRole('heading', { name: localPlugin.packageName })).toBeTruthy()
    expect(previewMarketOperation).not.toHaveBeenCalled()
    fireEvent.click(within(details).getByRole('button', { name: en.close }))
    fireEvent.click(screen.getByRole('button', { name: /Fresh Card/ }).querySelector('.dshMarketCardMark')!)
    // The native confirmation with its warnings still stands between + and an install.
    expect(await screen.findByRole('dialog', { name: en.confirmInstallTitle })).toBeTruthy()
    expect(executeMarketOperation).not.toHaveBeenCalled()
  })

  it.each([500, 503])('keeps Discover available and retries a bounded inventory failure (%s)', async status => {
    browse()
    vi.mocked(readMarketInstallations).mockRejectedValueOnce(Object.assign(new Error('private transport'), { status }))
      .mockResolvedValue({ installations: [localPlugin] })
    render(<MarketSettingsTab {...homeProps} />)
    const card = await screen.findByRole('button', { name: /Installed Card/ })
    const message = status === 503 ? en.desktopUnavailable : en.installationsError
    expect(await screen.findByText(message)).toBeTruthy()
    expect(screen.queryByText('private transport')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await waitFor(() => expect(markOf(card)).toBe('installed'))
    expect(screen.queryByText(message)).toBeNull()
  })

  it('fails closed in details when local inventory is unavailable and allows a retry', async () => {
    browse()
    vi.mocked(readMarketInstallations).mockRejectedValue(new Error('inventory offline'))
    render(<MarketSettingsTab {...homeProps} />)
    fireEvent.click(await screen.findByRole('button', { name: /Fresh Card/ }))
    const details = await screen.findByRole('dialog', { name: freshItem.displayName })
    expect(await within(details).findByText(en.installationsError)).toBeTruthy()
    expect(previewMarketOperation).not.toHaveBeenCalled()
    expect(within(details).queryByRole('button', { name: en.confirmInstall })).toBeNull()
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [] })
    vi.mocked(previewMarketOperation).mockResolvedValue({ action: 'install', previewId: 'retry-install', ...makeOperationTarget(), expiresAt: '2099-01-01' })
    fireEvent.click(within(details).getByRole('button', { name: en.retry }))
    expect(await screen.findByRole('dialog', { name: en.confirmInstallTitle })).toBeTruthy()
  })

  it('checks for updates once per opening and again only after a refresh or a successful change', async () => {
    browse()
    const fresh = { ...localPlugin, packageName: freshItem.package!.name }
    let inventory: readonly typeof localPlugin[] = [localPlugin]
    vi.mocked(readMarketInstallations).mockImplementation(async (_signal, updates) => ({ installations: inventory.map(item =>
      updates ? { ...item, updateStatus: 'current' as const, updateVersion: item.version } : item) }))
    vi.mocked(previewMarketOperation).mockResolvedValue({
      action: 'install', previewId: 'count-install', ...makeOperationTarget({ packageName: fresh.packageName }), expiresAt: '2099-01-01',
    })
    vi.mocked(executeMarketOperation).mockImplementation(async () => {
      inventory = [localPlugin, fresh]
      return { action: 'install', packageName: fresh.packageName, version: '1.0.0', application: 'applied' }
    })
    /** 更新检查就是带 updates 标记的那一次读取。 */
    const checks = () => vi.mocked(readMarketInstallations).mock.calls.filter(([, updates]) => updates === true).length
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    const { unmount } = render(<MarketSettingsTab {...homeProps} />)
    const card = await screen.findByRole('button', { name: /Installed Card/ })
    // Opening the market: one check.
    await waitFor(() => expect(checks()).toBe(1))
    await settle()
    // Opening details: none; the details reuse the stored result.
    fireEvent.click(card)
    const details = await screen.findByRole('dialog', { name: installedItem.displayName })
    expect(await within(details).findByText(en.upToDate)).toBeTruthy()
    await settle()
    expect(checks()).toBe(1)
    fireEvent.click(within(details).getByRole('button', { name: en.close }))
    // Installed, then back to Discover: none.
    fireEvent.click(screen.getByRole('button', { name: en.installed }))
    expect(await screen.findByRole('heading', { name: localPlugin.packageName })).toBeTruthy()
    expect(screen.getByText(en.upToDate)).toBeTruthy()
    expect(screen.getByRole('button', { name: en.checkUpdates })).toBeTruthy()
    await settle()
    expect(checks()).toBe(1)
    // A manual check: +1.
    fireEvent.click(screen.getByRole('button', { name: en.checkUpdates }))
    await waitFor(() => expect(checks()).toBe(2))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: en.discover }))
    await waitFor(() => expect(markOf(screen.getByRole('button', { name: /Installed Card/ }))).toBe('installed'))
    await settle()
    expect(checks()).toBe(2)
    // A successful install: +1.
    fireEvent.click(screen.getByRole('button', { name: /Fresh Card/ }))
    const confirmation = await screen.findByRole('dialog', { name: en.confirmInstallTitle })
    fireEvent.click(within(confirmation).getByRole('button', { name: en.confirmInstall }))
    expect(await screen.findByText(en.installComplete)).toBeTruthy()
    await waitFor(() => expect(checks()).toBe(3))
    await settle()
    expect(checks()).toBe(3)
    // Closing and reopening the market: one more.
    unmount()
    render(<MarketSettingsTab {...homeProps} />)
    await screen.findByRole('button', { name: /Installed Card/ })
    await waitFor(() => expect(checks()).toBe(4))
    await settle()
    expect(checks()).toBe(4)
  })

  it('checks for updates again after the Discover refresh and flips the card to updatable', async () => {
    browse()
    let latest = localPlugin.version
    vi.mocked(readMarketInstallations).mockImplementation(async (_signal, updates) => ({ installations: [updates
      ? { ...localPlugin, updateVersion: latest, updateStatus: latest === localPlugin.version ? 'current' as const : 'available' as const }
      : localPlugin] }))
    const checks = () => vi.mocked(readMarketInstallations).mock.calls.filter(([, updates]) => updates === true).length
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    const card = () => screen.getByRole('button', { name: /Installed Card/ })
    render(<MarketSettingsTab {...homeProps} />)
    await screen.findByRole('button', { name: /Installed Card/ })
    await waitFor(() => expect(checks()).toBe(1))
    await settle()
    expect(markOf(card())).toBe('installed')
    // A newer version is released while the market stays open.
    latest = '1.1.0'
    await waitFor(() => expect(screen.getByRole('button', { name: en.refresh }).hasAttribute('disabled')).toBe(false))
    const catalogReads = vi.mocked(readMarketCatalog).mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    await waitFor(() => expect(checks()).toBe(2))
    // The forced catalog read comes first; the same update check follows it.
    const forced = vi.mocked(readMarketCatalog).mock.calls.findIndex((call, index) => index >= catalogReads && call[5] === true)
    expect(forced).toBeGreaterThanOrEqual(0)
    const checkOrder = vi.mocked(readMarketInstallations).mock.invocationCallOrder.at(-1)!
    expect(vi.mocked(readMarketCatalog).mock.invocationCallOrder[forced]).toBeLessThan(checkOrder)
    await waitFor(() => expect(markOf(card())).toBe('update'))
    expect(stateOf(card())).toBe('update')
    expect(badgeOf(card())).toEqual(['dshMarketUpdatableBadge', en.updateAvailable])
    await settle()
    expect(checks()).toBe(2)
  })

  it('retries a failed update check from the Discover refresh', async () => {
    browse()
    let offline = true
    vi.mocked(readMarketInstallations).mockImplementation(async (_signal, updates) => {
      if (updates && offline) throw new Error('updates offline')
      return { installations: [updates ? { ...localPlugin, updateStatus: 'available' as const, updateVersion: '1.1.0' } : localPlugin] }
    })
    render(<MarketSettingsTab {...homeProps} />)
    await screen.findByRole('button', { name: /Installed Card/ })
    expect(await screen.findByText(en.updateCheckFailed)).toBeTruthy()
    expect(markOf(screen.getByRole('button', { name: /Installed Card/ }))).toBe('installed')
    offline = false
    await waitFor(() => expect(screen.getByRole('button', { name: en.refresh }).hasAttribute('disabled')).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    await waitFor(() => expect(markOf(screen.getByRole('button', { name: /Installed Card/ }))).toBe('update'))
    expect(screen.queryByText(en.updateCheckFailed)).toBeNull()
  })

  it('keeps the checked marks across Installed and Discover and keeps local management usable offline', async () => {
    browse()
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [localPlugin] })
    render(<MarketSettingsTab {...homeProps} />)
    const card = await screen.findByRole('button', { name: /Installed Card/ })
    await waitFor(() => expect(markOf(card)).toBe('installed'))
    await waitFor(() => expect(readMarketInstallations).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('button', { name: en.installed }))
    expect(await screen.findByRole('heading', { name: localPlugin.packageName })).toBeTruthy()
    // Switching views reuses this opening's inventory instead of reading it again.
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [] })
    fireEvent.click(screen.getByRole('button', { name: en.discover }))
    expect(markOf(screen.getByRole('button', { name: /Installed Card/ }))).toBe('installed')
    vi.mocked(readMarketState).mockRejectedValue(new Error('market offline'))
    fireEvent.click(screen.getByRole('button', { name: en.installed }))
    const receipt = (await screen.findByRole('heading', { name: localPlugin.packageName })).closest('article')!
    expect(receipt.className).toBe('dshMarketReceipt')
    expect(receipt.parentElement?.className).toBe('dshMarketReceipts')
    expect(within(receipt).getByRole('button', { name: `${en.uninstall}: ${localPlugin.packageName}` })).toBeTruthy()
  })

  it('shows the native empty Discover state and the empty Installed state separately', async () => {
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(firstSource, []))
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [] })
    const openSettings = vi.fn()
    render(<MarketSurface {...homeProps} onOpenPluginSettings={openSettings} />)
    expect(await screen.findByRole('heading', { name: en.noResults })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: en.noInstalled })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.installed }))
    expect(await screen.findByRole('heading', { name: en.noInstalled })).toBeTruthy()
    expect(screen.getByText(en.noInstalledBody)).toBeTruthy()
    expect(screen.getByRole('button', { name: en.checkUpdates })).toHaveProperty('disabled', true)
    expect(readMarketInstallations).not.toHaveBeenCalledWith(expect.any(AbortSignal), true)
    fireEvent.click(screen.getByRole('button', { name: en.builtinPluginSettings }))
    expect(openSettings).toHaveBeenCalledOnce()
  })

  it('retains the local Installed list when catalog and update checks fail', async () => {
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockRejectedValue(new Error('catalog offline'))
    vi.mocked(readMarketInstallations).mockImplementation(async (_signal, updates) => {
      if (updates) throw new Error('updates offline')
      return { installations: [localPlugin] }
    })
    render(<MarketSettingsTab {...homeProps} />)
    expect(await screen.findByRole('heading', { name: en.catalogError })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.installed }))
    expect(await screen.findByRole('heading', { name: localPlugin.packageName })).toBeTruthy()
    expect(await screen.findByText(en.updateCheckFailed)).toBeTruthy()
  })
})

describe('product market restart prompt', () => {
  const managed = {
    kind: 'profile' as const,
    packageName: '@tokensapi/dsh-connect',
    version: '2.9.6',
    enabled: true,
    installed: true,
    toggleable: true,
    removable: true,
  }
  const preview = {
    action: 'update' as const,
    previewId: 'restart-token',
    profileName: 'default',
    packageName: managed.packageName,
    displayName: managed.packageName,
    version: '2.9.7',
    updateFrom: managed.version,
    expiresAt: '2099-01-01',
  }

  const restartBanner = async (): Promise<HTMLElement> => {
    const title = await screen.findByText(en.restartBannerTitle)
    const banner = title.closest('.dshMarketRestartBanner')
    expect(banner).not.toBeNull()
    return banner as HTMLElement
  }

  async function update(
    application: 'applied' | 'restart-required',
    restartReason?: import('../src/api-types.js').MarketRestartReason,
  ) {
    vi.mocked(readMarketState).mockResolvedValue(emptyState)
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [
      { ...managed, updateVersion: '2.9.7', updateStatus: 'available' as const },
    ] })
    vi.mocked(previewMarketOperation).mockResolvedValue(preview)
    vi.mocked(executeMarketOperation).mockResolvedValue({
      action: 'update', packageName: managed.packageName, version: '2.9.7', application,
      ...(restartReason === undefined ? {} : { restartReason }),
    })
    render(<MarketSettingsTab {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: en.installed }))
    fireEvent.click(await screen.findByRole('button', { name: `${en.updatePlugin}: ${managed.packageName}` }))
    fireEvent.click(await screen.findByRole('button', { name: en.confirmUpdate }))
    expect(await screen.findByText(new RegExp(en.updateComplete, 'u'))).toBeTruthy()
  }

  it('names the plugin and offers a restart when the Host could not hot-swap its dependencies', async () => {
    // 这正是连接中心 2.9.6 → 2.9.7 的真机形态：插件自己的模块换了，undici 没换。
    await update('restart-required', 'module-comparison')
    const banner = await restartBanner()
    expect(within(banner).getByText(en.restartBannerShared)).toBeTruthy()
    expect(within(banner).getByText(new RegExp(managed.packageName, 'u'))).toBeTruthy()
    fireEvent.click(within(banner).getByRole('button', { name: en.restartNow }))
    await waitFor(() => expect(requestMarketRestart).toHaveBeenCalledWith(expect.any(AbortSignal)))
  })

  it('says only that the change is saved when the Host gave no reason', async () => {
    await update('restart-required')
    const banner = await restartBanner()
    expect(within(banner).getByText(en.restartBannerGeneric)).toBeTruthy()
    expect(within(banner).queryByText(en.restartBannerShared)).toBeNull()
  })

  it('stays silent when the official manager applied the change live', async () => {
    await update('applied')
    expect(screen.queryByText(en.restartBannerTitle)).toBeNull()
    expect(requestMarketRestart).not.toHaveBeenCalled()
  })

  it('shows what an earlier change left pending as soon as the surface mounts again', async () => {
    // 换标签页重新挂载：待重启由宿主的状态端点报，渲染层不自己记。
    vi.mocked(readMarketState).mockResolvedValue({
      ...emptyState,
      pendingRestarts: [{ packageName: managed.packageName, reason: 'module-comparison' }],
    })
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [] })
    render(<MarketSettingsTab {...props} />)
    const banner = await restartBanner()
    expect(within(banner).getByText(en.restartBannerShared)).toBeTruthy()
    expect(within(banner).getByText(new RegExp(managed.packageName, 'u'))).toBeTruthy()
  })

  it('hides the button where the Host cannot restart, and still says a restart is needed', async () => {
    vi.mocked(readMarketState).mockResolvedValue({
      sources: [],
      builtIns: [],
      desktopActions: { openTerminal: false },
      pendingRestarts: [{ packageName: managed.packageName }],
    })
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [] })
    render(<MarketSettingsTab {...props} />)
    const banner = await restartBanner()
    expect(within(banner).getByText(en.restartBannerGeneric)).toBeTruthy()
    expect(within(banner).queryByRole('button', { name: en.restartNow })).toBeNull()
  })
})

describe('product plugin docs links', () => {
  const docsItem = makeInstallableItem(firstSource, 'docs-card', 'Docs Card', '@tokensapi/docs-card')
  const docsProps = { t, readLocale: () => 'en' } as MarketSettingsTabProps
  function browseDocs() {
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(firstSource, [docsItem]))
  }

  it('opens a card\'s plugin docs signed in, without opening the card', async () => {
    browseDocs()
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    vi.mocked(openMarketDocsLink).mockResolvedValue({ url: 'https://market.tokensapi.ai/docs?code=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa#/docs-card' })
    render(<MarketSettingsTab {...docsProps} />)
    const card = await screen.findByRole('button', { name: /Docs Card/u })
    fireEvent.click(within(card).getByText(`${en.docsLabel}: TokensCowork`))
    await waitFor(() => expect(open).toHaveBeenCalledWith('https://market.tokensapi.ai/docs?code=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa#/docs-card', '_blank', 'noopener,noreferrer'))
    expect(openMarketDocsLink).toHaveBeenCalledWith('docs-card')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens the docs overview from the source link and never an address off the docs center', async () => {
    browseDocs()
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    vi.mocked(openMarketDocsLink).mockResolvedValue({ url: 'https://evil.example/docs' })
    render(<MarketSettingsTab {...docsProps} />)
    await screen.findByRole('button', { name: /Docs Card/u })
    fireEvent.click(screen.getByRole('link', { name: `${en.currentDocs}: TokensCowork` }))
    await waitFor(() => expect(open).toHaveBeenCalledWith('https://market.tokensapi.ai/docs#/', '_blank', 'noopener,noreferrer'))
    expect(openMarketDocsLink).toHaveBeenCalledWith(undefined)
  })

  it('still opens the docs center when no sign-in code can be had', async () => {
    browseDocs()
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    vi.mocked(openMarketDocsLink).mockRejectedValue(new Error('offline'))
    render(<MarketSettingsTab {...docsProps} />)
    const card = await screen.findByRole('button', { name: /Docs Card/u })
    fireEvent.click(within(card).getByText(`${en.docsLabel}: TokensCowork`))
    await waitFor(() => expect(open).toHaveBeenCalledWith('https://market.tokensapi.ai/docs#/docs-card', '_blank', 'noopener,noreferrer'))
  })
})

describe('product plugin release notes', () => {
  const managed = {
    kind: 'profile' as const,
    packageName: '@tokensapi/notes-card',
    version: '1.9.0',
    enabled: true,
    installed: true,
    toggleable: true,
    removable: true,
  }
  const notesItem = makeInstallableItem(firstSource, 'notes-card', 'Notes Card', managed.packageName, '1.10.0')
  const freshItem = makeInstallableItem(firstSource, 'fresh-notes', 'Fresh Notes', '@tokensapi/fresh-notes', '2.0.0')
  const notesProps = { t, readLocale: () => 'en' } as MarketSettingsTabProps
  const available = { ...managed, updateVersion: '1.10.0', updateStatus: 'available' as const }

  function browse(installations: readonly import('../src/api-types.js').MarketInstallationView[]) {
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(firstSource, [notesItem, freshItem]))
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations })
  }

  it('shows every version from the installed one to the update in the details, newest first', async () => {
    browse([available])
    vi.mocked(readMarketPluginNotes).mockResolvedValue({ items: [
      { version: '1.10.0', publishedAt: '2026-11-05T08:00:00.000Z', zh: '中文说明', en: '- Bulk **export**\n- New ' + '\u0060timeout\u0060' + ' setting' },
      { version: '1.9.1', publishedAt: null, zh: '只有中文', en: null },
    ] })
    render(<MarketSettingsTab {...notesProps} />)
    fireEvent.click(await screen.findByRole('button', { name: /Notes Card/u }))
    const notes = await screen.findByRole('region', { name: "What's new from v1.9.0 to v1.10.0" })
    await waitFor(() => expect(notes.getAttribute('data-state')).toBe('ready'))
    expect(readMarketPluginNotes).toHaveBeenLastCalledWith({ itemId: 'notes-card', from: '1.9.0', to: '1.10.0' }, expect.any(AbortSignal))
    const entries = within(notes).getAllByRole('listitem').filter(item => item.className === 'dshMarketNote')
    expect(entries.map(entry => entry.querySelector('.dshMarketNoteHead strong')?.textContent)).toEqual(['v1.10.0', 'v1.9.1'])
    expect(within(entries[0]!).getByText('export').tagName).toBe('STRONG')
    expect(within(entries[0]!).getByText('timeout').tagName).toBe('CODE')
    expect(within(entries[0]!).queryByText(en.notesOtherLanguage)).toBeNull()
    // English interface, only a Chinese note: show it and say so.
    expect(within(entries[1]!).getByText('只有中文')).toBeTruthy()
    expect(within(entries[1]!).getByText(en.notesOtherLanguage)).toBeTruthy()
    // The update button next to it still works as before.
    expect(screen.getByRole('button', { name: en.updatePlugin + ': ' + managed.packageName }).hasAttribute('disabled')).toBe(false)
  })

  it('asks for the latest version alone when nothing is installed, and says when no note was written', async () => {
    const { zh } = await import('../src/client/locales.js')
    const translate = ((key: MarketLocaleKey) => zh[key]) as MarketSettingsTabProps['t']
    browse([])
    vi.mocked(readMarketPluginNotes).mockResolvedValue({ items: [{ version: '2.0.0', publishedAt: null, zh: null, en: null }] })
    render(<MarketSettingsTab {...notesProps} t={translate} readLocale={() => 'zh-CN'} />)
    fireEvent.click(await screen.findByRole('button', { name: /Fresh Notes/u }))
    const notes = await screen.findByRole('region', { name: 'v2.0.0 更新了什么' })
    expect(await within(notes).findByText(zh.notesEmpty)).toBeTruthy()
    expect(readMarketPluginNotes).toHaveBeenLastCalledWith({ itemId: 'fresh-notes', to: '2.0.0' }, expect.any(AbortSignal))
    expect(vi.mocked(readMarketPluginNotes).mock.calls.every(([request]) => request.from === undefined)).toBe(true)
  })

  it('falls back to the English note in a Chinese interface and marks it', async () => {
    const { zh } = await import('../src/client/locales.js')
    const translate = ((key: MarketLocaleKey) => zh[key]) as MarketSettingsTabProps['t']
    browse([{ ...managed, updateStatus: 'current' as const, updateVersion: '1.9.0' }])
    vi.mocked(readMarketPluginNotes).mockResolvedValue({ items: [{ version: '1.9.0', publishedAt: null, zh: null, en: 'English only' }] })
    render(<MarketSettingsTab {...notesProps} t={translate} readLocale={() => 'zh-CN'} />)
    fireEvent.click(await screen.findByRole('button', { name: /Notes Card/u }))
    const notes = await screen.findByRole('region', { name: 'v1.9.0 更新了什么' })
    expect(await within(notes).findByText('English only')).toBeTruthy()
    expect(within(notes).getByText(zh.notesOtherLanguage)).toBeTruthy()
    expect(readMarketPluginNotes).toHaveBeenLastCalledWith({ itemId: 'notes-card', to: '1.9.0' }, expect.any(AbortSignal))
  })

  it('folds long notes in the details and expands them on request', async () => {
    // jsdom 不排版：让说明区报出「内容 400px、折叠后 168px」，看折叠与展开的切换。
    const saved = ['scrollHeight', 'clientHeight'].map(name => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const)
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true,
      get() { return (this as HTMLElement).classList.contains('dshMarketNotesBody') ? 400 : 0 } })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true,
      get() { return (this as HTMLElement).classList.contains('dshMarketNotesCollapsed') ? 168 : 400 } })
    try {
      browse([])
      vi.mocked(readMarketPluginNotes).mockResolvedValue({ items: [{ version: '2.0.0', publishedAt: null, zh: null, en: 'Long notes' }] })
      render(<MarketSettingsTab {...notesProps} />)
      fireEvent.click(await screen.findByRole('button', { name: /Fresh Notes/u }))
      const notes = await screen.findByRole('region', { name: "What's new in v2.0.0" })
      await within(notes).findByText('Long notes')
      const expand = await within(notes).findByRole('button', { name: en.notesExpand })
      expect(expand.getAttribute('aria-expanded')).toBe('false')
      expect(notes.querySelector('.dshMarketNotesCollapsed')).toBeTruthy()
      fireEvent.click(expand)
      expect(within(notes).getByRole('button', { name: en.notesCollapse }).getAttribute('aria-expanded')).toBe('true')
      expect(notes.querySelector('.dshMarketNotesCollapsed')).toBeNull()
    } finally {
      for (const [name, descriptor] of saved) {
        if (descriptor === undefined) Reflect.deleteProperty(HTMLElement.prototype, name)
        else Object.defineProperty(HTMLElement.prototype, name, descriptor)
      }
    }
  })

  it('renders notes as text and never as HTML', async () => {
    browse([])
    vi.mocked(readMarketPluginNotes).mockResolvedValue({ items: [{ version: '2.0.0', publishedAt: null, zh: null,
      en: '<img src=x onerror="window.__notesInjected = true"><script>window.__notesInjected = true</script> **safe**' }] })
    render(<MarketSettingsTab {...notesProps} />)
    fireEvent.click(await screen.findByRole('button', { name: /Fresh Notes/u }))
    const notes = await screen.findByRole('region', { name: "What's new in v2.0.0" })
    await waitFor(() => expect(notes.getAttribute('data-state')).toBe('ready'))
    expect(notes.querySelector('img, script')).toBeNull()
    expect(notes.textContent).toContain('<img src=x onerror=')
    expect(within(notes).getByText('safe').tagName).toBe('STRONG')
    expect((window as { __notesInjected?: boolean }).__notesInjected).toBeUndefined()
  })

  it('lists the update range in the confirmation, and a failed read never blocks the update', async () => {
    vi.mocked(readMarketState).mockResolvedValue(emptyState)
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [available] })
    vi.mocked(readMarketPluginNotes).mockRejectedValue(new Error('offline'))
    vi.mocked(previewMarketOperation).mockResolvedValue({ action: 'update', previewId: 'update-token', profileName: 'default',
      packageName: managed.packageName, displayName: managed.packageName, version: '1.10.0', updateFrom: '1.9.0', expiresAt: '2099-01-01' })
    vi.mocked(executeMarketOperation).mockResolvedValue({ action: 'update', packageName: managed.packageName, version: '1.10.0', application: 'applied' })
    render(<MarketSettingsTab {...notesProps} />)
    fireEvent.click(await screen.findByRole('button', { name: en.installed }))
    fireEvent.click(await screen.findByRole('button', { name: en.updatePlugin + ': ' + managed.packageName }))
    const dialog = (await screen.findByRole('heading', { name: en.confirmUpdateTitle })).closest('[role="dialog"]') as HTMLElement
    const notes = within(dialog).getByRole('region', { name: "What's new from v1.9.0 to v1.10.0" })
    expect(await within(notes).findByText(en.notesUnavailable)).toBeTruthy()
    expect(readMarketPluginNotes).toHaveBeenCalledWith({ packageName: managed.packageName, from: '1.9.0', to: '1.10.0' }, expect.any(AbortSignal))
    const confirm = within(dialog).getByRole('button', { name: en.confirmUpdate })
    expect(confirm.hasAttribute('disabled')).toBe(false)
    fireEvent.click(confirm)
    expect(await screen.findByText(en.updateComplete)).toBeTruthy()
    expect(executeMarketOperation).toHaveBeenCalledWith('update-token', expect.any(AbortSignal))
  })
})

describe('TokensCowork: plugins this Host refuses', () => {
  const issue = {
    version: '0.3.15',
    runtimeVersion: '0.2.3-alpha.4',
    requirements: { '@deepseek-ai/dsh-app-boot': '<=0.2.1-rc.2', '@deepseek-ai/dsh-client-ui-primitives': '<=0.2.1-rc.2' },
  }
  const blockedItem = makeInstallableItem(firstSource, 'media-generation', 'Media Generation', '@tokensapi/media-generation', '0.3.15')
  const okItem = makeInstallableItem(firstSource, 'connect', 'Connect', '@tokensapi/connect', '0.4.0')
  const reason = en.incompatibleReason.replace('{version}', '0.3.15').replace('{required}', '<=0.2.1-rc.2').replace('{runtime}', '0.2.3-alpha.4')

  it('marks an incompatible card, keeps a compatible one installable, and disables install in its details', async () => {
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue({ ...catalogForSource(firstSource, [blockedItem, okItem]), incompatible: { 'media-generation': issue } })
    render(<MarketSettingsTab {...props} />)

    const blocked = await screen.findByRole('button', { name: /Media Generation/u })
    const ok = screen.getByRole('button', { name: /Connect/u })
    await waitFor(() => expect(ok.getAttribute('data-state')).toBe('install'))
    expect(blocked.getAttribute('data-state')).toBe('incompatible')
    expect(blocked.querySelector('.dshMarketCardMark')).toBeNull()
    expect(blocked.querySelector('.dshMarketInstallableBadge')).toBeNull()
    expect(within(blocked).getByText(en.incompatible)).toBeTruthy()
    expect(ok.querySelector('.dshMarketInstallableBadge')?.textContent).toBe(en.installable)
    expect(within(ok).queryByText(en.incompatible)).toBeNull()

    fireEvent.click(blocked)
    const details = await screen.findByRole('dialog', { name: 'Media Generation' })
    expect(within(details).getByText(reason)).toBeTruthy()
    expect(within(details).getByRole('button', { name: en.install }).hasAttribute('disabled')).toBe(true)
    // The Host already refuses this target, so no install preview is even requested.
    expect(previewMarketOperation).not.toHaveBeenCalled()
  })

  it('explains an install the Host refused when the list could not tell beforehand', async () => {
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(firstSource, [blockedItem]))
    const { MarketApiError } = await vi.importActual<typeof import('../src/client/api.js')>('../src/client/api.js')
    vi.mocked(previewMarketOperation).mockRejectedValue(new MarketApiError('refused', 409, 'incompatible-version', JSON.stringify(issue)))
    render(<MarketSettingsTab {...props} />)

    fireEvent.click(await screen.findByRole('button', { name: /Media Generation/u }))
    const details = await screen.findByRole('dialog', { name: 'Media Generation' })
    expect(await within(details).findByText(reason)).toBeTruthy()
    expect(within(details).queryByRole('button', { name: en.confirmInstall })).toBeNull()
  })

  it('does not offer an update to a newer version the Host refuses', async () => {
    vi.mocked(readMarketState).mockResolvedValue(enabledState)
    vi.mocked(readMarketCatalog).mockResolvedValue(catalogForSource(firstSource, [blockedItem]))
    vi.mocked(readMarketInstallations).mockResolvedValue({ installations: [{
      kind: 'profile', packageName: '@tokensapi/media-generation', version: '0.3.10', enabled: true, installed: true,
      toggleable: true, removable: true, updateStatus: 'incompatible', updateVersion: '0.3.15', updateIncompatible: issue,
    }] })
    render(<MarketSettingsTab {...props} />)

    const card = await screen.findByRole('button', { name: /Media Generation/u })
    await waitFor(() => expect(card.getAttribute('data-state')).toBe('installed'))
    expect(card.querySelector('.dshMarketUpdatableBadge')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.installed }))
    expect(await screen.findByText(en.updateIncompatible)).toBeTruthy()
    expect(screen.getByText(en.updateIncompatibleReason.replace('{version}', '0.3.15').replace('{required}', '<=0.2.1-rc.2').replace('{runtime}', '0.2.3-alpha.4'))).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Update:/u })).toBeNull()
  })
})
