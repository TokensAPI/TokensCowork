import { createHash } from 'node:crypto'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { BlockList, isIP } from 'node:net'
import type { Context } from '@deepseek-ai/cordis'
import type { CatalogSourceManifest } from '../contracts/index.js'
import { parseCatalogSnapshot, parseCatalogSource, validateLocalSourceRecords } from '../contracts/validate.js'
import type { CatalogHttpClient, LocalSourceRecord } from '../contracts/types.js'
import type {
  MarketBuiltInProvider,
  MarketCatalogCompatibility,
  MarketCatalogErrorCode,
  MarketCatalogMetadata,
  MarketCatalogResponse,
  MarketCatalogSourceResult,
  MarketCompatibilityIssue,
  MarketInstallableResponse,
  MarketInstallationToggleRequest,
  MarketManualInstallHint,
  MarketSourceMutation,
  MarketStateResponse,
} from '../api-types.js'
import { CatalogContractError } from '../contracts/errors.js'
import {
  CatalogNetworkError,
  createCachedCatalogHttpClient,
  createRestrictedHttpClient,
  createProductMarketAuthorization,
  setProductMarketAuthorization,
  restrictedHttpClient,
} from '../network/restricted-http.js'
import {
  DSH_1024STORE_ADAPTER_ID,
  DSH_1024STORE_HOSTNAME,
  DSH_1024STORE_LEGACY_ADAPTER_ID,
  isDsh1024StoreAdapterId,
} from '../adapters/dsh-1024store.js'
import { DSHFIND_ADAPTER_ID, DSHFIND_HOSTNAME } from '../adapters/dshfind.js'
import { assertStandardSourceTrustRoot } from '../adapters/standard-http.js'
import { BUILT_IN_PROVIDERS, DefaultCatalogService, type CatalogFetchScope, type CatalogFullIndex } from '../catalog/service.js'
import { PersistentCatalogSourceStore } from '../catalog/source-store.js'
import type { MarketCatalogCache, MarketStateStore } from '../catalog/state-store.js'
import { MARKET_MEDIA_ASSET_REF_PATTERN } from '../media/ref.js'
import { createRestrictedImageFetcher } from '../media/restricted-image.js'
import { createMarketMediaService } from '../media/service.js'
import { MarketInstallError, type MarketInstallService, type UpdateTarget } from '../install/service.js'
import { canCheckUpdate, describeUpdateCheckFailure } from '../install/service.js'
import { manualInstallHints } from '../install/manual.js'
import type { MarketPluginNote } from '../api-types.js'

export const PRODUCT_SOURCE: LocalSourceRecord = {"sourceRecordId":"71f28204-d8f1-40f3-ae92-a5001fc4a3d7","registrationKind":"user-added","adapterId":"market.standard-http-v1","providerId":"com.tokensapi.plugins","manifestUrl":"https://market.tokensapi.ai/source.json","manifest":{"manifestVersion":"1.0.0","providerId":"com.tokensapi.plugins","name":"TokensAPI 插件源","description":"TokensCowork 官方插件目录，由市场数据库动态提供。","homepage":"https://github.com/TokensAPI/TokensCowork","attribution":{"name":"TokensAPI","url":"https://github.com/TokensAPI"},"transport":{"kind":"https-json","endpoint":"https://market.tokensapi.ai/v1/plugins","method":"GET"},"query":{"supported":["locale"],"defaultLimit":50,"maxLimit":50,"sorts":[]}},"enabled":true,"order":0}
const ROUTE_STATE = '/api/community-market/state'
const ROUTE_SOURCES = '/api/community-market/sources'
const ROUTE_PLUGIN_NOTES = '/api/community-market/plugin-notes'
const ROUTE_DOCS_LINK = '/api/community-market/docs/link'
const ROUTE_CATALOG = '/api/community-market/catalog'
const ROUTE_INSTALLABLE = '/api/community-market/installable'
const ROUTE_ASSETS = '/api/community-market/assets'
const ROUTE_INSTALLATIONS = '/api/community-market/installations'
const ROUTE_INSTALLATION_ENABLED = '/api/community-market/installations/enabled'
const ROUTE_OPEN_TERMINAL = '/api/community-market/desktop/open-terminal'
const ROUTE_RESTART = '/api/community-market/desktop/restart'
const ROUTE_OPERATION_PREVIEW = '/api/community-market/operations/preview'
const ROUTE_OPERATION_EXECUTE = '/api/community-market/operations/execute'
const ROUTE_MIGRATION = '/api/community-market/migration'
const MAX_BODY_BYTES = 16 * 1024
// v2 is paginated, so the reviewed provider no longer needs the old full-body
// exception. Keep a per-page ceiling independent of the complete catalog size.
const MAX_DSH_1024STORE_BODY_BYTES = 2 * 1024 * 1024
const MAX_DSHFIND_BODY_BYTES = 16 * 1024 * 1024
const CATALOG_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000

const dsh1024StoreHttpClient = createCachedCatalogHttpClient(
  createRestrictedHttpClient({
    syntheticProxyHostnames: [DSH_1024STORE_HOSTNAME],
    maxBodyBytes: MAX_DSH_1024STORE_BODY_BYTES,
  }),
)

const dshfindHttpClient = createCachedCatalogHttpClient(
  createRestrictedHttpClient({
    // This exact hostname is compiled into the reviewed adapter. User-added
    // source hostnames must never inherit this local-proxy exception.
    syntheticProxyHostnames: [DSHFIND_HOSTNAME],
    maxBodyBytes: MAX_DSHFIND_BODY_BYTES,
  }),
)

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.end(body)
}

function sendInstallError(res: ServerResponse, cause: unknown): void {
  if (!(cause instanceof MarketInstallError)) {
    sendJson(res, 500, { error: 'market package operation failed', code: 'operation-failed' })
    return
  }
  const status = cause.code === 'invalid-request' ? 400
    : cause.code === 'not-available' ? 404
      : cause.code === 'conflict' || cause.code === 'incompatible-version' ? 409
        : cause.code === 'intent-expired' ? 410
          : cause.code === 'verification-failed' ? 422
            : cause.code === 'operation-failed' ? 502
              : cause.code === 'operation-timeout' ? 504
                : 500
  sendJson(res, status, {
    error: cause.message,
    code: cause.code,
    ...(cause.details === undefined ? {} : { details: cause.details }),
  })
}

function sendCatalogFailure(res: ServerResponse, cause: unknown): void {
  let code: MarketCatalogErrorCode = 'catalog-unavailable'
  if (cause instanceof CatalogNetworkError && cause.code === 'timeout') code = 'catalog-timeout'
  else if (
    cause instanceof CatalogNetworkError && cause.code === 'response'
    || cause instanceof CatalogContractError
  ) code = 'catalog-invalid-response'
  const status = code === 'catalog-timeout' ? 504 : 502
  const error = code === 'catalog-timeout'
    ? 'catalog request timed out'
    : code === 'catalog-invalid-response'
      ? 'catalog response was invalid'
      : 'catalog source unavailable'
  sendJson(res, status, { error, code })
}

function catalogMetadata(index: CatalogFullIndex): MarketCatalogMetadata {
  return {
    scannedAt: index.scannedAt,
    expiresAt: index.expiresAt,
    ...(index.providerRevision === undefined ? {} : { providerRevision: index.providerRevision }),
    cacheStatus: index.cacheStatus,
  }
}

function catalogCategories(index: CatalogFullIndex): readonly string[] {
  return [...new Set(index.snapshots.flatMap(snapshot => snapshot.items.flatMap(item => item.categories ?? [])))]
    .sort((left, right) => left.localeCompare(right, 'en', { sensitivity: 'base' }))
}

