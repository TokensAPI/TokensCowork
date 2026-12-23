import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
  IconCordisPluginOutlineRegular,
  IconDataOutlineRegular,
  IconDownloadOutlineRegular,
  IconGlobeOutlineRegular,
  IconPlusOutlineRegular,
  IconRefreshOutlineRegular,
  IconRightUpOutlineRegular,
  IconSearchOutlineRegular,
  IconSettingsOutlineRegular,
  IconTrashOutlineRegular,
  Input,
  Modal,
  Pill,
  StateDot,
  Switch,
  Toast,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { CatalogSnapshot } from '../contracts/generated/catalog-snapshot.js'
import type {
  MarketBuiltInProvider,
  MarketCatalogCompatibility,
  MarketCatalogResponse,
  MarketCatalogSourceResult,
  MarketCompatibilityIssue,
  MarketInstallationView,
  MarketInstallableResponse,
  MarketOperationApplication,
  MarketPendingRestart,
  MarketRestartReason,
  MarketOperationPreviewRequest,
  MarketOperationPreviewResponse,
  MarketSourceMutation,
  MarketSourceView,
  MarketStateResponse,
} from '../api-types.js'
import { marketMediaAssetUrl } from '../media/ref.js'
import { MigrationPrompt } from './MigrationPrompt.js'
import type { MarketPluginNote } from '../api-types.js'
import { readMarketPluginNotes } from './api.js'
import {
  executeMarketOperation,
  mutateMarketSource,
  openMarketDocsLink,
  openMarketTerminal,
  previewMarketOperation,
  readMarketCatalog,
  readMarketInstallable,
  readMarketInstallations,
  readMarketState,
  readMoreMarketCatalog,
  requestMarketRestart,
  setMarketInstallationEnabled,
} from './api.js'

type MarketItem = CatalogSnapshot['items'][number]
export type MarketView = 'discover' | 'installable' | 'installed' | 'sources'
const INSTALL_REQUIREMENTS_DOCS = {
  en: 'https://github.com/anywhere-labs/deepseek-harness-desktop/blob/master/dsh-community-market/docs/install-and-uninstall.md',
  zh: 'https://github.com/anywhere-labs/deepseek-harness-desktop/blob/master/dsh-community-market/docs/install-and-uninstall.zh.md',
} as const
const CATALOG_ADAPTER_GUIDE_DOCS = {
  en: 'https://github.com/anywhere-labs/deepseek-harness-desktop/blob/master/dsh-community-market/docs/catalog-adapter-guide.md',
  zh: 'https://github.com/anywhere-labs/deepseek-harness-desktop/blob/master/dsh-community-market/docs/catalog-adapter-guide.zh.md',
} as const
const DSH_DESKTOP_ISSUES_URL = 'https://github.com/TokensAPI/TokensCowork/issues'

function installRequirementsUrl(locale: string): string {
  return locale.toLowerCase().startsWith('zh') ? INSTALL_REQUIREMENTS_DOCS.zh : INSTALL_REQUIREMENTS_DOCS.en
}

function catalogAdapterGuideUrl(locale: string): string {
  return locale.toLowerCase().startsWith('zh') ? CATALOG_ADAPTER_GUIDE_DOCS.zh : CATALOG_ADAPTER_GUIDE_DOCS.en
}

interface VisibleItem {
  readonly item: MarketItem
  readonly source: MarketSourceView
  readonly stale: boolean
}

/** Whether any pending change is one the Host could not hot-swap, not merely one it saved. */
function sharedModulesPending(pending: readonly MarketPendingRestart[]): boolean {
  return pending.some(entry => entry.reason !== undefined && ["module-comparison","host-module"].includes(entry.reason))
}

/** Add one change to the pending list without losing what the Host already reported. */
function withPendingRestart(
  pending: readonly MarketPendingRestart[],
  packageName: string,
  reason?: MarketRestartReason,
): readonly MarketPendingRestart[] {
  const entry = reason === undefined ? { packageName } : { packageName, reason }
  return [...pending.filter(item => item.packageName !== packageName), entry]
}

/** A completed package change, announced once as a transient banner. */
interface OperationNotice {
  readonly seq: number
  readonly text: string
}

type ManualInstallHint = MarketCatalogResponse['manualInstall'][number]

type InstallationLoadOutcome =
  | { readonly installations: readonly MarketInstallationView[] }
  | { readonly error: string }

function visibleItemKey(value: VisibleItem): string {
  return `${value.source.sourceRecordId}\0${value.source.providerId}\0${value.item.id}\0${value.item.package?.name ?? ''}`
}

function matchingInstallation(
  value: VisibleItem,
  installations: readonly MarketInstallationView[],
): MarketInstallationView | undefined {
  const packageName = value.item.package?.name
  if (packageName === undefined) return undefined
  const matches = installations.filter(installation => installation.packageName === packageName)
  return matches.length === 1 ? matches[0] : undefined
}

function isDesktopUnavailable(cause: unknown): boolean {
  return cause !== null
    && typeof cause === 'object'
    && 'status' in cause
    && (cause as { status?: unknown }).status === 503
}

function isDownloadTimeout(cause: unknown): boolean {
  return cause !== null
    && typeof cause === 'object'
    && 'code' in cause
    && (cause as { readonly code?: unknown }).code === 'operation-timeout'
}

/** TokensCowork: the requirement the Host reported, as one localized sentence: needs DSH x, this app runs y. */
function incompatibilityReason(
  issue: MarketCompatibilityIssue,
  t: MarketSettingsTabProps['t'],
  key: 'incompatibleReason' | 'updateIncompatibleReason' = 'incompatibleReason',
): string {
  const required = [...new Set(Object.values(issue.requirements))].join(' / ')
  return t(key).replace('{version}', issue.version).replace('{required}', required).replace('{runtime}', issue.runtimeVersion)
}

/** TokensCowork: the structured reason of an `incompatible-version` refusal, when the Host sent one. */
function refusedIncompatibility(cause: unknown): MarketCompatibilityIssue | undefined {
  if (cause === null || typeof cause !== 'object' || (cause as { code?: unknown }).code !== 'incompatible-version') return undefined
  try {
    const issue = JSON.parse(String((cause as { details?: unknown }).details)) as Partial<MarketCompatibilityIssue>
    return typeof issue.version === 'string' && typeof issue.runtimeVersion === 'string'
      && typeof issue.requirements === 'object' && issue.requirements !== null
      ? issue as MarketCompatibilityIssue
      : undefined
  } catch {
    return undefined
  }
}

function operationErrorMessage(
  cause: unknown,
  t: MarketSettingsTabProps['t'],
  fallback: string,
): string {
  // A download that ran out of time is the one failure the user can act on,
  // so it gets product copy; the detailed output below it is unchanged.
  if (isDownloadTimeout(cause)) return t('operationTimeout')
  const incompatible = refusedIncompatibility(cause)
  if (incompatible !== undefined) return incompatibilityReason(incompatible, t)
  return cause instanceof Error && cause.message.trim().length > 0
    ? cause.message
    : fallback
}

function operationErrorDetails(cause: unknown): string | undefined {
  const details = cause !== null && typeof cause === 'object' && 'details' in cause
    ? (cause as { readonly details?: unknown }).details
    : undefined
  return typeof details === 'string' && details.trim().length > 0 ? details : undefined
}

function catalogFailureMessage(
  cause: unknown,
  source: MarketSourceView,
  t: MarketSettingsTabProps['t'],
): string {
  const code = cause !== null && typeof cause === 'object' && 'code' in cause
    ? (cause as { code?: unknown }).code
    : undefined
  const reason = code === 'catalog-timeout'
    ? t('catalogFailureTimeout')
    : code === 'catalog-invalid-response'
      ? t('catalogFailureInvalidResponse')
      : t('catalogFailureUnavailable')
  return `${t('catalogFailureSource')}: ${source.name}. ${reason}`
}

function PluginIcon({ item, large = false }: { item: MarketItem; large?: boolean }) {
  const icon = item.media?.icon
  return (
    <div className={large ? 'dshMarketGlyph dshMarketGlyphLarge' : 'dshMarketGlyph'}>
      <IconCordisPluginOutlineRegular size={large ? 28 : 20} />
      {icon !== undefined && (
        <img
          src={marketMediaAssetUrl(icon.assetRef)}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={event => { event.currentTarget.remove() }}
        />
      )}
    </div>
  )
}

export type MarketSettingsTabProps = PropsRuntime<'main'>
  & PropsLocale<'community-market'>
  & {
    readLocale: () => string
    initialView?: MarketView
  }

export interface MarketSurfaceProps {
  readonly readLocale: () => string
  readonly t: MarketSettingsTabProps['t']
  readonly showHeader?: boolean
  readonly initialView?: MarketView
  /** TokensCowork: open an installed plugin on the official Plugins page. */
  readonly onOpenPackage?: (packageName: string) => void
  /** TokensCowork: open the official Plugins page (built-in plugin settings, experimental plugins). */
  readonly onOpenPluginSettings?: () => void
}

function retainEnabledCatalog(
  catalog: MarketCatalogResponse | undefined,
  sources: readonly MarketSourceView[],
): MarketCatalogResponse | undefined {
  if (catalog === undefined) return undefined
  const selected = [...sources]
    .filter(source => source.enabled)
    .sort((left, right) => left.order - right.order)
    .at(0)
  if (selected === undefined) return undefined
  const result = catalog.results.find(value => value.source.sourceRecordId === selected.sourceRecordId)
  return result === undefined ? undefined : { ...catalog, results: [{ ...result, source: selected }] }
}

function selectedSource(sources: readonly MarketSourceView[]): MarketSourceView | undefined {
  return [...sources]
    .filter(source => source.enabled)
    .sort((left, right) => left.order - right.order)
    .at(0)
}

function mergeIncompatible(
  current: MarketCatalogCompatibility | undefined,
  next: MarketCatalogCompatibility | undefined,
): { readonly incompatible?: MarketCatalogCompatibility } {
  return current === undefined && next === undefined ? {} : { incompatible: { ...current, ...next } }
}

function mergeCatalogPages(
  catalog: MarketCatalogResponse | undefined,
  pages: readonly MarketCatalogSourceResult[],
  manualInstall: readonly ManualInstallHint[],
  incompatible?: MarketCatalogCompatibility,
): MarketCatalogResponse | undefined {
  if (catalog === undefined || pages.length === 0) return catalog
  const updates = new Map(pages.map(page => [page.source.sourceRecordId, page]))
  const results = catalog.results.map(current => {
    const next = updates.get(current.source.sourceRecordId)
    if (current.snapshot === undefined || next?.snapshot === undefined) return current
    const seen = new Set<string>()
    const items = [...current.snapshot.items, ...next.snapshot.items].filter(item => {
      if (seen.has(item.id)) return false
      seen.add(item.id)
      return true
    })
    return {
      ...next,
      source: current.source,
      snapshot: { ...next.snapshot, items, page: next.snapshot.page },
    }
  })
  const hints = new Map([...catalog.manualInstall, ...manualInstall].map(hint => [
    `${hint.sourceRecordId}:${hint.itemId}`,
    hint,
  ]))
  return { ...catalog, results, manualInstall: [...hints.values()], ...mergeIncompatible(catalog.incompatible, incompatible), fetchedAt: new Date().toISOString() }
}

function mergeInstallablePages(
  current: MarketInstallableResponse | undefined,
  next: MarketInstallableResponse,
): MarketInstallableResponse {
  if (current === undefined || current.source.sourceRecordId !== next.source.sourceRecordId) return next
  const seen = new Set<string>()
  const items = [...current.items, ...next.items].filter(item => {
    if (seen.has(item.id)) return false
    seen.add(item.id)
    return true
  })
  const hints = new Map([...current.manualInstall, ...next.manualInstall].map(hint => [
    `${hint.sourceRecordId}:${hint.itemId}`,
    hint,
  ]))
  return {
    ...next,
    items,
    categories: next.categories.length === 0 ? current.categories : next.categories,
    manualInstall: [...hints.values()],
    ...mergeIncompatible(current.incompatible, next.incompatible),
  }
}

// The Host also checks the exact version and catalog permissions before contacting a registry.
function hasUpdateTargets(items: readonly MarketInstallationView[]): boolean {
  return items.some(item => item.installed && item.removable && !!item.version)
}