function catalogManualInstall(results: readonly { readonly snapshot?: { readonly items: CatalogFullIndex['snapshots'][number]['items'] } }[]): readonly MarketManualInstallHint[] {
  return manualInstallHints(results.flatMap(result => result.snapshot?.items ?? []))
}

function cachedCatalogResponse(
  cache: MarketCatalogCache | undefined,
  source: MarketCatalogResponse['results'][number]['source'],
  locale: string,
  now = Date.now(),
): MarketCatalogResponse | undefined {
  if (cache === undefined
    || cache.version !== 1
    || cache.sourceRecordId !== source.sourceRecordId
    || cache.locale !== locale
    || !Number.isFinite(Date.parse(cache.savedAt))
    || now - Date.parse(cache.savedAt) < 0
    || now - Date.parse(cache.savedAt) > CATALOG_CACHE_MAX_AGE_MS
    || !Array.isArray(cache.categories)
    || cache.categories.length > 4_096
    || !cache.categories.every(value => typeof value === 'string')
    || !Number.isFinite(Date.parse(cache.scannedAt))
    || !Number.isFinite(Date.parse(cache.expiresAt))) return undefined
  let snapshot: CatalogFullIndex['snapshots'][number]
  try {
    snapshot = parseCatalogSnapshot(cache.snapshot)
  } catch {
    return undefined
  }
  if (
    snapshot.source.sourceRecordId !== source.sourceRecordId
    || snapshot.source.providerId !== source.providerId
    || snapshot.source.adapterId !== source.adapterId
    || snapshot.source.registrationKind !== source.registrationKind
  ) return undefined
  return {
    query: { limit: 50, locale },
    results: [{ source, stale: true, snapshot }],
    categories: [...cache.categories],
    manualInstall: catalogManualInstall([{ snapshot }]),
    metadata: {
      scannedAt: cache.scannedAt,
      expiresAt: cache.expiresAt,
      ...(cache.providerRevision === undefined ? {} : { providerRevision: cache.providerRevision }),
      cacheStatus: 'cached',
    },
    fetchedAt: new Date(now).toISOString(),
  }
}

function catalogCacheFromResponse(
  response: MarketCatalogResponse,
  sourceRecordId: string,
  locale: string,
  now = Date.now(),
): MarketCatalogCache | undefined {
  const result = response.results.find(value => value.source.sourceRecordId === sourceRecordId)
  const snapshot = result?.snapshot
  const metadata = response.metadata
  if (snapshot === undefined || metadata === undefined
    || !Number.isFinite(Date.parse(metadata.scannedAt))
    || !Number.isFinite(Date.parse(metadata.expiresAt))
    || !Array.isArray(response.categories)
    || response.categories.length > 4_096
    || !response.categories.every(value => typeof value === 'string')) return undefined
  const { nextCursor: _nextCursor, ...page } = snapshot.page
  let normalizedSnapshot: CatalogFullIndex['snapshots'][number]
  try {
    normalizedSnapshot = parseCatalogSnapshot({ ...snapshot, page })
  } catch {
    return undefined
  }
  return {
    version: 1,
    sourceRecordId,
    locale,
    savedAt: new Date(now).toISOString(),
    snapshot: normalizedSnapshot,
    categories: [...response.categories],
    scannedAt: metadata.scannedAt,
    expiresAt: metadata.expiresAt,
    ...(metadata.providerRevision === undefined ? {} : { providerRevision: metadata.providerRevision }),
  }
}

function abortOnDisconnect(req: IncomingMessage, res: ServerResponse, controller: AbortController): () => void {
  const abort = () => controller.abort()
  const abortIfUnfinished = () => {
    if (!res.writableEnded) controller.abort()
  }
  req.once('aborted', abort)
  res.once('close', abortIfUnfinished)
  return () => {
    req.off('aborted', abort)
    res.off('close', abortIfUnfinished)
  }
}

function readJson(req: IncomingMessage, signal: AbortSignal): Promise<unknown> {
  const abortReason = () => signal.reason ?? new DOMException('The operation was aborted', 'AbortError')
  if (signal.aborted) return Promise.reject(abortReason())
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    const cleanup = () => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
      req.off('aborted', onRequestAbort)
      signal.removeEventListener('abort', onSignalAbort)
    }
    const finish = (callback: () => void) => {
      if (settled) return
      settled = true
      cleanup()
      callback()
    }
    const onData = (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > MAX_BODY_BYTES) {
        const cause = new Error('body too large')
        finish(() => {
          req.destroy(cause)
          reject(cause)
        })
        return
      }
      chunks.push(buffer)
    }
    const onEnd = () => {
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
        finish(() => resolve(value))
      } catch {
        finish(() => reject(new Error('invalid json')))
      }
    }
    const onError = (cause: Error) => finish(() => reject(cause))
    const onRequestAbort = () => finish(() => reject(new DOMException('The request was aborted', 'AbortError')))
    const onSignalAbort = () => finish(() => reject(abortReason()))
    req.on('data', onData)
    req.once('end', onEnd)
    req.once('error', onError)
    req.once('aborted', onRequestAbort)
    signal.addEventListener('abort', onSignalAbort, { once: true })
  })
}

const loopbackAddresses = new BlockList()
loopbackAddresses.addSubnet('127.0.0.0', 8, 'ipv4')
loopbackAddresses.addSubnet('::1', 128, 'ipv6')

export interface MarketRequestContext {
  readonly remoteAddress: string | undefined
  readonly origin: string | undefined
  readonly host: string | undefined
  readonly secFetchSite?: string | undefined
  readonly expectedPort: number
  /** The Host authenticated the request as its owner (the web server's Peer). */
  readonly owner?: boolean
}

function marketAuthority(context: MarketRequestContext): URL | undefined {
  if (context.remoteAddress === undefined || context.host === undefined) return undefined
  const address = context.remoteAddress.replace(/^\[|\]$/gu, '').split('%', 1)[0]!
  const family = isIP(address)
  if (family === 0 || !loopbackAddresses.check(address, family === 4 ? 'ipv4' : 'ipv6')) return undefined
  let authority: URL
  try {
    authority = new URL(`http://${context.host}`)
  } catch {
    return undefined
  }
  if (
    authority.protocol !== 'http:'
    || Number(authority.port || '80') !== context.expectedPort
    || authority.hostname !== '127.0.0.1'
    || context.secFetchSite === 'cross-site'
  ) return undefined
  return authority
}

export function marketRequestAllowed(context: MarketRequestContext): boolean {
  return marketAuthority(context) !== undefined
}

export function marketMutationAllowed(context: MarketRequestContext): boolean {
  const authority = marketAuthority(context)
  if (authority === undefined) return false
  // TokensCowork: the Desktop window reaches the Host through its dsh-app:// proxy, which admits only the application
  // origin and strips Origin and Sec-Fetch-Site before forwarding (apps/desktop web-document forwardWebRequest). Such a
  // request carries the owner credential and no browser metadata; a browser page always sends Origin on a POST.
  if (context.origin === undefined) return context.owner === true && context.secFetchSite === undefined
  try {
    const origin = new URL(context.origin)
    return origin.protocol === 'http:' && origin.host === authority.host && origin.pathname === '/'
  } catch {
    return false
  }
}

function requestContext(req: IncomingMessage, expectedPort: number): MarketRequestContext {
  const secFetchSite = req.headers['sec-fetch-site']
  return {
    remoteAddress: req.socket.remoteAddress,
    origin: req.headers.origin,
    host: req.headers.host,
    ...(typeof secFetchSite === 'string' ? { secFetchSite } : {}),
    expectedPort,
  }
}