export function MarketSurface({
  initialView = 'discover', readLocale, t, showHeader = true, onOpenPackage, onOpenPluginSettings,
}: MarketSurfaceProps) {
  const [view, setView] = useState<MarketView>(initialView)
  const [state, setState] = useState<MarketStateResponse>()
  const [catalog, setCatalog] = useState<MarketCatalogResponse>()
  const [query, setQuery] = useState('')
  const [appliedQuery, setAppliedQuery] = useState('')
  const [categoryOptions, setCategoryOptions] = useState<readonly string[]>([])
  const [selectedCategories, setSelectedCategories] = useState<readonly string[]>([])
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string>()
  const [loadMoreError, setLoadMoreError] = useState<string>()
  const [refreshError, setRefreshError] = useState<string>()
  const [selected, setSelected] = useState<VisibleItem>()
  const [addOpen, setAddOpen] = useState(false)
  const [manifestUrl, setManifestUrl] = useState('')
  const [mutationError, setMutationError] = useState<string>()
  const [mutationPending, setMutationPending] = useState(false)
  const [installations, setInstallations] = useState<readonly MarketInstallationView[]>([])
  const [installableIndex, setInstallableIndex] = useState<MarketInstallableResponse>()
  const [installableQuery, setInstallableQuery] = useState('')
  const [appliedInstallableQuery, setAppliedInstallableQuery] = useState('')
  const [installableCategories, setInstallableCategories] = useState<readonly string[]>([])
  const [installableLoaded, setInstallableLoaded] = useState(false)
  const [installableLoading, setInstallableLoading] = useState(false)
  const [installableLoadingMore, setInstallableLoadingMore] = useState(false)
  const [installableUnavailable, setInstallableUnavailable] = useState(false)
  const [installableError, setInstallableError] = useState<string>()
  const [installationsLoaded, setInstallationsLoaded] = useState(false)
  const [installationsLoading, setInstallationsLoading] = useState(false)
  const [installationsUnavailable, setInstallationsUnavailable] = useState(false)
  const [installationsError, setInstallationsError] = useState<string>()
  const [selectedInstallation, setSelectedInstallation] = useState<MarketInstallationView>()
  const [selectedInventoryLoading, setSelectedInventoryLoading] = useState(false)
  const [selectedInventoryError, setSelectedInventoryError] = useState<string>()
  const [operationPreview, setOperationPreview] = useState<MarketOperationPreviewResponse>()
  const [operationNotice, setOperationNotice] = useState<OperationNotice>()
  const [togglingPackage, setTogglingPackage] = useState<string>()
  const [toggleError, setToggleError] = useState<string>()
  const [operationError, setOperationError] = useState<string>()
  const [operationErrorDetailsValue, setOperationErrorDetailsValue] = useState<string>()
  const [operationExecutionFailed, setOperationExecutionFailed] = useState(false)
  const [operationPending, setOperationPending] = useState(false)
  const [restartPending, setRestartPending] = useState<readonly MarketPendingRestart[]>([])
  const [restartError, setRestartError] = useState<string>()
  const [restartRequesting, setRestartRequesting] = useState(false)
  const restartRequest = useRef<AbortController | undefined>(undefined)
  const [desktopActionError, setDesktopActionError] = useState<string>()
  const [desktopActionPending, setDesktopActionPending] = useState(false)
  const readRequest = useRef<AbortController | undefined>(undefined)
  const pageRequest = useRef<AbortController | undefined>(undefined)
  const mutationRequest = useRef<AbortController | undefined>(undefined)
  const installableRequest = useRef<AbortController | undefined>(undefined)
  const installationsRequest = useRef<AbortController | undefined>(undefined)
  const operationRequest = useRef<AbortController | undefined>(undefined)
  const operationStage = useRef<'preview' | 'execute' | undefined>(undefined)
  const desktopActionRequest = useRef<AbortController | undefined>(undefined)
  const toggleRequest = useRef<AbortController | undefined>(undefined)
  const noticeSeq = useRef(0)
  const selectedKeyRef = useRef<string | undefined>(undefined)
  const viewRef = useRef<MarketView>(initialView)

  const rememberCategories = useCallback((next: MarketCatalogResponse) => {
    setCategoryOptions([...next.categories]
      .sort((left, right) => left.localeCompare(right, 'en', { sensitivity: 'base' })))
  }, [])

  const loadCatalog = useCallback(async (
    nextState: MarketStateResponse,
    q: string,
    categories: readonly string[],
    forceRefresh = false,
  ) => {
    readRequest.current?.abort()
    pageRequest.current?.abort()
    pageRequest.current = undefined
    setLoadingMore(false)
    setLoadMoreError(undefined)
    const selected = selectedSource(nextState.sources)
    if (selected === undefined) {
      readRequest.current = undefined
      setCatalog(undefined)
      setQuery('')
      setAppliedQuery('')
      setCategoryOptions([])
      setSelectedCategories([])
      setError(undefined)
      setLoading(false)
      return
    }
    const effectiveQuery = q.trim()
    const request = new AbortController()
    readRequest.current = request
    setLoading(true)
    setError(undefined)
    setRefreshError(undefined)
    let catalogApplied = false
    const applyCatalog = (next: MarketCatalogResponse): MarketCatalogResponse | undefined => {
      const retained = retainEnabledCatalog(next, nextState.sources)
      const result = retained?.results[0]
      if (retained === undefined || result?.snapshot === undefined) return undefined
      rememberCategories(retained)
      setAppliedQuery(effectiveQuery)
      setSelectedCategories([...categories])
      setCatalog(retained)
      catalogApplied = true
      return retained
    }
    try {
      const next = forceRefresh
        ? await readMarketCatalog(selected.sourceRecordId, effectiveQuery, readLocale(), categories, request.signal, true)
        : await readMarketCatalog(selected.sourceRecordId, effectiveQuery, readLocale(), categories, request.signal)
      if (!request.signal.aborted && readRequest.current === request) {
        const retained = applyCatalog(next)
        if (retained === undefined) {
          setError(catalogFailureMessage({ code: 'catalog-invalid-response' }, selected, t))
          return
        }
        if (!forceRefresh
          && effectiveQuery === ''
          && categories.length === 0
          && retained.results[0]?.stale === true) {
          // The cached catalog is already on screen. A refresh that fails
          // has to leave it there and say so, instead of replacing a readable
          // page with an error.
          try {
            const refreshed = await readMarketCatalog(
              selected.sourceRecordId,
              effectiveQuery,
              readLocale(),
              categories,
              request.signal,
              true,
            )
            if (!request.signal.aborted && readRequest.current === request) applyCatalog(refreshed)
          } catch {
            if (!request.signal.aborted && readRequest.current === request) {
              setRefreshError(t('catalogRefreshFailed'))
            }
          }
        }
      }
    } catch (cause) {
      if (!request.signal.aborted && readRequest.current === request && !catalogApplied) {
        setError(catalogFailureMessage(cause, selected, t))
      }
    } finally {
      if (readRequest.current === request) {
        readRequest.current = undefined
        setLoading(false)
      }
    }
  }, [readLocale, rememberCategories, t])

  const loadState = useCallback(async (
    q: string,
    categories: readonly string[],
    forceRefresh = false,
    loadCatalogAfterState = true,
  ) => {
    if (mutationRequest.current !== undefined) return
    readRequest.current?.abort()
    pageRequest.current?.abort()
    pageRequest.current = undefined
    setLoadingMore(false)
    setLoadMoreError(undefined)
    const request = new AbortController()
    readRequest.current = request
    setLoading(true)
    setError(undefined)
    try {
      const next = await readMarketState(request.signal)
      if (request.signal.aborted || readRequest.current !== request) return
      setState(next)
      setRestartPending(next.pendingRestarts ?? [])
      setCatalog(current => retainEnabledCatalog(current, next.sources))
      readRequest.current = undefined
      if (!loadCatalogAfterState) {
        if (viewRef.current === 'discover') {
          await loadCatalog(next, q, categories, forceRefresh)
        } else {
          setLoading(false)
        }
        return
      }
      await loadCatalog(next, q, categories, forceRefresh)
    } catch {
      if (!request.signal.aborted && readRequest.current === request) setError(t('catalogError'))
    } finally {
      if (readRequest.current === request) {
        readRequest.current = undefined
        setLoading(false)
      }
    }
  }, [loadCatalog, t])

  const updatesChecked = useRef(false)
  const loadInstallations = useCallback(async (checkUpdates = false): Promise<InstallationLoadOutcome | undefined> => {
    if (checkUpdates) updatesChecked.current = false
    installationsRequest.current?.abort()
    const request = new AbortController()
    installationsRequest.current = request
    setInstallationsLoading(true)
    setInstallationsError(undefined)
    setInstallationsUnavailable(false)
    try {
      const response = await readMarketInstallations(request.signal)
      if (request.signal.aborted || installationsRequest.current !== request) return
      setInstallations(current => response.installations.map(item => {
        const known = current.find(old => old.packageName === item.packageName && old.version === item.version)
        if (!item.installed || !item.removable || known?.updateStatus === undefined) return item
        return { ...item, updateStatus: known.updateStatus, ...(known.updateVersion === undefined ? {} : { updateVersion: known.updateVersion }),
          ...(known.updateIncompatible === undefined ? {} : { updateIncompatible: known.updateIncompatible }) }
      }))
      setInstallationsLoaded(true)
      setInstallationsUnavailable(false)
      if (!checkUpdates) return { installations: response.installations }
      if (!hasUpdateTargets(response.installations)) {
        updatesChecked.current = true
        return { installations: response.installations }
      }
      try {
        const updates = await readMarketInstallations(request.signal, true)
        if (request.signal.aborted || installationsRequest.current !== request) return
        updatesChecked.current = true
        setInstallations(updates.installations)
        return { installations: updates.installations }
      } catch {
        if (request.signal.aborted || installationsRequest.current !== request) return
        updatesChecked.current = true
        setInstallationsError(t('updateCheckFailed'))
      }
      return { installations: response.installations }
    } catch (cause) {
      if (request.signal.aborted || installationsRequest.current !== request) return
      const message = isDesktopUnavailable(cause) ? t('desktopUnavailable') : t('installationsError')
      setInstallationsUnavailable(isDesktopUnavailable(cause))
      setInstallationsError(message)
      return { error: message }
    } finally {
      if (installationsRequest.current === request) {
        installationsRequest.current = undefined
        setInstallationsLoading(false)
      }
    }
  }, [t])

  const loadInstallable = useCallback(async (
    refresh = false,
    q = '',
    categories: readonly string[] = [],
    page?: { readonly sourceRecordId: string; readonly cursor: string },
  ) => {
    installableRequest.current?.abort()
    const request = new AbortController()
    installableRequest.current = request
    const append = page !== undefined
    if (append) {
      setInstallableLoadingMore(true)
    } else {
      setInstallableIndex(undefined)
      setInstallableLoaded(false)
      setInstallableLoading(true)
    }
    setInstallableError(undefined)
    setInstallableUnavailable(false)
    try {
      const response = await readMarketInstallable(readLocale(), {
        ...(q.trim() === '' ? {} : { q: q.trim() }),
        ...(categories.length === 0 ? {} : { categories }),
        ...(page === undefined ? {} : page),
        refresh,
      }, request.signal)
      if (request.signal.aborted || installableRequest.current !== request) return
      setInstallableIndex(current => append ? mergeInstallablePages(current, response) : response)
      setInstallableLoaded(true)
      setInstallableUnavailable(false)
      setAppliedInstallableQuery(q.trim())
      setInstallableCategories([...categories])
    } catch (cause) {
      if (request.signal.aborted || installableRequest.current !== request) return
      if (!append) {
        setInstallableIndex(undefined)
        setInstallableLoaded(false)
      }
      setInstallableUnavailable(isDesktopUnavailable(cause))
      setInstallableError(isDesktopUnavailable(cause) ? t('desktopUnavailable') : t('installableError'))
    } finally {
      if (installableRequest.current === request) {
        installableRequest.current = undefined
        if (append) setInstallableLoadingMore(false)
        else setInstallableLoading(false)
      }
    }
  }, [readLocale, t])

  // Mount once. The loaders are re-created whenever the locale hands out a new
  // `t` (a client plugin registering or dropping its dictionary does that in the
  // middle of a toggle or install), and re-running this effect on that change
  // would abort the very request that caused it.
  const loaders = useRef({ loadState, loadInstallable })
  loaders.current = { loadState, loadInstallable }
  useEffect(() => {
    setQuery('')
    if (viewRef.current === 'installable') {
      void loaders.current.loadState('', [], false, false)
      void loaders.current.loadInstallable(false, '', [])
    } else {
      void loaders.current.loadState('', [])
    }
    return () => {
      readRequest.current?.abort()
      pageRequest.current?.abort()
      mutationRequest.current?.abort()
      installableRequest.current?.abort()
      installationsRequest.current?.abort()
      operationRequest.current?.abort()
      desktopActionRequest.current?.abort()
      toggleRequest.current?.abort()
      readRequest.current = undefined
      pageRequest.current = undefined
      mutationRequest.current = undefined
      installableRequest.current = undefined
      installationsRequest.current = undefined
      operationRequest.current = undefined
      desktopActionRequest.current = undefined
      toggleRequest.current = undefined
    }
  }, [])

  useEffect(() => {
    // Source state can resolve before React commits it. Load after the view and
    // state are committed, so a click in that gap cannot miss the first catalog.
    if (view === 'discover' && state !== undefined && selectedSource(state.sources) !== undefined
      && catalog === undefined && readRequest.current === undefined) {
      void loadCatalog(state, appliedQuery, selectedCategories)
    }
  }, [view, state, catalog, appliedQuery, selectedCategories, loadCatalog])

  useEffect(() => {
    if (view === 'discover' && !updatesChecked.current && installationsRequest.current === undefined) void loadInstallations(true)
  }, [view, loadInstallations])

  const items = useMemo(() => catalog?.results.flatMap(result =>
    (result.snapshot?.items ?? []).map(item => ({ item, source: result.source, stale: result.stale }))) ?? [], [catalog])
  const installableCategoryOptions = installableIndex?.categories ?? []
  const installableItems = useMemo(
    () => (installableIndex?.items ?? []).map(item => ({ item, source: installableIndex!.source, stale: false })),
    [installableIndex],
  )
  const pageTarget = useMemo(() => catalog?.results.flatMap(result => {
    const cursor = result.snapshot?.page?.nextCursor
    return cursor === undefined ? [] : [{ sourceRecordId: result.source.sourceRecordId, cursor }]
  }).at(0), [catalog])
  const partialFailure = catalog?.results.some(result => result.error !== undefined) ?? false
  /** TokensCowork: the Host's compatibility answer for one listed item; undefined when compatible or not known. */
  const incompatibilityOf = (value: VisibleItem): MarketCompatibilityIssue | undefined => {
    const answers = installableIndex?.source.sourceRecordId === value.source.sourceRecordId && view === 'installable'
      ? installableIndex.incompatible
      : catalog?.incompatible
    return answers === undefined || !Object.hasOwn(answers, value.item.id) ? undefined : answers[value.item.id]
  }
  const currentSource = state === undefined ? undefined : selectedSource(state.sources)
  const selectedManualInstall = useMemo(() => {
    if (selected === undefined) return undefined
    const hints = view === 'installable'
      ? installableIndex?.manualInstall ?? []
      : catalog?.manualInstall ?? []
    return hints.find(hint => (
      hint.sourceRecordId === selected.source.sourceRecordId
      && hint.providerId === selected.source.providerId
      && hint.itemId === selected.item.id
    ))
  }, [catalog, installableIndex, selected, view])

  const mutate = async (mutation: MarketSourceMutation): Promise<boolean> => {
    if (mutationRequest.current !== undefined) return false
    readRequest.current?.abort()
    pageRequest.current?.abort()
    installableRequest.current?.abort()
    readRequest.current = undefined
    pageRequest.current = undefined
    installableRequest.current = undefined
    setLoading(false)
    setLoadingMore(false)
    setLoadMoreError(undefined)
    const request = new AbortController()
    mutationRequest.current = request
    setMutationPending(true)
    setMutationError(undefined)
    try {
      const sources = await mutateMarketSource(mutation, request.signal)
      if (request.signal.aborted || mutationRequest.current !== request) return false
      const next: MarketStateResponse = {
        sources,
        builtIns: state?.builtIns ?? [],
        pendingRestarts: state?.pendingRestarts ?? [],
        desktopActions: state?.desktopActions ?? { openTerminal: false },
      }
      const sourceChanged = selectedSource(state?.sources ?? [])?.sourceRecordId
        !== selectedSource(sources)?.sourceRecordId
      setState(next)
      if (sourceChanged) {
        setCatalog(undefined)
        setInstallableIndex(undefined)
        setInstallableLoaded(false)
        setInstallableLoading(false)
        setInstallableLoadingMore(false)
        setInstallableUnavailable(false)
        setInstallableError(undefined)
        setInstallableQuery('')
        setAppliedInstallableQuery('')
        setInstallableCategories([])
        setQuery('')
        setAppliedQuery('')
        setCategoryOptions([])
        setSelectedCategories([])
        selectedKeyRef.current = undefined
        setSelected(undefined)
      } else {
        setCatalog(current => retainEnabledCatalog(current, sources))
      }
      mutationRequest.current = undefined
      setMutationPending(false)
      await loadCatalog(next, sourceChanged ? '' : appliedQuery, sourceChanged ? [] : selectedCategories)
      return true
    } catch {
      if (!request.signal.aborted && mutationRequest.current === request) setMutationError(t('sourceError'))
      return false
    } finally {
      if (mutationRequest.current === request) {
        mutationRequest.current = undefined
        setMutationPending(false)
      }
    }
  }

  const toggleCategory = (category: string) => {
    if (state === undefined) return
    const categories = selectedCategories.includes(category)
      ? selectedCategories.filter(value => value !== category)
      : [...selectedCategories, category]
    selectedKeyRef.current = undefined
    setSelected(undefined)
    void loadCatalog(state, appliedQuery, categories)
  }

  const loadMore = async () => {
    if (pageRequest.current !== undefined || pageTarget === undefined) return
    const request = new AbortController()
    pageRequest.current = request
    setLoadingMore(true)
    setLoadMoreError(undefined)
    try {
      const next = await readMoreMarketCatalog(
        pageTarget.sourceRecordId,
        pageTarget.cursor,
        appliedQuery,
        readLocale(),
        selectedCategories,
        request.signal,
      )
      if (request.signal.aborted || pageRequest.current !== request) return
      const page = next.results.find(value => value.source.sourceRecordId === pageTarget.sourceRecordId)
      if (page?.snapshot === undefined || page.error !== undefined) {
        setLoadMoreError(t('loadMoreError'))
        return
      }
      rememberCategories(next)
      setCatalog(current => mergeCatalogPages(current, [page], next.manualInstall, next.incompatible))
    } catch {
      if (!request.signal.aborted && pageRequest.current === request) setLoadMoreError(t('loadMoreError'))
    } finally {
      if (pageRequest.current === request) {
        pageRequest.current = undefined
        setLoadingMore(false)
      }
    }
  }

  const selectMarketView = (next: MarketView) => {
    if (viewRef.current === next) return
    viewRef.current = next
    setView(next)
    selectedKeyRef.current = undefined
    setSelected(undefined)
    setOperationError(undefined)
    setOperationErrorDetailsValue(undefined)
    setOperationExecutionFailed(false)
    if (next === 'installable') {
      installationsRequest.current?.abort()
      installationsRequest.current = undefined
      setInstallationsLoading(false)
      void loadInstallable(false, appliedInstallableQuery, installableCategories)
    } else if (next === 'installed') {
      installableRequest.current?.abort()
      installableRequest.current = undefined
      setInstallableLoading(false)
      setInstallableLoadingMore(false)
      if (!updatesChecked.current && installationsRequest.current === undefined) void loadInstallations(true)
    } else if (next === 'discover') {
      installableRequest.current?.abort()
      installationsRequest.current?.abort()
      installableRequest.current = undefined
      installationsRequest.current = undefined
      setInstallableLoading(false)
      setInstallableLoadingMore(false)
      setInstallationsLoading(false)
    } else {
      installableRequest.current?.abort()
      installationsRequest.current?.abort()
      installableRequest.current = undefined
      installationsRequest.current = undefined
      setInstallableLoading(false)
      setInstallationsLoading(false)
    }
  }

  const beginOperationPreview = async (requestValue: MarketOperationPreviewRequest) => {
    if (operationRequest.current !== undefined) return
    const request = new AbortController()
    operationRequest.current = request
    operationStage.current = 'preview'
    setOperationPending(true)
    setOperationError(undefined)
    setOperationErrorDetailsValue(undefined)
    setOperationExecutionFailed(false)
    setDesktopActionError(undefined)
    try {
      const preview = await previewMarketOperation(requestValue, request.signal)
      if (request.signal.aborted || operationRequest.current !== request) return
      if (preview.action !== requestValue.action) throw new Error('operation preview action mismatch')
      setInstallationsUnavailable(false)
      setOperationPreview(preview)
    } catch (cause) {
      if (request.signal.aborted || operationRequest.current !== request) return
      if (isDesktopUnavailable(cause)) {
        setInstallationsUnavailable(true)
        setInstallationsError(t('desktopUnavailable'))
        setOperationError(t('desktopUnavailable'))
      } else {
        setOperationError(operationErrorMessage(cause, t, t(requestValue.action === 'install'
          ? 'previewError'
          : requestValue.action === 'update'
            ? 'updatePreviewError'
            : 'uninstallPreviewError')))
      }
    } finally {
      if (operationRequest.current === request) {
        operationRequest.current = undefined
        operationStage.current = undefined
        setOperationPending(false)
      }
    }
  }

  const openItem = (value: VisibleItem) => {
    if (operationStage.current === 'execute') return
    if (operationStage.current === 'preview') {
      operationRequest.current?.abort()
      operationRequest.current = undefined
      operationStage.current = undefined
      setOperationPending(false)
    }
    const selectionKey = visibleItemKey(value)
    selectedKeyRef.current = selectionKey
    setSelected(value)
    setSelectedInstallation(undefined)
    setSelectedInventoryLoading(false)
    setSelectedInventoryError(undefined)
    setOperationPreview(undefined)
    setOperationError(undefined)
    setOperationErrorDetailsValue(undefined)
    setOperationExecutionFailed(false)
    setDesktopActionError(undefined)
    const beginInstallPreview = () => {
      if (selectedKeyRef.current !== selectionKey) return
      // The Host already said it refuses this target; the details explain why instead of starting a preview.
      if (incompatibilityOf(value) !== undefined) return
      void beginOperationPreview({
        action: 'install',
        sourceRecordId: value.source.sourceRecordId,
        itemId: value.item.id,
      })
    }
    const packageName = value.item.package?.name
    if (packageName === undefined) {
      beginInstallPreview()
      return
    }
    const resolveInventory = (current: readonly MarketInstallationView[]) => {
      if (selectedKeyRef.current !== selectionKey) return
      const installation = matchingInstallation(value, current)
      setSelectedInventoryLoading(false)
      if (installation !== undefined) {
        setSelectedInstallation(installation)
        if (!updatesChecked.current && installationsRequest.current === undefined) void loadInstallations(true)
      } else beginInstallPreview()
    }
    if (installationsLoaded) {
      resolveInventory(installations)
      return
    }
    setSelectedInventoryLoading(true)
    void loadInstallations().then(outcome => {
      if (selectedKeyRef.current !== selectionKey || outcome === undefined) return
      if ('error' in outcome) {
        setSelectedInventoryLoading(false)
        setSelectedInventoryError(outcome.error)
        return
      }
      resolveInventory(outcome.installations)
    })
  }

  const closeItem = () => {
    if (operationPending && operationPreview !== undefined) return
    operationRequest.current?.abort()
    operationRequest.current = undefined
    operationStage.current = undefined
    desktopActionRequest.current?.abort()
    desktopActionRequest.current = undefined
    setOperationPending(false)
    setDesktopActionPending(false)
    selectedKeyRef.current = undefined
    setSelected(undefined)
    setSelectedInstallation(undefined)
    setSelectedInventoryLoading(false)
    setSelectedInventoryError(undefined)
    setOperationPreview(undefined)
    setOperationError(undefined)
    setOperationErrorDetailsValue(undefined)
    setOperationExecutionFailed(false)
    setDesktopActionError(undefined)
  }

  const executePreview = async () => {
    const preview = operationPreview
    if (preview === undefined || operationRequest.current !== undefined) return
    const request = new AbortController()
    operationRequest.current = request
    operationStage.current = 'execute'
    setOperationPending(true)
    setOperationError(undefined)
    setOperationErrorDetailsValue(undefined)
    setOperationExecutionFailed(false)
    setDesktopActionError(undefined)
    try {
      const result = await executeMarketOperation(preview.previewId, request.signal)
      if (request.signal.aborted || operationRequest.current !== request) return
      if (result.action !== preview.action) throw new Error('operation response action mismatch')
      setInstallations(current => {
        if (result.action === 'update') return current.map(installation => installation.packageName === result.packageName
          ? { ...installation, version: result.version, updateVersion: result.version, updateStatus: 'current' as const }
          : installation)
        if (result.action === 'install') return current
        return current.filter(installation => installation.packageName !== result.packageName)
      })
      setOperationPreview(undefined)
      selectedKeyRef.current = undefined
      setSelected(undefined)
      announce(`${t(result.action === 'install' ? 'installComplete' : result.action === 'update' ? 'updateComplete' : 'uninstallComplete')}${applicationHint(result.application)}`)
      notePendingRestart(result.packageName, result.application, result.restartReason)
      if (result.action === 'install' && viewRef.current === 'installable') {
        void loadInstallable(false, appliedInstallableQuery, installableCategories)
      }
      // The official manager applied the change live; read its inventory again
      // wherever the Installed state is on screen or already cached.
      if (viewRef.current === 'installed' || installationsLoaded) {
        void loadInstallations(true)
      }
    } catch (cause) {
      if (request.signal.aborted || operationRequest.current !== request) return
      setOperationExecutionFailed(true)
      setOperationErrorDetailsValue(operationErrorDetails(cause))
      if (isDesktopUnavailable(cause)) {
        setInstallationsUnavailable(true)
        setInstallationsError(t('desktopUnavailable'))
        setOperationError(t('desktopUnavailable'))
      } else {
        setOperationError(operationErrorMessage(cause, t, t('executeError')))
      }
    } finally {
      if (operationRequest.current === request) {
        operationRequest.current = undefined
        operationStage.current = undefined
        setOperationPending(false)
      }
    }
  }

  const canRestart = state?.desktopActions.restart === true

  const announce = (text: string) => {
    noticeSeq.current += 1
    setOperationNotice({ seq: noticeSeq.current, text })
  }

  const notePendingRestart = (
    packageName: string,
    application: MarketOperationApplication,
    reason?: MarketRestartReason,
  ): void => {
    if (application !== 'restart-required') return
    setRestartPending(current => withPendingRestart(current, packageName, reason))
  }

  /**
   * Ask the Host for an orderly restart. The Host acknowledges before it asks the
   * user to confirm, so a resolved request means the prompt is up, not that the
   * application is going down: the banner stays and the button becomes usable
   * again, which is also what the user needs after cancelling the prompt.
   */
  const restartNow = async () => {
    if (restartRequest.current !== undefined) return
    const request = new AbortController()
    restartRequest.current = request
    setRestartRequesting(true)
    setRestartError(undefined)
    try {
      await requestMarketRestart(request.signal)
    } catch (cause) {
      if (request.signal.aborted || restartRequest.current !== request) return
      setRestartError(t(isDesktopUnavailable(cause) ? 'restartUnavailable' : 'restartFailed'))
    } finally {
      if (restartRequest.current === request) {
        restartRequest.current = undefined
        setRestartRequesting(false)
      }
    }
  }

  const applicationHint = (application: MarketOperationApplication): string => application === 'restart-required'
    ? ` ${t('restartHint')}`
    : application === 'overridden' ? ` ${t('overriddenHint')}` : ''

  const openTerminal = async () => {
    if (desktopActionRequest.current !== undefined) return
    const request = new AbortController()
    desktopActionRequest.current = request
    setDesktopActionPending(true)
    setDesktopActionError(undefined)
    try {
      await openMarketTerminal(request.signal)
    } catch (cause) {
      if (request.signal.aborted || desktopActionRequest.current !== request) return
      setDesktopActionError(t(isDesktopUnavailable(cause) ? 'desktopActionUnavailable' : 'terminalError'))
    } finally {
      if (desktopActionRequest.current === request) {
        desktopActionRequest.current = undefined
        setDesktopActionPending(false)
      }
    }
  }

  const toggleInstallation = async (packageName: string, enabled: boolean) => {
    if (toggleRequest.current !== undefined || operationRequest.current !== undefined) return
    const request = new AbortController()
    toggleRequest.current = request
    setTogglingPackage(packageName)
    setToggleError(undefined)
    try {
      const result = await setMarketInstallationEnabled(packageName, enabled, request.signal)
      if (request.signal.aborted || toggleRequest.current !== request) return
      setInstallations(current => current.map(installation => installation.packageName === result.packageName
        ? { ...installation, enabled: result.enabled }
        : installation))
      setSelectedInstallation(current => current?.packageName === result.packageName
        ? { ...current, enabled: result.enabled }
        : current)
      announce(`${t(result.enabled ? 'enableComplete' : 'disableComplete')}${applicationHint(result.application)}`)
      notePendingRestart(result.packageName, result.application, result.restartReason)
      // Read the official inventory again: a layer the Host could not load reports its error there.
      if (viewRef.current === 'installed' || installationsLoaded) void loadInstallations()
    } catch (cause) {
      if (request.signal.aborted || toggleRequest.current !== request) return
      if (isDesktopUnavailable(cause)) {
        setInstallationsUnavailable(true)
        setInstallationsError(t('desktopUnavailable'))
        setToggleError(t('desktopUnavailable'))
      } else {
        setToggleError(operationErrorMessage(cause, t, t('toggleError')))
        // Show the selection the Host saved whatever it could apply.
        void loadInstallations()
      }
    } finally {
      if (toggleRequest.current === request) toggleRequest.current = undefined
      setTogglingPackage(current => current === packageName ? undefined : current)
    }
  }

  return (
    <section
      className="dshMarketRoot"
      aria-label={t('title')}
      aria-busy={loading || loadingMore || mutationPending || installationsLoading || operationPending || desktopActionPending}
    >
      {showHeader && (
        <header className="dshMarketHeader">
          <div className="dshMarketHeaderTitle">
            <h2>{t('title')}</h2>
            <p>{t('subtitle')}</p>
          </div>
        </header>
      )}
      {restartPending.length > 0 && (
        <div className="dshMarketBanner dshMarketRestartBanner" role="status">
          <div className="dshMarketRestartBannerText">
            <strong>{t('restartBannerTitle')}</strong>
            <span>{t(sharedModulesPending(restartPending) ? 'restartBannerShared' : 'restartBannerGeneric')}</span>
            <span className="dshMarketRestartBannerPlugins">
              {t('restartBannerPlugins')}: {restartPending.map(entry => entry.packageName).join(', ')}
            </span>
            {restartError !== undefined && <div className="dshMarketError" role="alert">{restartError}</div>}
          </div>
          {canRestart && (
            <Button variant="primary" disabled={restartRequesting} onClick={() => { void restartNow() }}>
              {restartRequesting ? t('restarting') : t('restartNow')}
            </Button>
          )}
        </div>
      )}
      <div className="dshMarketViewBar">
        {<div className="dshMarketViewSwitch" role="group" aria-label={t('title')}>
          <Pill active={view === 'discover'} aria-pressed={view === 'discover'} onClick={() => selectMarketView('discover')}>
            <IconDataOutlineRegular size={14} /><span>{t('discover')}</span>
          </Pill>
          <Pill active={view === 'installed'} aria-pressed={view === 'installed'} onClick={() => selectMarketView('installed')}>
            <IconCheckOutlineRegular size={14} /><span>{t('installed')}</span>
          </Pill>
          <Pill active={view === 'sources'} aria-pressed={view === 'sources'} onClick={() => selectMarketView('sources')}>
            <IconSettingsOutlineRegular size={14} /><span>{t('sources')}</span>
          </Pill>
        </div>}
        <Pill className="dshMarketCurrentSource">
          {currentSource === undefined
            ? t('noSourceSelected')
            : (
                <a href={DOCS_ORIGIN + '/docs'} title={t('openDocs')} onClick={event => { event.preventDefault(); void openMarketDocs() }}>
                  {t('currentDocs')}: TokensCowork <IconRightUpOutlineRegular size={12} />
                </a>
              )}
        </Pill>
      </div>
      {view === 'discover' && (
        <MigrationPrompt
          catalog={items}
          installations={installations}
          inventoryReady={installationsLoaded}
          onInstalled={(results) => {
            for (const result of results) notePendingRestart(result.packageName, result.application, result.restartReason)
            announce(t('migrationComplete'))
            void loadInstallations(true)
          }}
          t={t}
        />
      )}
      <main className="dshMarketMain">
        {view === 'discover' ? (
          <DiscoverView
            state={state}
            items={items}
            inventoryReady={installationsLoaded}
            installations={installations}
            inventoryError={installationsError}
            onRetryInventory={() => { void loadInstallations(true) }}
            refreshError={refreshError}
            onRetryRefresh={() => {
              if (state !== undefined) void loadCatalog(state, appliedQuery, selectedCategories, true)
            }}
            metadata={catalog?.metadata}
            query={query}
            categoryOptions={categoryOptions}
            selectedCategories={selectedCategories}
            loading={loading}
            loadingMore={loadingMore}
            mutationPending={mutationPending}
            error={error}
            loadMoreError={loadMoreError}
            partialFailure={partialFailure}
            onQuery={setQuery}
            onSearch={() => state !== undefined && void loadCatalog(state, query, selectedCategories)}
            onRefresh={() => { void loadState(appliedQuery, selectedCategories, true).then(() => loadInstallations(true)) }}
            onToggleCategory={toggleCategory}
            onLoadMore={() => { void loadMore() }}
            hasMore={pageTarget !== undefined}
            onSources={() => selectMarketView('sources')}
            onSelect={openItem}
            incompatibilityOf={incompatibilityOf}
            t={t}
          />
        ) : view === 'installable' ? (
          <InstallableView
            state={state}
            items={installableItems}
            totalItems={installableItems.length}
            query={installableQuery}
            categoryOptions={installableCategoryOptions}
            selectedCategories={installableCategories}
            metadata={installableIndex?.metadata}
            loaded={installableLoaded}
            loading={installableLoading}
            loadingMore={installableLoadingMore}
            hasMore={installableIndex?.nextCursor !== undefined}
            unavailable={installableUnavailable}
            error={installableError}
            operationPending={operationPending}
            onQuery={setInstallableQuery}
            onSearch={() => { void loadInstallable(false, installableQuery, installableCategories) }}
            onRefresh={() => { void loadInstallable(true, appliedInstallableQuery, installableCategories) }}
            onToggleCategory={category => {
              const nextCategories = installableCategories.includes(category)
                ? installableCategories.filter(value => value !== category)
                : [...installableCategories, category]
              void loadInstallable(false, appliedInstallableQuery, nextCategories)
            }}
            onLoadMore={() => {
              if (installableIndex?.nextCursor === undefined) return
              void loadInstallable(false, appliedInstallableQuery, installableCategories, {
                sourceRecordId: installableIndex.source.sourceRecordId,
                cursor: installableIndex.nextCursor,
              })
            }}
            onRetry={() => { void loadInstallable(false, appliedInstallableQuery, installableCategories) }}
            onSources={() => selectMarketView('sources')}
            onInstall={openItem}
            incompatibilityOf={incompatibilityOf}
            t={t}
          />
        ) : view === 'installed' ? (
          <InstalledView
            installations={installations}
            loaded={installationsLoaded}
            loading={installationsLoading}
            unavailable={installationsUnavailable}
            error={installationsError ?? operationError}
            operationPending={operationPending}
            togglingPackage={togglingPackage}
            toggleError={toggleError}
            onUpdate={packageName => { void beginOperationPreview({ action: 'update', packageName }) }}
            onRetry={() => { setToggleError(undefined); void loadInstallations(true) }}
            onToggle={(packageName, enabled) => { void toggleInstallation(packageName, enabled) }}
            onOpenPluginSettings={onOpenPluginSettings}
            onUninstall={packageName => {
              void beginOperationPreview({ action: 'uninstall', packageName })
            }}
            t={t}
          />
        ) : (
          <SourcesView
            state={state}
            catalog={catalog}
            error={mutationError}
            pending={mutationPending}
            adapterGuideHref={catalogAdapterGuideUrl(readLocale())}
            onMutation={mutation => { void mutate(mutation) }}
            onAddStandard={() => setAddOpen(true)}
            t={t}
          />
        )}
      </main>
      {selected !== undefined && (operationPreview === undefined || operationPreview.action === 'install') && (
        <ItemActionModal
          value={selected}
          installation={selectedInstallation === undefined ? undefined : matchingInstallation(selected, installations)}
          inventoryLoading={selectedInventoryLoading}
          inventoryError={selectedInventoryError ?? (selectedInstallation === undefined ? undefined : installationsError)}
          onRetryInventory={() => { if (selectedInstallation !== undefined) void loadInstallations(true); else openItem(selected) }}
          manualInstall={selectedManualInstall}
          incompatible={incompatibilityOf(selected)}
          preview={operationPreview?.action === 'install' ? operationPreview : undefined}
          pending={operationPending}
          operationError={operationError}
          operationDetails={operationErrorDetailsValue}
          executionFailed={operationExecutionFailed}
          desktopActionError={desktopActionError}
          desktopActionPending={desktopActionPending}
          toggling={togglingPackage}
          toggleError={toggleError}
          canOpenTerminal={state?.desktopActions.openTerminal === true}
          verificationHelpHref={installRequirementsUrl(readLocale())}
          notesLocale={readLocale()}
          onClose={closeItem}
          onConfirm={() => { void executePreview() }}
          onOpenTerminal={() => { void openTerminal() }}
          onToggle={(packageName, enabled) => { void toggleInstallation(packageName, enabled) }}
          onUpdate={packageName => { void beginOperationPreview({ action: 'update', packageName }) }}
          onUninstall={packageName => { void beginOperationPreview({ action: 'uninstall', packageName }) }}
          {...(onOpenPackage === undefined ? {} : {
            onOpenPackage: (packageName: string) => { closeItem(); onOpenPackage(packageName) },
          })}
          t={t}
        />
      )}
      {operationPreview !== undefined && (selected === undefined || operationPreview.action !== 'install') && (
        <OperationConfirmModal
          preview={operationPreview}
          notesLocale={readLocale()}
          pending={operationPending}
          error={operationError}
          onCancel={() => {
            if (operationPending) return
            setOperationPreview(undefined)
            setOperationError(undefined)
            setOperationErrorDetailsValue(undefined)
            setOperationExecutionFailed(false)
          }}
          onConfirm={() => { void executePreview() }}
          t={t}
        />
      )}
      {operationNotice !== undefined && (
        <Toast
          key={operationNotice.seq}
          text={operationNotice.text}
          tone="success"
          onDone={() => setOperationNotice(undefined)}
        />
      )}
      <Modal
        open={addOpen}
        className="dshMarketModal dshMarketSourceModal"
        contentClassName="dshMarketModalContent"
        onClose={() => { if (!mutationPending) setAddOpen(false) }}
        title={t('addStandard')}
        closeLabel={t('cancel')}
        description={t('sourceNotice')}
        footer={<div className="dshMarketModalActions">
          <Button variant="ghost" disabled={mutationPending} onClick={() => setAddOpen(false)}>{t('cancel')}</Button>
          <Button
            variant="primary"
            icon={<IconPlusOutlineRegular />}
            disabled={mutationPending || !manifestUrl.trim()}
            onClick={() => {
              void mutate({ action: 'add-standard', manifestUrl: manifestUrl.trim() }).then(succeeded => {
                if (!succeeded) return
                setManifestUrl('')
                setAddOpen(false)
              })
            }}
          >{t('confirmAdd')}</Button>
        </div>}
      >
        <div className="dshMarketModalField">
          <label htmlFor="dsh-market-manifest">{t('standardSource')}</label>
          <Input
            id="dsh-market-manifest"
            value={manifestUrl}
            disabled={mutationPending}
            placeholder={t('manifestPlaceholder')}
            onChange={event => setManifestUrl(event.currentTarget.value)}
          />
          {mutationError !== undefined && <div className="dshMarketError" role="alert">{mutationError}</div>}
        </div>
      </Modal>
    </section>
  )
}

export function MarketSettingsTab({ initialView, readLocale, t }: MarketSettingsTabProps) {
  return <MarketSurface
    {...(initialView === undefined ? {} : { initialView })}
    readLocale={readLocale}
    t={t}
  />
}

/** 产品覆盖：服务端给的是 ISO 时间（UTC，带 Z），直接贴出来看着像差了 8 小时；按本机时区与语言显示。 */
export function formatMarketTime(value: string): string {
  const time = new Date(value)
  return Number.isNaN(time.getTime()) ? value : time.toLocaleString(undefined, { hour12: false })
}

const DOCS_ORIGIN = "https://market.tokensapi.ai"
/**
 * Product overlay: open the plugin docs center in the browser, signed in as this TokensCowork user.
 * Only an address on the docs center itself is opened, whatever the Host answers.
 */
async function openMarketDocs(pluginId?: string): Promise<void> {
  let url = DOCS_ORIGIN + '/docs#/' + (pluginId ?? '')
  try {
    const answer = (await openMarketDocsLink(pluginId)).url
    if (typeof answer === 'string' && answer.startsWith(DOCS_ORIGIN + '/docs')) url = answer
  } catch {
    // Signed out or offline: open the docs center anyway; it asks for the Key itself.
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

function DiscoverView(props: {
  state?: MarketStateResponse | undefined
  items: readonly VisibleItem[]
  inventoryReady: boolean
  installations: readonly MarketInstallationView[]
  inventoryError?: string | undefined
  onRetryInventory: () => void
  refreshError?: string | undefined
  onRetryRefresh: () => void
  metadata: MarketCatalogResponse['metadata']
  query: string
  categoryOptions: readonly string[]
  selectedCategories: readonly string[]
  loading: boolean
  loadingMore: boolean
  mutationPending: boolean
  error?: string | undefined
  loadMoreError?: string | undefined
  partialFailure: boolean
  hasMore: boolean
  onQuery: (value: string) => void
  onSearch: () => void
  onRefresh: () => void
  onToggleCategory: (category: string) => void
  onLoadMore: () => void
  onSources: () => void
  onSelect: (value: VisibleItem) => void
  incompatibilityOf?: (value: VisibleItem) => MarketCompatibilityIssue | undefined
  t: MarketSettingsTabProps['t']
}) {
  const noSources = props.state !== undefined && !props.state.sources.some(source => source.enabled)
  if (noSources) return (
    <div className="dshMarketEmpty">
      <div className="dshMarketEmptyIcon"><IconGlobeOutlineRegular size={24} /></div>
      <h2>{props.t('emptyTitle')}</h2>
      <p>{props.t('emptyBody')}</p>
      <Button variant="primary" icon={<IconSettingsOutlineRegular />} onClick={props.onSources}>{props.t('chooseSources')}</Button>
    </div>
  )
  return (
    <div className="dshMarketContent">
      {props.metadata !== undefined && (
        <div className="dshMarketIndexMeta" role="status">
          <span>{props.t('scannedAt')}: {formatMarketTime(props.metadata.scannedAt)}</span>
          <span>{props.t('cacheExpiresAt')}: {formatMarketTime(props.metadata.expiresAt)}</span>
          {props.metadata.providerRevision !== undefined && (
            <span>{props.t('providerRevision')}: {props.metadata.providerRevision}</span>
          )}
          <span>{props.metadata.cacheStatus === 'fresh' ? props.t('freshScan') : props.t('cachedScan')}</span>
        </div>
      )}
      <form className="dshMarketToolbar" onSubmit={event => { event.preventDefault(); props.onSearch() }}>
        <Input
          className="dshMarketSearch"
          icon={<IconSearchOutlineRegular />}
          value={props.query}
          disabled={props.mutationPending}
          placeholder={props.t('search')}
          onChange={event => props.onQuery(event.currentTarget.value)}
        />
        <Button type="submit" variant="primary" disabled={props.mutationPending} icon={<IconSearchOutlineRegular />}>{props.t('searchAction')}</Button>
        <Tooltip label={props.t('refresh')}>
          <Button
            type="button"
            size="sm"
            variant="toolbar"
            aria-label={props.t('refresh')}
            disabled={props.loading || props.loadingMore || props.mutationPending}
            icon={<IconRefreshOutlineRegular />}
            onClick={props.onRefresh}
          />
        </Tooltip>
        <Pill>{props.items.length}</Pill>
      </form>
      {props.categoryOptions.length > 0 && (
        <div className="dshMarketCategories" role="group" aria-label={props.t('categories')}>
          <span>{props.t('categories')}</span>
          {props.categoryOptions.map(category => (
            <Pill
              key={category}
              active={props.selectedCategories.includes(category)}
              aria-pressed={props.selectedCategories.includes(category)}
              disabled={props.mutationPending}
              onClick={() => props.onToggleCategory(category)}
            >{category}</Pill>
          ))}
        </div>
      )}
      {props.inventoryError !== undefined && <div className="dshMarketBanner" role="alert">
        <StateDot state="warning" /><span>{props.inventoryError}</span>
        <Button variant="outline" size="sm" onClick={props.onRetryInventory}>{props.t('retry')}</Button>
      </div>}
      {props.refreshError !== undefined && <div className="dshMarketBanner" role="alert">
        <StateDot state="warning" /><span>{props.refreshError}</span>
        <Button variant="outline" size="sm" onClick={props.onRetryRefresh}>{props.t('retry')}</Button>
      </div>}
      {props.partialFailure && <div className="dshMarketBanner" role="status"><StateDot state="warning" />{props.t('partialFailure')}</div>}
      {props.error !== undefined && (
        <div className="dshMarketEmpty" role="alert">
          <StateDot state="error" size={14} />
          <h2>{props.t('catalogError')}</h2><p>{props.error}</p>
          <Button variant="outline" icon={<IconRefreshOutlineRegular />} onClick={props.onRefresh}>{props.t('retry')}</Button>
        </div>
      )}
      {props.error === undefined && props.loading && props.items.length === 0 && (
        <div className="dshMarketEmpty"><StateDot state="ongoing" size={16} /><p>{props.t('loading')}</p></div>
      )}
      {props.error === undefined && !props.loading && props.items.length === 0 && (
        <div className="dshMarketEmpty"><h2>{props.t('noResults')}</h2></div>
      )}
      <div className="dshMarketGrid">
        {props.items.map(value => <PluginCard key={`${value.source.sourceRecordId}:${value.item.id}`} value={value} installed={props.inventoryReady ? matchingInstallation(value, props.installations) ?? false : undefined} incompatible={props.incompatibilityOf?.(value)} onClick={() => props.onSelect(value)} t={props.t} />)}
      </div>
      {(props.hasMore || props.loadMoreError !== undefined) && (
        <div className="dshMarketPagination">
          {props.loadMoreError !== undefined && <div className="dshMarketPaginationError" role="status">{props.loadMoreError}</div>}
          {props.hasMore && (
            <Button
              type="button"
              variant="outline"
              disabled={props.loading || props.loadingMore || props.mutationPending}
              onClick={props.onLoadMore}
            >{props.loadingMore ? props.t('loadingMore') : props.t('loadMore')}</Button>
          )}
        </div>
      )}
    </div>
  )
}

function InstallableView(props: {
  state?: MarketStateResponse | undefined
  items: readonly VisibleItem[]
  totalItems: number
  query: string
  categoryOptions: readonly string[]
  selectedCategories: readonly string[]
  metadata: MarketInstallableResponse['metadata'] | undefined
  loaded: boolean
  loading: boolean
  loadingMore: boolean
  hasMore: boolean
  unavailable: boolean
  error?: string | undefined
  operationPending: boolean
  onQuery: (value: string) => void
  onSearch: () => void
  onRefresh: () => void
  onToggleCategory: (category: string) => void
  onLoadMore: () => void
  onRetry: () => void
  onSources: () => void
  onInstall: (value: VisibleItem) => void
  incompatibilityOf?: (value: VisibleItem) => MarketCompatibilityIssue | undefined
  t: MarketSettingsTabProps['t']
}) {
  const noSources = props.state !== undefined && !props.state.sources.some(source => source.enabled)
  if (noSources) return (
    <div className="dshMarketEmpty">
      <div className="dshMarketEmptyIcon"><IconGlobeOutlineRegular size={24} /></div>
      <h2>{props.t('emptyTitle')}</h2>
      <p>{props.t('emptyBody')}</p>
      <Button variant="primary" icon={<IconSettingsOutlineRegular />} onClick={props.onSources}>{props.t('chooseSources')}</Button>
    </div>
  )
  if (props.unavailable) return (
    <div className="dshMarketEmpty" role="status">
      <StateDot state="warning" size={16} />
      <h2>{props.t('desktopRequiredTitle')}</h2>
      <p>{props.t('desktopUnavailable')}</p>
    </div>
  )
  if (props.loading) return (
    <div className="dshMarketEmpty"><StateDot state="ongoing" size={16} /><p>{props.t('scanningInstallable')}</p></div>
  )
  if (!props.loaded && props.error !== undefined) return (
    <div className="dshMarketEmpty" role="alert">
      <StateDot state="error" size={14} />
      <h2>{props.t('installableError')}</h2>
      <Button variant="outline" icon={<IconRefreshOutlineRegular />} onClick={props.onRetry}>{props.t('retry')}</Button>
    </div>
  )
  if (!props.loaded) return (
    <div className="dshMarketEmpty"><StateDot state="ongoing" size={16} /><p>{props.t('scanningInstallable')}</p></div>
  )
  return (
    <div className="dshMarketContent">
      <div className="dshMarketSectionHead">
        <div><h2>{props.t('installable')}</h2><p>{props.t('installableBody')}</p></div>
        <Button
          variant="outline"
          size="sm"
          disabled={props.loading || props.operationPending}
          icon={<IconRefreshOutlineRegular />}
          onClick={props.onRefresh}
        >{props.t('rescanInstallable')}</Button>
      </div>
      {props.metadata !== undefined && (
        <div className="dshMarketIndexMeta" role="status">
          <span>{props.t('scannedAt')}: {formatMarketTime(props.metadata.scannedAt)}</span>
          {props.metadata.providerRevision !== undefined && (
            <span>{props.t('providerRevision')}: {props.metadata.providerRevision}</span>
          )}
          <span>{props.metadata.cacheStatus === 'fresh' ? props.t('freshScan') : props.t('cachedScan')}</span>
        </div>
      )}
      <form className="dshMarketToolbar" onSubmit={event => { event.preventDefault(); props.onSearch() }}>
        <Input
          className="dshMarketSearch"
          icon={<IconSearchOutlineRegular />}
          value={props.query}
          disabled={props.operationPending}
          placeholder={props.t('search')}
          onChange={event => props.onQuery(event.currentTarget.value)}
        />
        <Button
          type="submit"
          variant="primary"
          disabled={props.operationPending}
          icon={<IconSearchOutlineRegular />}
        >{props.t('searchAction')}</Button>
        <Pill>{props.totalItems}</Pill>
      </form>
      {props.categoryOptions.length > 0 && (
        <div className="dshMarketCategories" role="group" aria-label={props.t('categories')}>
          <span>{props.t('categories')}</span>
          {props.categoryOptions.map(category => (
            <Pill
              key={category}
              active={props.selectedCategories.includes(category)}
              aria-pressed={props.selectedCategories.includes(category)}
              disabled={props.operationPending}
              onClick={() => props.onToggleCategory(category)}
            >{category}</Pill>
          ))}
        </div>
      )}
      {props.error !== undefined && (
        <div className="dshMarketBanner" role="alert">
          <StateDot state="error" />
          <span>{props.error}</span>
        </div>
      )}
      {props.items.length === 0 && !props.hasMore && (
        <div className="dshMarketEmpty"><h2>{props.t('noInstallable')}</h2><p>{props.t('noInstallableBody')}</p></div>
      )}
      <div className="dshMarketGrid">
        {props.items.map(value => (
          <PluginCard
            key={`${value.source.sourceRecordId}:${value.item.id}`}
            value={value}
            actionLabel={props.incompatibilityOf?.(value) === undefined ? props.t('install') : undefined}
            incompatible={props.incompatibilityOf?.(value)}
            disabled={props.operationPending}
            onClick={() => props.onInstall(value)}
            t={props.t}
          />
        ))}
      </div>
      {props.hasMore && (
        <div className="dshMarketPagination">
          <Button
            type="button"
            variant="outline"
            disabled={props.operationPending || props.loadingMore}
            onClick={props.onLoadMore}
          >{props.loadingMore ? props.t('loadingMore') : props.t('loadMore')}</Button>
        </div>
      )}
    </div>
  )
}

function InstalledView(props: {
  installations: readonly MarketInstallationView[]
  loaded: boolean
  loading: boolean
  unavailable: boolean
  error?: string | undefined
  operationPending: boolean
  togglingPackage?: string | undefined
  toggleError?: string | undefined
  onRetry: () => void
  onToggle: (packageName: string, enabled: boolean) => void
  onUpdate?: ((packageName: string) => void) | undefined
  onUninstall: (packageName: string) => void
  onOpenPluginSettings?: (() => void) | undefined
  t: MarketSettingsTabProps['t']
}) {
  if (props.unavailable) return (
    <div className="dshMarketEmpty" role="status">
      <StateDot state="warning" size={16} />
      <h2>{props.t('desktopRequiredTitle')}</h2>
      <p>{props.t('desktopUnavailable')}</p>
      <Button variant="outline" onClick={props.onRetry}>{props.t('retry')}</Button>
    </div>
  )
  if (!props.loaded && props.loading) return (
    <div className="dshMarketEmpty"><StateDot state="ongoing" size={16} /><p>{props.t('loadingInstallations')}</p></div>
  )
  if (!props.loaded && props.error !== undefined) return (
    <div className="dshMarketEmpty" role="alert">
      <StateDot state="error" size={14} />
      <h2>{props.t('installationsError')}</h2>
      <Button variant="outline" icon={<IconRefreshOutlineRegular />} onClick={props.onRetry}>{props.t('retry')}</Button>
    </div>
  )
  return (
    <div className="dshMarketContent">
      <div className="dshMarketSectionHead">
        <div><h2>{props.t('installed')}</h2><p>{props.t('installedBody')}</p></div>
        <div className="dshMarketSectionActions">
          {props.onOpenPluginSettings !== undefined && (
            <Button variant="outline" size="sm" onClick={props.onOpenPluginSettings}>{props.t('builtinPluginSettings')}</Button>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={props.loading || props.operationPending ||
              (!props.error && !props.toggleError && !hasUpdateTargets(props.installations))}
            icon={<IconRefreshOutlineRegular />}
            onClick={props.onRetry}
          >{props.loading ? props.t('checkingUpdates') : props.t('checkUpdates')}</Button>
        </div>
      </div>
      {props.error !== undefined && <div className="dshMarketBanner" role="alert"><StateDot state="error" />{props.error}</div>}
      {props.toggleError !== undefined && <div className="dshMarketBanner" role="alert"><StateDot state="error" />{props.toggleError}</div>}
      {props.installations.length === 0 ? (
        <div className="dshMarketEmpty"><h2>{props.t('noInstalled')}</h2><p>{props.t('noInstalledBody')}</p></div>
      ) : (
        <div className="dshMarketReceipts">
          {props.installations.map(installation => (
            <InstallationCard
              key={installation.packageName}
              installation={installation}
              operationPending={props.operationPending}
              toggling={props.togglingPackage === installation.packageName}
              onToggle={props.onToggle}
              onUpdate={props.onUpdate}
              onUninstall={props.onUninstall}
              t={props.t}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function InstallationCard(props: {
  installation: MarketInstallationView
  operationPending: boolean
  toggling: boolean
  onToggle: (packageName: string, enabled: boolean) => void
  onUpdate?: ((packageName: string) => void) | undefined
  onUninstall: (packageName: string) => void
  t: MarketSettingsTabProps['t']
}) {
  const { installation } = props
  const packageName = installation.packageName
  const broken = installation.error !== undefined
  const readOnly = !installation.toggleable && !installation.removable
  return (
    <article className="dshMarketReceipt">
      <div className="dshMarketReceiptMain">
        <div className="dshMarketReceiptTitle">
          <StateDot state={broken ? 'error' : installation.enabled ? 'done' : 'idle'} size={10} />
          <h3>{packageName}</h3>
          {readOnly && <Pill>{props.t('immutablePlugin')}</Pill>}
          <Pill>{props.t(broken ? 'brokenPlugin' : installation.enabled ? 'activePlugin' : 'disabledPlugin')}</Pill>
        </div>
        <div className="dshMarketReceiptMeta">
          {installation.version !== undefined && <span>{props.t('pluginVersion')}: {installation.version}</span>}
          {installation.updateStatus !== undefined && <span>{props.t(installation.updateStatus === 'available'
            ? 'updateAvailable'
            : installation.updateStatus === 'current'
              ? 'upToDate'
              : installation.updateStatus === 'incompatible'
                ? 'updateIncompatible'
                : installation.updateStatus === 'failed' ? 'updateCheckFailed' : 'updateUnavailable')}{installation.updateStatus === 'available' && ' → ' + installation.updateVersion}</span>}
          {installation.updateStatus === 'incompatible' && installation.updateIncompatible !== undefined && (
            <span>{incompatibilityReason(installation.updateIncompatible, props.t, 'updateIncompatibleReason')}</span>
          )}
          {installation.error !== undefined && <span>{installation.error}</span>}
        </div>
      </div>
      <div className="dshMarketReceiptActions">
        {installation.updateStatus === 'available' && installation.removable && props.onUpdate !== undefined && <Button
          variant="primary"
          size="sm"
          disabled={props.operationPending || props.toggling}
          aria-label={`${props.t('updatePlugin')}: ${packageName}`}
          onClick={() => props.onUpdate?.(packageName)}
        >{props.t('updatePlugin')}</Button>}
        {installation.toggleable && <Switch
          label={`${props.t('enablePlugin')}: ${packageName}`}
          checked={installation.enabled}
          disabled={props.operationPending || props.toggling}
          onChange={enabled => props.onToggle(packageName, enabled)}
        />}
        {installation.removable && <Button
          variant="outline"
          size="sm"
          aria-label={`${props.t('uninstall')}: ${packageName}`}
          disabled={props.operationPending || props.toggling}
          icon={<IconTrashOutlineRegular />}
          onClick={() => props.onUninstall(packageName)}
        >{props.t('uninstall')}</Button>}
      </div>
    </article>
  )
}

function sourceDisplayLabel(source: MarketSourceView): string {
  const attribution = source.attribution?.name
  return attribution === undefined || attribution === source.name
    ? source.name
    : `${source.name} · ${attribution}`
}

function safeHttpsExternalHref(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || (url.port && url.port !== '443')) {
      return undefined
    }
    return url.href
  } catch {
    return undefined
  }
}

function PluginCard({ value, installed, incompatible, actionLabel, disabled = false, onClick, t }: {
  value: VisibleItem
  installed?: MarketInstallationView | false | undefined
  /** TokensCowork: the Host refuses this item's install target; the card says so instead of offering it. */
  incompatible?: MarketCompatibilityIssue | undefined
  actionLabel?: string | undefined
  disabled?: boolean
  onClick: () => void
  t: MarketSettingsTabProps['t']
}) {
  const publisher = value.item.publisher?.name ?? value.source.name
  const updatable = installed !== undefined && installed !== false && installed.removable && installed.updateStatus === 'available'
  // Only an item that is not installed is blocked; an installed one keeps its own state and update badge.
  const blocked = incompatible !== undefined && (installed === undefined || installed === false)
  const installable = installed === false && !blocked
  return (
    <button
      type="button"
      className="dshMarketCard"
      data-state={installed === undefined ? (blocked ? 'incompatible' : undefined) : installed === false ? (blocked ? 'incompatible' : 'install') : updatable ? 'update' : 'installed'}
      aria-haspopup="dialog"
      aria-label={actionLabel === undefined ? undefined : `${actionLabel}: ${value.item.displayName}`}
      disabled={disabled}
      onClick={onClick}
    >
      <div className="dshMarketCardTop">
        <PluginIcon item={value.item} />
        <div className="dshMarketCardName"><strong>{value.item.displayName}</strong><span>{publisher}</span></div>
        {installable && <span className="dshMarketCardMark" aria-hidden="true" data-mark="install"><IconPlusOutlineRegular /></span>}
        {updatable && <span className="dshMarketCardMark" aria-hidden="true" data-mark="update"><IconRefreshOutlineRegular /></span>}
        {installed !== undefined && installed !== false && installed.removable && !updatable && (
          <span className="dshMarketCardMark" aria-hidden="true" data-mark="installed"><IconCheckOutlineRegular /></span>
        )}
      </div>
      <p className="dshMarketSummary">{value.item.summary}</p>
      <div className="dshMarketTags">
        <span className="dshMarketDocsLink" title={t('openDocs')} onClick={event => { event.stopPropagation(); void openMarketDocs(value.item.id) }}>
          <Pill>{t('docsLabel')}: TokensCowork</Pill>
        </span>
        {actionLabel !== undefined && <Pill>{actionLabel}</Pill>}
        {value.stale && <Pill>{t('stale')}</Pill>}
        {value.item.categories?.slice(0, 2).map(category => <Pill key={category}>{category}</Pill>)}
        {installable && <Pill className="dshMarketInstallableBadge">{t('installable')}</Pill>}
        {blocked && incompatible !== undefined && <Pill title={incompatibilityReason(incompatible, t)}>{t('incompatible')}</Pill>}
        {updatable && <Pill className="dshMarketUpdatableBadge">{t('updateAvailable')}</Pill>}
        {installed !== undefined && installed !== false && installed.removable && !updatable && <Pill className="dshMarketInstalledBadge">{t('installed')}</Pill>}
      </div>
    </button>
  )
}

function SourceAttribution({ attribution }: {
  attribution: NonNullable<MarketSourceView['attribution']>
}) {
  const href = safeHttpsExternalHref(attribution.url)
  return (
    <div className="dshMarketSourceAttribution">
      {href === undefined
        ? <span>{attribution.name}</span>
        : <a href={href} target="_blank" rel="noopener noreferrer">{attribution.name}</a>}
      {attribution.notice !== undefined && <span>{attribution.notice}</span>}
    </div>
  )
}

function ItemSourceRow({ source, t }: {
  source: MarketSourceView
  t: MarketSettingsTabProps['t']
}) {
  const label = sourceDisplayLabel(source)
  const href = safeHttpsExternalHref(source.homepage)
    ?? safeHttpsExternalHref(source.attribution?.url)
  return (
    <div className="dshMarketItemSourceRow">
      <span>{t('source')}:</span>
      {href === undefined
        ? <span>{label}</span>
        : (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`${t('source')}: ${label}`}
          >
            {label} <IconRightUpOutlineRegular size={12} />
          </a>
        )}
    </div>
  )
}

function SourcesView({ state, catalog, error, pending, adapterGuideHref, onMutation, onAddStandard, t }: {
  state?: MarketStateResponse | undefined
  catalog?: MarketCatalogResponse | undefined
  error?: string | undefined
  pending: boolean
  adapterGuideHref: string
  onMutation: (mutation: MarketSourceMutation) => void
  onAddStandard: () => void
  t: MarketSettingsTabProps['t']
}) {
  const selectedKeys = new Set(state?.sources.map(source => source.builtInProviderKey).filter(Boolean))
  const available = state?.builtIns.filter(provider => !selectedKeys.has(provider.key)) ?? []
  return (
    <div className="dshMarketContent">
      <div className="dshMarketSectionHead">
        <div><h2>{t('sources')}</h2></div>
        {void onAddStandard}
        {/* 产品覆盖：目录源由产品预置，不开放手动添加。 */}
      </div>
      {void adapterGuideHref}
      {/* 产品覆盖：固定官方源无需显示合作与接入说明。 */}
      {error !== undefined && <div className="dshMarketBanner" role="alert"><StateDot state="error" />{error}</div>}
      <div className="dshMarketSources" role="radiogroup" aria-label={t('sourceSelection')}>
        {state?.sources.map((source, index, sources) => (
          <SourceRow
            key={source.sourceRecordId}
            source={source}
            result={catalog?.results.find(result => result.source.sourceRecordId === source.sourceRecordId)}
            pending={pending}
            canMoveUp={index > 0}
            canMoveDown={index < sources.length - 1}
            onMoveUp={() => onMutation({ action: 'move', sourceRecordId: source.sourceRecordId, direction: 'up' })}
            onMoveDown={() => onMutation({ action: 'move', sourceRecordId: source.sourceRecordId, direction: 'down' })}
            onSelect={() => {
              if (!source.enabled) onMutation({ action: 'select', sourceRecordId: source.sourceRecordId })
            }}
            onRemove={() => onMutation({ action: 'remove', sourceRecordId: source.sourceRecordId })}
            t={t}
          />
        ))}
      </div>
      {available.length > 0 && <div className="dshMarketSources dshMarketAvailableSources">
        {available.map(provider => (
          <AvailableSource
            key={provider.key}
            provider={provider}
            pending={pending}
            onAdd={() => onMutation({ action: 'add-builtin', key: provider.key })}
            t={t}
          />
        ))}
      </div>}
    </div>
  )
}

function SourceRow({ source, result, pending, canMoveUp, canMoveDown, onMoveUp, onMoveDown, onSelect, onRemove, t }: {
  source: MarketSourceView
  result?: MarketCatalogSourceResult | undefined
  pending: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  onMoveUp: () => void
  onMoveDown: () => void
  onSelect: () => void
  onRemove: () => void
  t: MarketSettingsTabProps['t']
}) {
  const endpointHost = (() => {
    try { return new URL(source.endpoint).host }
    catch { return source.endpoint }
  })()
  const resultLabel = result === undefined
    ? t('notChecked')
    : result.error !== undefined && result.snapshot === undefined
      ? t('unavailable')
      : result.stale
        ? t('lastStale')
        : t('available')
  const resultState = result === undefined
    ? 'ongoing'
    : result.error !== undefined && result.snapshot === undefined
      ? 'error'
      : result.stale
        ? 'warning'
        : 'done'
  return (
    <div className="dshMarketSource">
      <div>
        <h3>{source.name}{source.partnership && <Pill>{t('partner')}</Pill>}</h3>
        <p>{source.description ?? source.endpoint}</p>
        {source.attribution !== undefined && <SourceAttribution attribution={source.attribution} />}
        <div className="dshMarketSourceMeta">
          {source.attribution === undefined && <span>{source.providerId}</span>}
          <span>{endpointHost}</span>
          <span>{source.registrationKind === 'built-in' ? t('builtIn') : t('standardAdapter')}</span>
          <span><StateDot state={resultState} size={10} />{resultLabel}</span>
        </div>
      </div>
      <div className="dshMarketSourceActions">
        <Tooltip label={t('moveUp')}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('moveUp')}
            disabled={pending || !canMoveUp}
            icon={<IconChevronUpOutlineRegular size={14} />}
            onClick={onMoveUp}
          />
        </Tooltip>
        <Tooltip label={t('moveDown')}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('moveDown')}
            disabled={pending || !canMoveDown}
            icon={<IconChevronDownOutlineRegular size={14} />}
            onClick={onMoveDown}
          />
        </Tooltip>
        <Button
          variant="outline"
          size="sm"
          role="radio"
          aria-checked={source.enabled}
          disabled={pending}
          icon={source.enabled ? <IconCheckOutlineRegular /> : undefined}
          onClick={onSelect}
        >{source.enabled ? t('selectedSource') : t('selectSource')}</Button>
        {void onRemove}
        {/* 产品覆盖：官方目录源不可删除。 */}
      </div>
    </div>
  )
}

function AvailableSource({ provider, pending, onAdd, t }: {
  provider: MarketBuiltInProvider
  pending: boolean
  onAdd: () => void
  t: MarketSettingsTabProps['t']
}) {
  return (
    <div className="dshMarketSource">
      <div>
        <h3>{provider.name}{provider.partnership && <Pill>{t('partner')}</Pill>}</h3>
        <p>{provider.description}</p>
        <SourceAttribution attribution={provider.attribution} />
      </div>
      <Button variant="outline" size="sm" disabled={pending} icon={<IconPlusOutlineRegular />} onClick={onAdd}>{t('add')}</Button>
    </div>
  )
}

/** Product overlay: which plugin and version range a release-notes request names. */
interface PluginNotesRequest {
  readonly itemId?: string
  readonly packageName?: string
  readonly from?: string
  readonly to: string
}

type PluginNotesState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly items: readonly MarketPluginNote[] }
  | { readonly status: 'failed' }

const PLUGIN_NOTES_TIMEOUT_MS = 15000

/** Product overlay: the notes for one request; any failure or a timeout settles as 'failed'. */
function usePluginNotes(request: PluginNotesRequest): PluginNotesState {
  const key = JSON.stringify([request.itemId ?? '', request.packageName ?? '', request.from ?? '', request.to])
  const [state, setState] = useState<{ readonly key: string; readonly value: PluginNotesState }>({ key: '', value: { status: 'loading' } })
  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), PLUGIN_NOTES_TIMEOUT_MS)
    void (async () => {
      try {
        const response = await readMarketPluginNotes(request, controller.signal)
        if (controller.signal.aborted || !Array.isArray(response?.items)) throw new Error('plugin notes unavailable')
        if (!cancelled) setState({ key, value: { status: 'ready', items: response.items } })
      } catch {
        if (!cancelled) setState({ key, value: { status: 'failed' } })
      } finally {
        clearTimeout(timer)
      }
    })()
    return () => {
      cancelled = true
      clearTimeout(timer)
      controller.abort()
    }
  }, [key])
  return state.key === key ? state.value : { status: 'loading' }
}

/** Product overlay: what the plugin details ask for: the pending update's range, else the current or latest version. */
function detailNotesRequest(value: VisibleItem, installation: MarketInstallationView | undefined): PluginNotesRequest | undefined {
  const itemId = value.item.id
  if (installation?.version !== undefined) {
    return installation.updateStatus === 'available' && installation.updateVersion !== undefined && installation.updateVersion !== installation.version
      ? { itemId, from: installation.version, to: installation.updateVersion }
      : { itemId, to: installation.version }
  }
  return value.item.latestVersion === undefined ? undefined : { itemId, to: value.item.latestVersion }
}

/** Product overlay: a publication time as a local calendar date, or nothing when it cannot be read. */
function pluginNoteDate(value: string | null): string | undefined {
  if (value === null) return undefined
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return undefined
  const pad = (part: number) => String(part).padStart(2, '0')
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
}

/** Product overlay: **bold** and \u0060code\u0060 inside one line, everything else as text. */
function pluginNoteInline(text: string) {
  return text.split(/(\*\*[^*\n]+\*\*|\u0060[^\u0060\n]+\u0060)/u).filter(part => part !== '').map((part, index) =>
    part.length > 4 && part.startsWith('**') && part.endsWith('**')
      ? <strong key={index}>{part.slice(2, -2)}</strong>
      : part.length > 2 && part.startsWith('\u0060') && part.endsWith('\u0060')
        ? <code key={index}>{part.slice(1, -1)}</code>
        : part)
}

type PluginNoteBlock =
  | { readonly kind: 'paragraph'; readonly lines: string[] }
  | { readonly kind: 'list'; readonly items: { text: string; nested: boolean }[] }

/** Product overlay: the safe subset (paragraphs, "- " lists, **bold**, \u0060code\u0060) as React nodes; HTML stays text. */
function PluginNoteText({ text }: { text: string }) {
  const blocks: PluginNoteBlock[] = []
  let current: PluginNoteBlock | undefined
  for (const raw of text.replace(/\r\n?/gu, '\n').split('\n')) {
    const line = raw.trimEnd()
    if (line.trim() === '') {
      current = undefined
      continue
    }
    const item = /^(\s*)[-*+]\s+(.*)$/u.exec(line)
    if (item !== null) {
      if (current?.kind !== 'list') {
        current = { kind: 'list', items: [] }
        blocks.push(current)
      }
      current.items.push({ text: item[2] ?? '', nested: (item[1] ?? '').length >= 2 })
      continue
    }
    const lastItem = current?.kind === 'list' ? current.items[current.items.length - 1] : undefined
    if (lastItem !== undefined && /^\s/u.test(line)) {
      lastItem.text += ' ' + line.trim()
      continue
    }
    if (current?.kind !== 'paragraph') {
      current = { kind: 'paragraph', lines: [] }
      blocks.push(current)
    }
    current.lines.push(line.trim())
  }
  return (
    <div className="dshMarketNoteText">
      {blocks.map((block, index) => block.kind === 'list'
        ? <ul key={index}>{block.items.map((entry, position) => (
            <li key={position} className={entry.nested ? 'dshMarketNoteNested' : undefined}>{pluginNoteInline(entry.text)}</li>
          ))}</ul>
        : <p key={index}>{pluginNoteInline(block.lines.join('\n'))}</p>)}
    </div>
  )
}

/** Product overlay: one version's entry, in the interface language when there is one, else the other with a note. */
function PluginNoteEntry({ note, language, t }: {
  note: MarketPluginNote
  language: 'zh' | 'en'
  t: MarketSettingsTabProps['t']
}) {
  const own = note[language]?.trim() || undefined
  const other = note[language === 'zh' ? 'en' : 'zh']?.trim() || undefined
  const text = own ?? other
  const date = pluginNoteDate(note.publishedAt)
  return (
    <li className="dshMarketNote">
      <div className="dshMarketNoteHead">
        <strong>{'v' + note.version}</strong>
        {date !== undefined && <span>{date}</span>}
        {own === undefined && other !== undefined && <span className="dshMarketNoteLanguage">{t('notesOtherLanguage')}</span>}
      </div>
      {text === undefined ? <p className="dshMarketNotesMuted">{t('notesEmpty')}</p> : <PluginNoteText text={text} />}
    </li>
  )
}

/**
 * Product overlay: "What's New" for a plugin, newest version first. In the details it folds
 * past a few lines and can be expanded; in the update confirmation it scrolls in place.
 */
function PluginNotes({ request, locale, collapsible = false, t }: {
  request: PluginNotesRequest
  locale: string | undefined
  collapsible?: boolean
  t: MarketSettingsTabProps['t']
}) {
  const state = usePluginNotes(request)
  const language = (locale ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
  const body = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  useLayoutEffect(() => {
    const element = body.current
    if (!collapsible || expanded || element === null) return
    const measure = () => setOverflowing(element.scrollHeight > element.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [collapsible, expanded, state])
  const title = request.from === undefined
    ? t('notesTitle').replace('{version}', request.to)
    : t('notesTitleRange').replace('{from}', request.from).replace('{to}', request.to)
  const bodyClass = 'dshMarketNotesBody' + (collapsible ? (expanded ? '' : ' dshMarketNotesCollapsed') : ' dshMarketNotesScroll')
  return (
    <section className="dshMarketNotes" aria-label={title} data-state={state.status}>
      <h3>{title}</h3>
      <div ref={body} className={bodyClass} aria-live="polite">
        {state.status === 'loading'
          ? <p className="dshMarketNotesMuted">{t('notesLoading')}</p>
          : state.status === 'failed'
            ? <p className="dshMarketNotesMuted">{t('notesUnavailable')}</p>
            : state.items.length === 0
              ? <p className="dshMarketNotesMuted">{t('notesEmpty')}</p>
              : <ol className="dshMarketNotesList">{state.items.map(note => (
                  <PluginNoteEntry key={note.version} note={note} language={language} t={t} />
                ))}</ol>}
      </div>
      {collapsible && (expanded || overflowing) && (
        <Button variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
          {expanded ? t('notesCollapse') : t('notesExpand')}
        </Button>
      )}
    </section>
  )
}

function OperationFacts({ operation, showExpiry = true, t }: {
  operation: MarketOperationPreviewResponse
  showExpiry?: boolean
  t: MarketSettingsTabProps['t']
}) {
  return (
    <dl className="dshMarketOperationFacts">
      <div><dt>{t('plugin')}</dt><dd>{operation.displayName}</dd></div>
      <div><dt>{t('package')}</dt><dd>{operation.packageName}</dd></div>
      {operation.updateFrom !== undefined && <div><dt>{t('pluginVersion')}</dt><dd>{operation.updateFrom}</dd></div>}
      {operation.version !== undefined && <div><dt>{t('exactVersion')}</dt><dd>{operation.version}</dd></div>}
      <div><dt>{t('profile')}</dt><dd>{operation.profileName}</dd></div>
      {showExpiry && <div><dt>{t('previewExpires')}</dt><dd>{formatMarketTime(operation.expiresAt)}</dd></div>}
    </dl>
  )
}

function OperationConfirmModal({ preview, pending, error, onCancel, onConfirm, notesLocale, t }: {
  preview: MarketOperationPreviewResponse
  pending: boolean
  error?: string | undefined
  onCancel: () => void
  onConfirm: () => void
  notesLocale?: string | undefined
  t: MarketSettingsTabProps['t']
}) {
  const updating = preview.action === 'update'
  const installing = preview.action !== 'uninstall'
  const title = installing
    ? (updating ? t('confirmUpdateTitle') : t('confirmInstallTitle'))
    : t('confirmUninstallTitle')
  const description = installing
    ? (updating ? t('confirmUpdateBody') : t('confirmInstallBody'))
    : t('confirmUninstallBody')
  const confirmLabel = pending
    ? installing
      ? (updating ? t('updating') : t('installing'))
      : t('uninstalling')
    : installing
      ? (updating ? t('confirmUpdate') : t('confirmInstall'))
      : t('confirmUninstall')
  return (
    <Modal
      open
      className="dshMarketModal dshMarketConfirmModal"
      contentClassName="dshMarketModalContent"
      onClose={onCancel}
      closeLabel={t('cancel')}
      title={title}
      description={description}
      footer={<div className="dshMarketModalActions">
        <Button variant="ghost" disabled={pending} onClick={onCancel}>{t('cancel')}</Button>
        <Button
          variant="primary"
          disabled={pending}
          icon={installing ? <IconDownloadOutlineRegular /> : <IconTrashOutlineRegular />}
          onClick={onConfirm}
        >{confirmLabel}</Button>
      </div>}
    >
      <div className="dshMarketOperationReview">
        <OperationFacts operation={preview} t={t} />
        {updating && preview.updateFrom !== undefined && preview.version !== undefined && <PluginNotes
          request={{ packageName: preview.packageName, from: preview.updateFrom, to: preview.version }}
          locale={notesLocale}
          t={t}
        />}
        {installing && <div className="dshMarketOperationWarning"><StateDot state="warning" size={12} /><span>{t('operationWarning')}</span></div>}
        {installing && (
          <div className="dshMarketOperationWarning">
            <StateDot state="warning" size={12} />
            <span>
              {t('operationRiskBeforeContact')}
              <a href={DSH_DESKTOP_ISSUES_URL} target="_blank" rel="noopener noreferrer">{t('contactUs')}</a>
              {t('operationRiskAfterContact')}
            </span>
          </div>
        )}
        {pending && <div className="dshMarketOperationProgress" role="status"><StateDot state="ongoing" size={12} />{confirmLabel}</div>}
        {error !== undefined && <div className="dshMarketError" role="alert">{error}</div>}
      </div>
    </Modal>
  )
}

function ItemActionModal({
  value,
  installation,
  inventoryLoading,
  inventoryError,
  manualInstall,
  incompatible,
  preview,
  pending,
  operationError,
  operationDetails,
  executionFailed,
  desktopActionError,
  desktopActionPending,
  toggling,
  toggleError,
  canOpenTerminal,
  verificationHelpHref,
  onClose,
  onConfirm,
  onOpenTerminal,
  onToggle,
  onUninstall,
  onUpdate,
  onRetryInventory,
  onOpenPackage,
  notesLocale,
  t,
}: {
  value: VisibleItem
  installation: MarketInstallationView | undefined
  inventoryLoading: boolean
  inventoryError?: string | undefined
  manualInstall: ManualInstallHint | undefined
  /** TokensCowork: the Host refuses this item's install target; installing is disabled and the reason shown. */
  incompatible?: MarketCompatibilityIssue | undefined
  preview: MarketOperationPreviewResponse | undefined
  pending: boolean
  operationError?: string | undefined
  operationDetails?: string | undefined
  executionFailed: boolean
  desktopActionError?: string | undefined
  desktopActionPending: boolean
  toggling?: string | undefined
  toggleError?: string | undefined
  canOpenTerminal: boolean
  verificationHelpHref: string
  onClose: () => void
  onConfirm: () => void
  onOpenTerminal: () => void
  onToggle: (packageName: string, enabled: boolean) => void
  onUninstall: (packageName: string) => void
  onUpdate?: ((packageName: string) => void) | undefined
  onRetryInventory?: (() => void) | undefined
  /** TokensCowork: open the installed plugin's page on the official Plugins page. */
  onOpenPackage?: ((packageName: string) => void) | undefined
  notesLocale?: string | undefined
  t: MarketSettingsTabProps['t']
}) {
  const checking = preview === undefined && pending && operationError === undefined
  const blocked = incompatible !== undefined && installation === undefined && preview === undefined && !inventoryLoading
  const notesRequest = inventoryLoading ? undefined : detailNotesRequest(value, installation)
  const failureInstallCommand = preview === undefined
    ? undefined
    : preview.version === undefined
      ? `dsh plugin add ${preview.packageName}`
      : `dsh plugin add --save-exact ${preview.packageName}@${preview.version}`
  const footer = executionFailed ? <>
    {canOpenTerminal && (
      <Button
        variant="primary"
        disabled={desktopActionPending}
        onClick={onOpenTerminal}
      >{desktopActionPending ? t('openingTerminal') : t('openTerminal')}</Button>
    )}
    <Button variant="ghost" disabled={desktopActionPending} onClick={onClose}>{t('close')}</Button>
  </> : installation === undefined && preview !== undefined ? <>
    <Button variant="ghost" disabled={pending} onClick={onClose}>{t('cancel')}</Button>
    <Button
      variant="primary"
      disabled={pending}
      icon={<IconDownloadOutlineRegular />}
      onClick={onConfirm}
    >{pending ? t('installing') : t('confirmInstall')}</Button>
  </> : <>
    {value.item.repository !== undefined && (
      <Button
        variant="outline"
        icon={<IconRightUpOutlineRegular size={12} />}
        onClick={() => window.open(value.item.repository!.url, '_blank', 'noopener,noreferrer')}
      >{t('repository')}</Button>
    )}
    {installation !== undefined && onOpenPackage !== undefined && (
      <Button variant="outline" onClick={() => onOpenPackage(installation.packageName)}>{t('managePlugin')}</Button>
    )}
    {blocked && (
      <Button variant="primary" disabled icon={<IconDownloadOutlineRegular />}>{t('install')}</Button>
    )}
    {!blocked
      && installation === undefined
      && !inventoryLoading
      && inventoryError === undefined
      && manualInstall !== undefined
      && canOpenTerminal && (
      <Button
        variant="primary"
        disabled={desktopActionPending}
        onClick={onOpenTerminal}
      >{desktopActionPending ? t('openingTerminal') : t('openTerminal')}</Button>
    )}
    <Button variant="ghost" disabled={desktopActionPending} onClick={onClose}>{t('close')}</Button>
  </>
  return (
    <Modal
      open
      className="dshMarketModal dshMarketWideModal"
      contentClassName="dshMarketModalContent"
      onClose={onClose}
      title={executionFailed ? t('installFailedTitle') : preview === undefined ? value.item.displayName : t('confirmInstallTitle')}
      closeLabel={t('close')}
      {...(executionFailed
        ? { description: t('installFailedBody') }
        : preview === undefined ? {} : { description: t('confirmInstallBody') })}
      footer={<div className="dshMarketModalActions">{footer}</div>}
    >
      <>
        <ItemSourceRow source={value.source} t={t} />
        {preview !== undefined && executionFailed ? (
          <div className="dshMarketOperationReview">
            <OperationFacts operation={preview} showExpiry={false} t={t} />
            <div className="dshMarketFailureSummary" role="alert">
              <StateDot state="error" size={12} />
              <span>{operationError ?? t('executeError')}</span>
            </div>
            <div className="dshMarketOperationWarning">
              <StateDot state="warning" size={12} />
              <span>{t('installFailureTerminalHint')}</span>
            </div>
            {failureInstallCommand !== undefined && (
              <div className="dshMarketCommand">
                <span>{t('installCommand')}</span>
                <code>{failureInstallCommand}</code>
              </div>
            )}
            <div className="dshMarketFailureOutput">
              <span>{t('failureOutput')}</span>
              <pre>{operationDetails ?? t('noFailureOutput')}</pre>
            </div>
            {desktopActionError !== undefined && <div className="dshMarketError" role="alert">{desktopActionError}</div>}
          </div>
        ) : preview !== undefined ? (
          <div className="dshMarketOperationReview">
            <OperationFacts operation={preview} t={t} />
            <div className="dshMarketOperationWarning"><StateDot state="warning" size={12} /><span>{t('operationWarning')}</span></div>
            <div className="dshMarketOperationWarning">
              <StateDot state="warning" size={12} />
              <span>
                {t('operationRiskBeforeContact')}
                <a href={DSH_DESKTOP_ISSUES_URL} target="_blank" rel="noopener noreferrer">{t('contactUs')}</a>
                {t('operationRiskAfterContact')}
              </span>
            </div>
            {pending && <div className="dshMarketOperationProgress" role="status"><StateDot state="ongoing" size={12} />{t('installing')}</div>}
            {operationError !== undefined && <div className="dshMarketError" role="alert">{operationError}</div>}
          </div>
        ) : (
          <div className="dshMarketDetails">
            <div className="dshMarketDetailsIntro">
              <PluginIcon item={value.item} large />
              <p>{value.item.description ?? value.item.summary}</p>
            </div>
            {notesRequest !== undefined && <PluginNotes request={notesRequest} locale={notesLocale} collapsible t={t} />}
            {inventoryLoading && (
              <div className="dshMarketOperationProgress" role="status">
                <StateDot state="ongoing" size={12} />{t('loadingInstallations')}
              </div>
            )}
            {inventoryError !== undefined && (
              <div className="dshMarketBanner" role="alert">
                <StateDot state="warning" />
                <span>{inventoryError}</span>
                {onRetryInventory !== undefined && <Button variant="outline" size="sm" onClick={onRetryInventory}>{t('retry')}</Button>}
              </div>
            )}
            {installation !== undefined && (
              <div className="dshMarketReceipts">
                <InstallationCard
                  installation={installation}
                  operationPending={pending}
                  toggling={toggling === installation.packageName}
                  onToggle={onToggle}
                  onUninstall={onUninstall}
                  onUpdate={onUpdate}
                  t={t}
                />
                {toggleError !== undefined && <div className="dshMarketError" role="alert">{toggleError}</div>}
                {installation.updateStatus === 'failed' && inventoryError === undefined && onRetryInventory !== undefined && <Button
                  variant="outline" size="sm" disabled={pending || inventoryLoading}
                  onClick={onRetryInventory}>{t('retry')}</Button>}
                {operationError !== undefined && <div className="dshMarketError" role="alert">{operationError}</div>}
              </div>
            )}
            {!inventoryLoading && inventoryError === undefined && installation === undefined && checking && (
              <div className="dshMarketOperationProgress" role="status">
                <StateDot state="ongoing" size={12} />{t('checkingInstallMethod')}
              </div>
            )}
            {installation === undefined && !inventoryLoading && !checking && operationError !== undefined && (
              <div className="dshMarketBanner" role="alert">
                <StateDot state="warning" />
                <span>{operationError}</span>
                <a href={verificationHelpHref} target="_blank" rel="noopener noreferrer">
                  {t('verificationDetails')} <IconRightUpOutlineRegular size={12} />
                </a>
              </div>
            )}
            {blocked && incompatible !== undefined && (
              <div className="dshMarketBanner" role="status">
                <StateDot state="warning" />
                <strong>{t('incompatible')}</strong>
                <span>{incompatibilityReason(incompatible, t)}</span>
              </div>
            )}
            {blocked ? null : installation === undefined && !inventoryLoading && inventoryError === undefined && !checking && manualInstall !== undefined ? (
              <div className="dshMarketManualInstall">
                <div><h3>{t('manualInstallTitle')}</h3><p>{t('manualInstallBody')}</p></div>
                <div className="dshMarketCommand">
                  <span>{t('installCommand')}</span>
                  <code>{manualInstall.displayCommand}</code>
                </div>
                <div className="dshMarketOperationWarning"><StateDot state="warning" size={12} /><span>{t('manualNotVerified')}</span></div>
                {manualInstall.mutable && (
                  <div className="dshMarketOperationWarning"><StateDot state="warning" size={12} /><span>{t('mutableGithubWarning')}</span></div>
                )}
                <div className="dshMarketOperationWarning"><StateDot state="warning" size={12} /><span>{t('operationWarning')}</span></div>
                <div className="dshMarketOperationWarning">
                  <StateDot state="warning" size={12} />
                  <span>
                    {t('operationRiskBeforeContact')}
                    <a href={DSH_DESKTOP_ISSUES_URL} target="_blank" rel="noopener noreferrer">{t('contactUs')}</a>
                    {t('operationRiskAfterContact')}
                  </span>
                </div>
              </div>
            ) : installation === undefined
              && !inventoryLoading
              && inventoryError === undefined
              && !checking
              && operationError === undefined ? <div>{t('readOnly')}</div> : null}
            {desktopActionError !== undefined && <div className="dshMarketError" role="alert">{desktopActionError}</div>}
          </div>
        )}
      </>
    </Modal>
  )
}