function requestAllowed(req: IncomingMessage, expectedPort: number | undefined): boolean {
  return expectedPort !== undefined && marketRequestAllowed(requestContext(req, expectedPort))
}

function mutationAllowed(req: IncomingMessage, expectedPort: number | undefined, peer?: { principal?: { kind?: string } }): boolean {
  return expectedPort !== undefined && marketMutationAllowed({
    ...requestContext(req, expectedPort),
    owner: peer?.principal?.kind === 'owner',
  })
}

function asMutation(value: unknown): MarketSourceMutation {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid mutation')
  const mutation = value as Record<string, unknown>
  if (
    mutation.action === 'add-builtin'
    && typeof mutation.key === 'string'
    && mutation.key.length > 0
    && mutation.key.length <= 64
  ) return { action: 'add-builtin', key: mutation.key }
  if (mutation.action === 'add-standard' && typeof mutation.manifestUrl === 'string') return { action: 'add-standard', manifestUrl: mutation.manifestUrl }
  if (mutation.action === 'select' && typeof mutation.sourceRecordId === 'string') {
    return { action: 'select', sourceRecordId: mutation.sourceRecordId }
  }
  if (
    mutation.action === 'move'
    && typeof mutation.sourceRecordId === 'string'
    && (mutation.direction === 'up' || mutation.direction === 'down')
  ) {
    return { action: 'move', sourceRecordId: mutation.sourceRecordId, direction: mutation.direction }
  }
  if (mutation.action === 'remove' && typeof mutation.sourceRecordId === 'string') return { action: 'remove', sourceRecordId: mutation.sourceRecordId }
  throw new Error('unsupported mutation')
}

type MarketOperationPreviewRequest =
  | { readonly action: 'install'; readonly sourceRecordId: string; readonly itemId: string }
  | { readonly action: 'uninstall'; readonly packageName: string }
  | { readonly action: 'update'; readonly packageName: string }

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort()
  return actual.length === keys.length && actual.every((key, index) => key === [...keys].sort()[index])
}

function boundedIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 240 && !value.includes('\0')
}

function asOperationPreview(value: unknown): MarketOperationPreviewRequest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new MarketInstallError('invalid-request', 'Invalid package operation preview request.')
  }
  const request = value as Record<string, unknown>
  if (
    request.action === 'install'
    && exactKeys(request, ['action', 'sourceRecordId', 'itemId'])
    && boundedIdentifier(request.sourceRecordId)
    && boundedIdentifier(request.itemId)
  ) return { action: 'install', sourceRecordId: request.sourceRecordId, itemId: request.itemId }
  if (
    (request.action === 'uninstall' || request.action === 'update')
    && exactKeys(request, ['action', 'packageName'])
    && boundedIdentifier(request.packageName)
  ) return { action: request.action, packageName: request.packageName }
  throw new MarketInstallError('invalid-request', 'Invalid package operation preview request.')
}

function asOperationExecute(value: unknown): string {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new MarketInstallError('invalid-request', 'Invalid package operation execution request.')
  }
  const request = value as Record<string, unknown>
  if (!exactKeys(request, ['previewId']) || !boundedIdentifier(request.previewId)) {
    throw new MarketInstallError('invalid-request', 'Invalid package operation execution request.')
  }
  return request.previewId
}

function asEmptyDesktopAction(value: unknown): void {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 0) {
    throw new MarketInstallError('invalid-request', 'The desktop action request must not contain parameters.')
  }
}

function asInstallationToggle(value: unknown): MarketInstallationToggleRequest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new MarketInstallError('invalid-request', 'Invalid plugin toggle request.')
  }
  const request = value as Record<string, unknown>
  if (
    !exactKeys(request, ['packageName', 'enabled'])
    || !boundedIdentifier(request.packageName)
    || typeof request.enabled !== 'boolean'
  ) {
    throw new MarketInstallError('invalid-request', 'Invalid plugin toggle request.')
  }
  return { packageName: request.packageName, enabled: request.enabled }
}

async function readOperationJson(req: IncomingMessage, signal: AbortSignal): Promise<unknown> {
  try {
    return await readJson(req, signal)
  } catch (cause) {
    if (signal.aborted) throw cause
    throw new MarketInstallError('invalid-request', 'The package operation request body was invalid.')
  }
}

export interface MarketInstallServiceProvider {
  get(): MarketInstallService | undefined
}

export interface MarketDesktopActions {
  openTerminal?(): void
  /** Product overlay: the Host-owned orderly application restart. */
  requestRestart?(): Promise<void>
}

export interface MarketDesktopActionsProvider {
  get(): MarketDesktopActions | undefined
}

function viewBuiltIns(): readonly MarketBuiltInProvider[] {
  return BUILT_IN_PROVIDERS.map(provider => ({ ...provider }))
}

export async function readStandardSourceManifest(
  manifestUrl: string,
  signal: AbortSignal,
  http: CatalogHttpClient = restrictedHttpClient,
): Promise<CatalogSourceManifest> {
  const url = new URL(manifestUrl)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) {
    throw new Error('manifest URL must use credential-free standard HTTPS port 443')
  }
  const response = await http.getJson(url.href, signal, { allowedOrigin: url.origin })
  const manifest = parseCatalogSource(response.value)
  assertStandardSourceTrustRoot(url.href, response.finalUrl, manifest.transport.endpoint)
  return manifest
}

async function mutateSources(
  state: MarketStateStore,
  mutation: MarketSourceMutation,
  signal: AbortSignal,
  onUnavailable?: (sourceRecordId: string) => void,
  readManifest: (
    manifestUrl: string,
    signal: AbortSignal,
  ) => Promise<CatalogSourceManifest> = readStandardSourceManifest,
): Promise<void> {
  signal.throwIfAborted()
  const store = new PersistentCatalogSourceStore(state)
  const records = [...await store.load()]
  const unavailableSourceRecordIds = new Set<string>()
  const nextOrder = records.reduce((maximum, record) => Math.max(maximum, record.order), -1) + 1
  const builtInKey = mutation.action === 'add-builtin' ? mutation.key : undefined
  if (builtInKey !== undefined) {
    const provider = BUILT_IN_PROVIDERS.find(candidate => candidate.key === builtInKey)
    if (provider === undefined) throw new Error('built-in source unavailable')
    if (records.some(record => record.builtInProviderKey === builtInKey)) throw new Error('source already added')
    records.push({
      sourceRecordId: randomUUID(),
      registrationKind: 'built-in',
      adapterId: provider.adapterId,
      providerId: provider.providerId,
      builtInProviderKey: builtInKey,
      enabled: false,
      order: nextOrder,
    })
  } else if (mutation.action === 'add-standard') {
    const manifest = await readManifest(mutation.manifestUrl, signal)
    signal.throwIfAborted()
    if (records.some(record => record.manifestUrl === mutation.manifestUrl)) throw new Error('source already added')
    records.push({
      sourceRecordId: randomUUID(),
      registrationKind: 'user-added',
      adapterId: 'market.standard-http-v1',
      providerId: manifest.providerId,
      manifestUrl: mutation.manifestUrl,
      manifest,
      enabled: false,
      order: nextOrder,
    })
  } else if (mutation.action === 'select' || mutation.action === 'remove') {
    const index = records.findIndex(record => record.sourceRecordId === mutation.sourceRecordId)
    if (index < 0) throw new Error('source not found')
    if (mutation.action === 'remove') {
      const target = records[index]!
      if (target.providerId === "com.tokensapi.plugins"
        && target.manifestUrl === "https://market.tokensapi.ai/source.json") {
        throw new Error('product source cannot be removed')
      }
      unavailableSourceRecordIds.add(target.sourceRecordId)
      records.splice(index, 1)
      records.sort((left, right) => left.order - right.order)
      records.forEach((record, order) => { records[order] = { ...record, order } })
    } else {
      for (const [recordIndex, record] of records.entries()) {
        const enabled = record.sourceRecordId === mutation.sourceRecordId
        if (record.enabled && !enabled) unavailableSourceRecordIds.add(record.sourceRecordId)
        records[recordIndex] = { ...record, enabled }
      }
    }
  } else if (mutation.action === 'move') {
    const ordered = [...records].sort((left, right) => left.order - right.order)
    const index = ordered.findIndex(record => record.sourceRecordId === mutation.sourceRecordId)
    if (index < 0) throw new Error('source not found')
    const targetIndex = mutation.direction === 'up' ? index - 1 : index + 1
    if (targetIndex < 0 || targetIndex >= ordered.length) throw new Error('source cannot move further')
    const current = ordered[index]!
    const target = ordered[targetIndex]!
    const currentRecordIndex = records.findIndex(record => record.sourceRecordId === current.sourceRecordId)
    const targetRecordIndex = records.findIndex(record => record.sourceRecordId === target.sourceRecordId)
    records[currentRecordIndex] = { ...current, order: target.order }
    records[targetRecordIndex] = { ...target, order: current.order }
  } else {
    throw new Error('source mutation is invalid')
  }
  validateLocalSourceRecords(records)
  signal.throwIfAborted()
  await store.save(records)
  for (const sourceRecordId of unavailableSourceRecordIds) onUnavailable?.(sourceRecordId)
}

export function createMarketSourceMutator(
  state: MarketStateStore,
  onUnavailable?: (sourceRecordId: string) => void,
  readManifest?: (manifestUrl: string, signal: AbortSignal) => Promise<CatalogSourceManifest>,
): (
  mutation: MarketSourceMutation,
  signal: AbortSignal,
) => Promise<void> {
  let tail = Promise.resolve()
  return (mutation, signal) => {
    const pending = tail.then(async () => {
      signal.throwIfAborted()
      await mutateSources(state, mutation, signal, onUnavailable, readManifest)
    })
    tail = pending.catch(() => {})
    return pending
  }
}

/** Product overlay: an exact version as the market's notes endpoint accepts it. */
function pluginNotesVersion(value: string | null): value is string {
  return value !== null && value.length <= 64 && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.test(value)
}

/** Product overlay: the market's answer reduced to what the client renders, bounded in count and size. */
function pluginNotesItems(value: unknown): readonly MarketPluginNote[] {
  const items = typeof value === 'object' && value !== null ? (value as { readonly items?: unknown }).items : undefined
  if (!Array.isArray(items)) throw new Error('invalid plugin notes response')
  const text = (note: unknown): string | null => typeof note === 'string' && note.trim() !== '' ? note.slice(0, 8000) : null
  return items.slice(0, 20).flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null) return []
    const entry = item as Record<string, unknown>
    const version = typeof entry.version === 'string' ? entry.version : null
    if (!pluginNotesVersion(version)) return []
    return [{
      version,
      publishedAt: typeof entry.publishedAt === 'string' && entry.publishedAt.length <= 40 ? entry.publishedAt : null,
      zh: text(entry.zh),
      en: text(entry.en),
    }]
  })
}

export function registerMarketRoutes(
  ctx: Context,
  state: MarketStateStore,
  installProvider?: MarketInstallServiceProvider,
  desktopActionsProvider?: MarketDesktopActionsProvider,
): () => void {
  // Optional host capability; never read model-plugin files or forward unrelated keys.
  const readMarketKey = async (): Promise<string> => {
    const credentials = ctx.reflect?.get?.('credentials') as { resolve?: (ref: string) => Promise<{ value?: unknown }> } | undefined
    if (!credentials?.resolve) return ''
    const result = await credentials.resolve('TOKENSAPI_API_KEY')
    const key = typeof result?.value === 'string' ? result.value.trim() : ''
    return /^sk-\S{1,509}$/u.test(key) ? key : ''
  }
  setProductMarketAuthorization(createProductMarketAuthorization(readMarketKey))
  let credentialIdentity: string | undefined
  const expectedPort = ctx.webServer.port
  const generationController = new AbortController()
  const store = new PersistentCatalogSourceStore(state)
  const media = createMarketMediaService({
    fetchImage: createRestrictedImageFetcher({
      // These are compiled-in adapter hosts, not names supplied by a remote source.
      syntheticProxyHostnames: [
        DSH_1024STORE_HOSTNAME,
        'github.com',
        'avatars.githubusercontent.com',
        // 产品覆盖：产品插件源的插件图标。
        'market.tokensapi.ai',
      ],
    }),
  })
  const service = new DefaultCatalogService(store, restrictedHttpClient, {
    adapterHttpClients: new Map([
      [DSH_1024STORE_ADAPTER_ID, dsh1024StoreHttpClient],
      [DSH_1024STORE_LEGACY_ADAPTER_ID, dsh1024StoreHttpClient],
      [DSHFIND_ADAPTER_ID, dshfindHttpClient],
    ]),
    media,
    observeSnapshot: snapshot => installProvider?.get()?.observeCatalog(snapshot),
  })
  const servedCatalogPreviews = new Set<string>()
  const catalogPreviewKey = (sourceRecordId: string, locale: string) => `${sourceRecordId}\0${locale}`
  const mutateSource = createMarketSourceMutator(state, sourceRecordId => {
    service.invalidateSource(sourceRecordId)
    for (const key of servedCatalogPreviews) {
      if (key.startsWith(`${sourceRecordId}\0`)) servedCatalogPreviews.delete(key)
    }
    installProvider?.get()?.invalidateSource(sourceRecordId)
  })
  const buildCatalogResponse = (
    index: CatalogFullIndex | undefined,
    query: Record<string, unknown>,
    fetchScope: CatalogFetchScope | undefined,
  ): MarketCatalogResponse => {
    const results = index === undefined ? [] : service.queryCatalog(index, query, fetchScope)
    const responseQuery = fetchScope === undefined
      ? query
      : {
          ...query,
          sourceRecordId: fetchScope.sourceRecordId,
          ...(fetchScope.cursor === undefined ? {} : { cursor: fetchScope.cursor }),
        }
    return {
      query: responseQuery,
      results,
      categories: index === undefined ? [] : catalogCategories(index),
      manualInstall: catalogManualInstall(results),
      ...(index === undefined ? {} : { metadata: catalogMetadata(index) }),
      fetchedAt: new Date().toISOString(),
    }
  }
  const persistCatalogResponse = async (
    response: MarketCatalogResponse,
    sourceRecordId: string,
    locale: string,
  ): Promise<void> => {
    const cache = catalogCacheFromResponse(response, sourceRecordId, locale)
    if (cache === undefined) return
    try {
    // Credential-specific catalogs must not be persisted as an unscoped fallback.
    void cache
    } catch (cause) {
      // Catalog browsing already succeeded; a failed cache write must not
      // escalate into an unhandled rejection that terminates the host.
      ctx.logger.error(`@tokensapi/dsh-market: failed to persist the catalog cache: ${
        cause instanceof Error ? cause.message : String(cause)
      }`)
    }
  }
  /**
   * TokensCowork: which items of a catalog page the Host refuses to install, asked of the install service (the Host's
   * compatibility rule over the install verification's Registry read). Without package operations, or when the answer
   * cannot be read, nothing is marked and the page is unchanged.
   */
  const catalogIncompatibility = async (
    results: readonly MarketCatalogSourceResult[],
    signal: AbortSignal,
  ): Promise<{ incompatible?: MarketCatalogCompatibility }> => {
    const install = installProvider?.get()
    if (install === undefined) return {}
    const incompatible: Record<string, MarketCompatibilityIssue> = {}
    for (const result of results) {
      if (result.snapshot === undefined) continue
      try { Object.assign(incompatible, await install.catalogIncompatibility(result.snapshot, signal)) }
      catch { signal.throwIfAborted() }
    }
    return Object.keys(incompatible).length === 0 ? {} : { incompatible }
  }
  const routes = [
    ctx.webServer.register({ kind: 'exact', path: ROUTE_STATE, handler: async (_req, res) => {
      if (generationController.signal.aborted) return
      if (!requestAllowed(_req, expectedPort)) {
        sendJson(res, 403, { error: 'market request authority rejected' })
        return
      }
      try {
        const desktopActions = desktopActionsProvider?.get()
        const response: MarketStateResponse = {
          sources: await service.listSources(),
          builtIns: viewBuiltIns(),
          pendingRestarts: installProvider?.get()?.listPendingRestarts() ?? [],
          desktopActions: {
            openTerminal: typeof desktopActions?.openTerminal === 'function',
            restart: typeof desktopActions?.requestRestart === 'function',
          },
        }
        if (!generationController.signal.aborted && !res.destroyed) sendJson(res, 200, response)
      } catch {
        if (!generationController.signal.aborted && !res.destroyed) sendJson(res, 500, { error: 'market state unavailable' })
      }
    }}),
    ctx.webServer.register({ kind: 'exact', path: ROUTE_CATALOG, handler: async (req, res) => {
      if (!requestAllowed(req, expectedPort)) {
        sendJson(res, 403, { error: 'market request authority rejected' })
        return
      }
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'market catalog requires GET' })
        return
      }
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, generationController.signal])
      const stopWatching = abortOnDisconnect(req, res, controller)
      let refreshPreviewKey: string | undefined
      try {
        const identity = createHash('sha256').update(await readMarketKey()).digest('hex')
        // The first read only records the Key: nothing scanned before it can belong to another Key,
        // and invalidating here would abort the update check that opens alongside the catalog.
        if (credentialIdentity === undefined) credentialIdentity = identity
        else if (credentialIdentity !== identity) {
          for (const source of await service.listSources()) service.invalidateSource(source.sourceRecordId)
          credentialIdentity = identity
        }
        const requestUrl = new URL(req.url ?? '/', 'http://localhost')
        const query: Record<string, unknown> = {}
        const q = requestUrl.searchParams.get('q')?.trim() || undefined
        if (q !== undefined) query.q = q
        const categories = requestUrl.searchParams.getAll('category')
        if (categories.length) query.category = categories
        const limit = Number(requestUrl.searchParams.get('limit') ?? 50)
        if (Number.isInteger(limit)) query.limit = limit
        const sort = requestUrl.searchParams.get('sort')
        if (sort) query.sort = sort
        const locale = requestUrl.searchParams.get('locale')
        if (locale) query.locale = locale
        const refreshValues = requestUrl.searchParams.getAll('refresh')
        if (refreshValues.length > 1 || refreshValues.length === 1 && refreshValues[0] !== '1') {
          throw new Error('invalid catalog refresh flag')
        }
        const force = refreshValues.length === 1

        const sourceRecordIds = requestUrl.searchParams.getAll('sourceRecordId')
        const cursors = requestUrl.searchParams.getAll('cursor')
        if (sourceRecordIds.length > 1 || cursors.length > 1 || cursors.length > sourceRecordIds.length) {
          throw new Error('catalog cursor requires exactly one source record')
        }
        const scope: CatalogFetchScope | undefined = sourceRecordIds.length === 0
          ? undefined
          : {
              sourceRecordId: sourceRecordIds[0]!,
              ...(cursors.length === 0 ? {} : { cursor: cursors[0]! }),
            }
        const activeSource = (await service.listSources()).find(source => source.enabled)
        if (scope !== undefined && activeSource?.sourceRecordId !== scope.sourceRecordId) {
          throw new Error('catalog source is not active')
        }
        const providerQuery = activeSource?.adapterId === DSHFIND_ADAPTER_ID
          || isDsh1024StoreAdapterId(activeSource?.adapterId)
        if (providerQuery) {
          let results: readonly MarketCatalogSourceResult[]
          try {
            results = await service.fetchProvider(query, signal, scope, { force })
          } catch (cause) {
            if (!signal.aborted && !res.destroyed) sendCatalogFailure(res, cause)
            return
          }
          signal.throwIfAborted()
          const responseQuery = scope === undefined
            ? query
            : {
                ...query,
                sourceRecordId: scope.sourceRecordId,
                ...(scope.cursor === undefined ? {} : { cursor: scope.cursor }),
              }
          const response: MarketCatalogResponse = {
            query: responseQuery,
            results,
            categories: [...new Set(results.flatMap(result => (
              result.categories
                ?? result.snapshot?.items.flatMap(item => item.categories ?? [])
                ?? []
            )))].sort((left, right) => left.localeCompare(right, 'en', { sensitivity: 'base' })),
            manualInstall: catalogManualInstall(results),
            ...await catalogIncompatibility(results, signal),
            fetchedAt: new Date().toISOString(),
          }
          if (!signal.aborted && !res.destroyed) sendJson(res, 200, response)
          return
        }
        const localeKey = locale ?? ''
        const previewSourceRecordId = q === undefined
          && categories.length === 0
          && sort === null
          && limit === 50
          && scope !== undefined
          && scope.cursor === undefined
          ? scope.sourceRecordId
          : undefined
        const previewKey = previewSourceRecordId === undefined
          ? undefined
          : catalogPreviewKey(previewSourceRecordId, localeKey)
        if (force) refreshPreviewKey = previewKey
        if (!force && previewKey !== undefined && !servedCatalogPreviews.has(previewKey)) {
          const cached = activeSource === undefined
            ? undefined
            : cachedCatalogResponse(undefined, activeSource, localeKey)
          if (cached !== undefined) {
            servedCatalogPreviews.add(previewKey)
            if (!signal.aborted && !res.destroyed) sendJson(res, 200, cached)
            return
          }
        }
        let index: CatalogFullIndex | undefined
        try {
          index = await service.scanCatalog(signal, {
            // A plain Discover open takes whatever snapshot exists; only the
            // refresh that follows is allowed to wait on the provider.
            allowStale: !force,
            force,
            ...(locale === null || locale === '' ? {} : { locale }),
            ...(scope === undefined ? {} : { expectedSourceRecordId: scope.sourceRecordId }),
          })
        } catch (cause) {
          if (!signal.aborted && !res.destroyed) sendCatalogFailure(res, cause)
          return
        }
        signal.throwIfAborted()
        const built = buildCatalogResponse(index, query, scope)
        const response: MarketCatalogResponse = { ...built, ...await catalogIncompatibility(built.results, signal) }
        if (!signal.aborted && !res.destroyed) sendJson(res, 200, response)
        if (previewKey !== undefined && previewSourceRecordId !== undefined
          && index !== undefined && !generationController.signal.aborted) {
          servedCatalogPreviews.add(previewKey)
          void persistCatalogResponse(response, previewSourceRecordId, localeKey)
        }
      } catch {
        if (refreshPreviewKey !== undefined) servedCatalogPreviews.delete(refreshPreviewKey)
        if (!signal.aborted && !res.destroyed) sendJson(res, 400, { error: 'invalid catalog query' })
      } finally {
        stopWatching()
      }
    }}),
    ctx.webServer.register({ kind: 'exact', path: ROUTE_ASSETS, handler: async (req, res) => {
      if (!requestAllowed(req, expectedPort)) {
        sendJson(res, 403, { error: 'market request authority rejected' })
        return
      }
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'market media requires GET' })
        return
      }
      const requestUrl = new URL(req.url ?? '/', 'http://localhost')
      const refs = requestUrl.searchParams.getAll('ref')
      const assetRef = refs.length === 1 ? refs[0] : undefined
      if (assetRef === undefined || !MARKET_MEDIA_ASSET_REF_PATTERN.test(assetRef)) {
        sendJson(res, 404, { error: 'market media unavailable' })
        return
      }
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, generationController.signal])
      const stopWatching = abortOnDisconnect(req, res, controller)
      try {
        const asset = await media.resolve(assetRef, signal)
        if (signal.aborted || res.destroyed) return
        if (asset === undefined) {
          sendJson(res, 404, { error: 'market media unavailable' })
          return
        }
        res.setHeader('cache-control', 'private, max-age=3600')
        res.setHeader('content-type', asset.contentType)
        res.setHeader('content-length', String(asset.body.byteLength))
        res.setHeader('content-disposition', 'inline')
        res.setHeader('etag', asset.etag)
        res.setHeader('x-content-type-options', 'nosniff')
        res.setHeader('cross-origin-resource-policy', 'same-origin')
        res.setHeader('content-security-policy', "default-src 'none'; sandbox")
        res.setHeader('referrer-policy', 'no-referrer')
        if (req.headers['if-none-match'] === asset.etag) {
          res.statusCode = 304
          res.removeHeader('content-length')
          res.end()
          return
        }
        res.statusCode = 200
        res.end(asset.body)
      } catch {
        if (!signal.aborted && !res.destroyed) sendJson(res, 404, { error: 'market media unavailable' })
      } finally {
        stopWatching()
      }
    }}),
    ctx.webServer.register({ kind: 'exact', path: ROUTE_SOURCES, handler: async (req, res, peer) => {
      if (req.method !== 'POST' || !mutationAllowed(req, expectedPort, peer)) {
        sendJson(res, 405, { error: 'source changes require a local same-origin POST' })
        return
      }
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, generationController.signal])
      const stopWatching = abortOnDisconnect(req, res, controller)
      try {
        const mutation = asMutation(await readJson(req, signal))
        await mutateSource(mutation, signal)
        if (!signal.aborted && !res.destroyed) sendJson(res, 200, { sources: await service.listSources() })
      } catch (cause) {
        if (!signal.aborted && !res.destroyed) {
          sendJson(res, 400, { error: cause instanceof Error ? cause.message : 'source change failed' })
        }
      } finally {
        stopWatching()
      }
    }}),
    // Product overlay: the plugin docs center, opened in the browser already signed in. The Key
    // never leaves this process except to the market itself, which trades it for a code that
    // works once within 60 seconds; only the code goes into the address.
    ctx.webServer.register({ kind: 'exact', path: ROUTE_DOCS_LINK, handler: async (req, res, peer) => {
      if (req.method !== 'POST' || !mutationAllowed(req, expectedPort, peer)) {
        sendJson(res, 405, { error: 'opening the docs requires a local same-origin POST' })
        return
      }
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, generationController.signal, AbortSignal.timeout(10000)])
      const stopWatching = abortOnDisconnect(req, res, controller)
      try {
        const request = await readJson(req, signal) as { readonly pluginId?: unknown }
        const pluginId = typeof request?.pluginId === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/u.test(request.pluginId) ? request.pluginId : ''
        const target = new URL('/docs', "https://market.tokensapi.ai")
        target.hash = '/' + pluginId
        const key = await readMarketKey()
        if (key) {
          try {
            const response = await fetch(new URL('/v1/docs/codes', "https://market.tokensapi.ai"), {
              method: 'POST', headers: { authorization: 'Bearer ' + key, accept: 'application/json' }, signal,
            })
            const issued = response.ok ? await response.json() as { readonly code?: unknown } : undefined
            if (typeof issued?.code === 'string' && /^[a-f0-9]{64}$/u.test(issued.code)) target.searchParams.set('code', issued.code)
          } catch {
            // No code: the docs center still opens and asks the reader to sign in.
          }
        }
        if (!signal.aborted && !res.destroyed) sendJson(res, 200, { url: target.href })
      } catch (cause) {
        if (!signal.aborted && !res.destroyed) sendJson(res, 400, { error: cause instanceof Error ? cause.message : 'docs link failed' })
      } finally {
        stopWatching()
      }
    }}),
    // Product overlay: per-version release notes for a plugin's details and its update
    // confirmation, read from the market with the same restricted client (and the same Key
    // hook) as the catalog. A failure answers 502 and the client shows that the notes are
    // unavailable; it never blocks an install or an update.
    ctx.webServer.register({ kind: 'exact', path: ROUTE_PLUGIN_NOTES, handler: async (req, res) => {
      if (req.method !== 'GET' || !requestAllowed(req, expectedPort)) {
        sendJson(res, 405, { error: 'plugin notes require a local GET' })
        return
      }
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, generationController.signal, AbortSignal.timeout(10000)])
      const stopWatching = abortOnDisconnect(req, res, controller)
      const answer = (status: number, value: unknown) => {
        if (!controller.signal.aborted && !generationController.signal.aborted && !res.destroyed) sendJson(res, status, value)
      }
      try {
        const query = new URL(req.url ?? '/', 'http://localhost').searchParams
        const to = query.get('to')
        const from = query.get('from')
        if (!pluginNotesVersion(to) || (from !== null && !pluginNotesVersion(from))) {
          answer(400, { error: 'plugin notes need exact versions' })
          return
        }
        let itemId = query.get('itemId') ?? undefined
        const packageName = query.get('packageName')
        if (itemId === undefined && packageName !== null) {
          const index = await service.scanCatalog(signal)
          itemId = index?.snapshots.flatMap(snapshot => snapshot.items).find(item => item.package?.name === packageName)?.id
        }
        if (itemId === undefined || !/^[a-z0-9][a-z0-9-]{0,79}$/u.test(itemId)) {
          answer(404, { error: 'this plugin is not in the market catalog' })
          return
        }
        const target = new URL('/v1/plugins/' + encodeURIComponent(itemId) + '/notes', "https://market.tokensapi.ai")
        if (from !== null) target.searchParams.set('from', from)
        target.searchParams.set('to', to)
        const response = await restrictedHttpClient.getJson(target.href, signal, { allowedOrigin: "https://market.tokensapi.ai" })
        answer(200, { items: pluginNotesItems(response.value) })
      } catch {
        answer(502, { error: 'plugin notes unavailable' })
      } finally {
        stopWatching()
      }
    }}),
  ]
  if (desktopActionsProvider !== undefined) {
    routes.push(
      ctx.webServer.register({ kind: 'exact', path: ROUTE_OPEN_TERMINAL, handler: async (req, res, peer) => {
        if (req.method !== 'POST' || !mutationAllowed(req, expectedPort, peer)) {
          sendJson(res, 405, { error: 'opening DSH Terminal requires a local same-origin POST' })
          return
        }
        const actions = desktopActionsProvider.get()
        if (actions?.openTerminal === undefined) {
          sendJson(res, 503, { error: 'desktop actions are unavailable' })
          return
        }
        const controller = new AbortController()
        const signal = AbortSignal.any([controller.signal, generationController.signal])
        const stopWatching = abortOnDisconnect(req, res, controller)
        try {
          asEmptyDesktopAction(await readOperationJson(req, signal))
          signal.throwIfAborted()
          actions.openTerminal()
          if (!signal.aborted && !res.destroyed) sendJson(res, 200, { ok: true })
        } catch (cause) {
          if (!signal.aborted && !res.destroyed) sendInstallError(res, cause)
        } finally {
          stopWatching()
        }
      }}),
      ctx.webServer.register({ kind: 'exact', path: ROUTE_RESTART, handler: async (req, res, peer) => {
        if (req.method !== 'POST' || !mutationAllowed(req, expectedPort, peer)) {
          sendJson(res, 405, { error: 'restarting requires a local same-origin POST' })
          return
        }
        const actions = desktopActionsProvider.get()
        const requestRestart = actions?.requestRestart
        if (requestRestart === undefined) {
          sendJson(res, 503, { error: 'desktop actions are unavailable' })
          return
        }
        const controller = new AbortController()
        const signal = AbortSignal.any([controller.signal, generationController.signal])
        const stopWatching = abortOnDisconnect(req, res, controller)
        try {
          asEmptyDesktopAction(await readOperationJson(req, signal))
          signal.throwIfAborted()
          if (res.destroyed) return
          sendJson(res, 200, { ok: true })
          // The relaunch asks the user to confirm and then ends the process, so
          // the acknowledgement is flushed before the action is queued.
          const queue = () => {
            void Promise.resolve(requestRestart.call(actions)).catch((cause: unknown) => {
              ctx.logger.error(`@tokensapi/dsh-market: the requested restart failed: ${
                cause instanceof Error ? cause.message : String(cause)
              }`)
            })
          }
          if (res.writableFinished) queue()
          else res.once('finish', queue)
        } catch (cause) {
          if (!signal.aborted && !res.destroyed) sendInstallError(res, cause)
        } finally {
          stopWatching()
        }
      }}),
    )
  }
  const updatePackages = async (signal: AbortSignal): Promise<ReadonlyMap<string, UpdateTarget>> => {
    const index = await service.scanCatalog(signal, { force: true })
    if (index === undefined) throw new MarketInstallError('not-available', 'The authorized market catalog is unavailable.')
    return new Map(index.snapshots.flatMap(snapshot => snapshot.items.flatMap(item =>
      item.installSource === undefined && (item.package?.registry === 'npm' || item.package?.registry === 'tokenscowork')
        ? [[item.package.name, { packageRegistry: item.package.registry, itemId: item.id,
          ...(item.latestVersion === undefined ? {} : { latestVersion: item.latestVersion }) }] as const]
        : [])))
  }
  if (installProvider !== undefined) {
    routes.push(
      ctx.webServer.register({ kind: 'exact', path: ROUTE_INSTALLABLE, handler: async (req, res) => {
        if (req.method !== 'GET' || !requestAllowed(req, expectedPort)) {
          sendJson(res, 405, { error: 'market installable catalog requires a local GET' })
          return
        }
        const install = installProvider.get()
        if (install === undefined) {
          sendJson(res, 503, { error: 'market package operations are unavailable' })
          return
        }
        const controller = new AbortController()
        const signal = AbortSignal.any([controller.signal, generationController.signal])
        const stopWatching = abortOnDisconnect(req, res, controller)
        try {
          const requestUrl = new URL(req.url ?? '/', 'http://localhost')
          const localeValues = requestUrl.searchParams.getAll('locale')
          const refreshValues = requestUrl.searchParams.getAll('refresh')
          const queryValues = requestUrl.searchParams.getAll('q')
          const sourceRecordIds = requestUrl.searchParams.getAll('sourceRecordId')
          const cursors = requestUrl.searchParams.getAll('cursor')
          const categories = requestUrl.searchParams.getAll('category')
          if (
            localeValues.length > 1
            || queryValues.length > 1
            || sourceRecordIds.length > 1
            || cursors.length > 1
            || cursors.length > sourceRecordIds.length
            || refreshValues.length > 1
            || refreshValues.length === 1 && refreshValues[0] !== '1'
          ) throw new MarketInstallError('invalid-request', 'The installable catalog query was invalid.')
          const force = refreshValues.length === 1
          const localeKey = localeValues[0] ?? ''
          const activeSource = (await service.listSources()).find(source => source.enabled)
          if (activeSource === undefined) {
            throw new MarketInstallError('not-available', 'No catalog source is active.')
          }
          if (sourceRecordIds[0] !== undefined && sourceRecordIds[0] !== activeSource.sourceRecordId) {
            throw new MarketInstallError('invalid-request', 'The installable catalog source is not active.')
          }
          const query = {
            limit: 200,
            ...(queryValues[0]?.trim() ? { q: queryValues[0].trim() } : {}),
            ...(categories.length === 0 ? {} : { category: categories }),
            ...(localeKey === '' ? {} : { locale: localeKey }),
          }
          const scope: CatalogFetchScope = {
            sourceRecordId: activeSource.sourceRecordId,
            ...(cursors[0] === undefined ? {} : { cursor: cursors[0] }),
          }
          const providerQuery = activeSource.adapterId === DSHFIND_ADAPTER_ID
            || isDsh1024StoreAdapterId(activeSource.adapterId)
          let results: readonly MarketCatalogSourceResult[]
          let metadata: MarketCatalogMetadata | undefined
          if (providerQuery) {
            results = await service.fetchProvider(query, signal, scope, { force })
          } else {
            const index = await service.scanCatalog(signal, {
              force,
              ...(localeKey === '' ? {} : { locale: localeKey }),
              expectedSourceRecordId: activeSource.sourceRecordId,
            })
            results = index === undefined ? [] : service.queryCatalog(index, query, scope)
            if (index !== undefined) metadata = catalogMetadata(index)
          }
          const result = results.find(value => value.source.sourceRecordId === activeSource.sourceRecordId)
          if (result?.snapshot === undefined || result.error !== undefined) {
            throw new MarketInstallError('not-available', 'The installable catalog page is unavailable.')
          }
          const page = install.listInstallablePage(
            result.source,
            result.snapshot,
            result.categories ?? [...new Set(result.snapshot.items.flatMap(item => item.categories ?? []))]
              .sort((left, right) => left.localeCompare(right, 'en', { sensitivity: 'base' })),
            signal,
            metadata,
          )
          const response: MarketInstallableResponse = { ...page, ...await catalogIncompatibility([result], signal) }
          if (!signal.aborted && !res.destroyed) sendJson(res, 200, response)
        } catch (cause) {
          if (!signal.aborted && !res.destroyed) sendInstallError(res, cause)
        } finally {
          stopWatching()
        }
      }}),
      // TokensCowork: 0.7.x plugins the 0.8 upgrade did not carry over (GET), and the person's answer (POST).
      ctx.webServer.register({ kind: 'exact', path: ROUTE_MIGRATION, handler: async (req, res, peer) => {
        const reading = req.method === 'GET'
        if (reading ? !requestAllowed(req, expectedPort) : req.method !== 'POST' || !mutationAllowed(req, expectedPort, peer)) {
          sendJson(res, 405, { error: 'the market migration requires a local GET or same-origin POST' })
          return
        }
        const install = installProvider.get()
        if (install === undefined) {
          sendJson(res, 503, { error: 'market package operations are unavailable' })
          return
        }
        const controller = new AbortController()
        const signal = AbortSignal.any([controller.signal, generationController.signal])
        const stopWatching = abortOnDisconnect(req, res, controller)
        try {
          if (reading) {
            const migration = await install.readMigration(signal)
            if (!signal.aborted && !res.destroyed) sendJson(res, 200, migration)
            return
          }
          const request = await readOperationJson(req, signal)
          const outcome = typeof request === 'object' && request !== null && exactKeys(request as Record<string, unknown>, ['outcome'])
            ? (request as { outcome?: unknown }).outcome : undefined
          if (outcome !== 'reinstalled' && outcome !== 'dismissed') {
            throw new MarketInstallError('invalid-request', 'Invalid migration answer.')
          }
          signal.throwIfAborted()
          await install.settleMigration(outcome)
          if (!signal.aborted && !res.destroyed) sendJson(res, 200, { ok: true })
        } catch (cause) {
          if (!signal.aborted && !res.destroyed) sendInstallError(res, cause)
        } finally {
          stopWatching()
        }
      }}),
      ctx.webServer.register({ kind: 'exact', path: ROUTE_INSTALLATIONS, handler: async (req, res) => {
        if (req.method !== 'GET' || !requestAllowed(req, expectedPort)) {
          sendJson(res, 405, { error: 'market installations require a local GET' })
          return
        }
        const install = installProvider.get()
        if (install === undefined) {
          sendJson(res, 503, { error: 'market package operations are unavailable' })
          return
        }
        const controller = new AbortController()
        const signal = AbortSignal.any([controller.signal, generationController.signal])
        const stopWatching = abortOnDisconnect(req, res, controller)
        try {
          let installations = await install.listInstallations(signal)
          if (new URL(req.url ?? '/', 'http://localhost').searchParams.get('updates') === '1'
            && installations.some(canCheckUpdate)) {
            // One bounded scan: a slow catalog degrades the badges, never the list.
            const scanSignal = AbortSignal.any([signal, AbortSignal.timeout(15000)])
            let phase: 'catalog scan' | 'version check' = 'catalog scan'
            try {
              const allowed = await updatePackages(scanSignal)
              phase = 'version check'
              installations = await install.checkUpdates(installations, allowed, scanSignal)
            } catch (cause) {
              try { ctx.logger.error(describeUpdateCheckFailure(installations.filter(canCheckUpdate).length + ' installed plugins', phase, cause)) } catch {}
              installations = installations.map(item => canCheckUpdate(item) ? { ...item, updateStatus: 'failed' as const } : item)
            }
          }
          if (!signal.aborted && !res.destroyed) sendJson(res, 200, { installations })
        } catch (cause) {
          if (!signal.aborted && !res.destroyed) sendInstallError(res, cause)
        } finally {
          stopWatching()
        }
      }}),
      ctx.webServer.register({ kind: 'exact', path: ROUTE_OPERATION_PREVIEW, handler: async (req, res, peer) => {
        if (req.method !== 'POST' || !mutationAllowed(req, expectedPort, peer)) {
          sendJson(res, 405, { error: 'market package previews require a local same-origin POST' })
          return
        }
        const controller = new AbortController()
        const signal = AbortSignal.any([controller.signal, generationController.signal])
        const stopWatching = abortOnDisconnect(req, res, controller)
        try {
          const request = asOperationPreview(await readOperationJson(req, signal))
          const install = installProvider.get()
          if (install === undefined) {
            throw new MarketInstallError('not-available', 'Market package operations are unavailable.')
          }
          let preview
          if (request.action === 'update') {
            const packageName = request.packageName
            const authorize = async (operationSignal: AbortSignal): Promise<UpdateTarget> => {
              const target = (await updatePackages(operationSignal)).get(packageName)
              if (target === undefined) {
                throw new MarketInstallError('not-available', 'This plugin is no longer available for update in your organization.')
              }
              return target
            }
            preview = await install.previewUpdate(packageName, signal, authorize)
          } else if (request.action === 'install') {
            preview = await install.previewInstall(request.sourceRecordId, request.itemId, signal)
          } else {
            preview = await install.previewUninstallPackage(request.packageName, signal)
          }
          const { intent, ...summary } = preview
          if (!signal.aborted && !res.destroyed) sendJson(res, 200, { ...summary, previewId: intent })
        } catch (cause) {
          if (!signal.aborted && !res.destroyed) sendInstallError(res, cause)
        } finally {
          stopWatching()
        }
      }}),
      ctx.webServer.register({ kind: 'exact', path: ROUTE_OPERATION_EXECUTE, handler: async (req, res, peer) => {
        if (req.method !== 'POST' || !mutationAllowed(req, expectedPort, peer)) {
          sendJson(res, 405, { error: 'market package execution requires a local same-origin POST' })
          return
        }
        const controller = new AbortController()
        const signal = AbortSignal.any([controller.signal, generationController.signal])
        const stopWatching = abortOnDisconnect(req, res, controller)
        try {
          const previewId = asOperationExecute(await readOperationJson(req, signal))
          const install = installProvider.get()
          if (install === undefined) {
            throw new MarketInstallError('not-available', 'Market package operations are unavailable.')
          }
          // Once accepted, the Host owns the profile mutation even if the
          // renderer closes before receiving the response.
          const result = await install.executePreview(previewId, generationController.signal)
          if (!signal.aborted && !res.destroyed) sendJson(res, 200, result)
        } catch (cause) {
          if (!signal.aborted && !res.destroyed) sendInstallError(res, cause)
        } finally {
          stopWatching()
        }
      }}),
      ctx.webServer.register({ kind: 'exact', path: ROUTE_INSTALLATION_ENABLED, handler: async (req, res, peer) => {
        if (req.method !== 'POST' || !mutationAllowed(req, expectedPort, peer)) {
          sendJson(res, 405, { error: 'market plugin toggles require a local same-origin POST' })
          return
        }
        const controller = new AbortController()
        const signal = AbortSignal.any([controller.signal, generationController.signal])
        const stopWatching = abortOnDisconnect(req, res, controller)
        try {
          const request = asInstallationToggle(await readOperationJson(req, signal))
          const install = installProvider.get()
          if (install === undefined) {
            throw new MarketInstallError('not-available', 'Market package operations are unavailable.')
          }
          // The selection write is Host-owned once accepted, like every package mutation.
          const result = await install.setEnabled(request.packageName, request.enabled, generationController.signal)
          if (!signal.aborted && !res.destroyed) sendJson(res, 200, result)
        } catch (cause) {
          if (!signal.aborted && !res.destroyed) sendInstallError(res, cause)
        } finally {
          stopWatching()
        }
      }}),
    )
  }
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    generationController.abort(new DOMException('Market plugin generation was disposed', 'AbortError'))
    media.dispose()
    routes.forEach(dispose => dispose())
  }
}

export const marketRoutes = {
  state: ROUTE_STATE,
  sources: ROUTE_SOURCES,
  catalog: ROUTE_CATALOG,
  installable: ROUTE_INSTALLABLE,
  assets: ROUTE_ASSETS,
  installations: ROUTE_INSTALLATIONS,
  installationEnabled: ROUTE_INSTALLATION_ENABLED,
  openTerminal: ROUTE_OPEN_TERMINAL,
  restart: ROUTE_RESTART,
  operationPreview: ROUTE_OPERATION_PREVIEW,
  operationExecute: ROUTE_OPERATION_EXECUTE,
  migration: ROUTE_MIGRATION,
}
