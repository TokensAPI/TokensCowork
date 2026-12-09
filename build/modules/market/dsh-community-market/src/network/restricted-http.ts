import dns from 'node:dns'
import { isIP } from 'node:net'
import https from 'node:https'
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http'
import type { CatalogHttpClient, CatalogHttpRequestPolicy, CatalogHttpResponse } from '../contracts/types.js'
import {
  createBlockedAddresses,
  createSyntheticProxyAddresses,
} from './blocked-subnets.js'

const MAX_REDIRECTS = 3
const MAX_BODY_BYTES = 2 * 1024 * 1024
const CONNECT_TIMEOUT_MS = 8_000
const FIRST_BYTE_TIMEOUT_MS = 12_000
const TOTAL_TIMEOUT_MS = 30_000
/**
 * Product policy: the budget for one catalog request made against the pinned
 * product source. A proxied request costs about 1.1 s including its TLS
 * handshake and the catalog page is under a kilobyte, but a hung handshake can
 * sit for tens of seconds. Catalog scans are serialized per source, so that
 * one connection holds every later request behind it for as long as the budget
 * lasts; 8 seconds leaves room for a slow handshake and still releases the
 * scan lock while the user is still looking at the page. Other clients
 * (1024Store, dshfind, the npm Registry) keep the upstream default.
 */
const PRODUCT_CATALOG_REQUEST_BUDGET_MS = 8000

export class CatalogNetworkError extends Error {
  constructor(readonly code: 'invalid-url' | 'blocked-address' | 'redirect' | 'timeout' | 'http' | 'response') {
    super(`catalog request failed: ${code}`)
    this.name = 'CatalogNetworkError'
  }
}

const blockedAddresses = createBlockedAddresses()

export interface PinnedAddress {
  readonly address: string
  readonly family: 4 | 6
}

interface RestrictedHttpResponse {
  readonly statusCode: number
  readonly headers: IncomingHttpHeaders
  readonly body: Buffer
}

export interface RestrictedHttpClientOptions {
  /**
   * Exact, reviewed hostnames that may resolve through a local proxy's
   * RFC 2544 fake-IP range. User-provided catalog hosts must never be added.
   */
  readonly authorization?: (url: URL) => Promise<string | undefined>
  readonly syntheticProxyHostnames?: readonly string[]
  readonly lookupAddresses?: (hostname: string) => Promise<readonly PinnedAddress[]>
  readonly resolveAddress?: (hostname: string) => Promise<PinnedAddress>
  readonly request?: (
    url: URL,
    signal: AbortSignal,
    pinned: PinnedAddress,
  ) => Promise<RestrictedHttpResponse>
  readonly totalTimeoutMs?: number
  readonly maxBodyBytes?: number
}

const syntheticProxyAddresses = createSyntheticProxyAddresses()

function assertSafeAddress(address: string, allowSyntheticProxyAddress = false): 4 | 6 {
  const normalized = address.replace(/^\[|\]$/gu, '').split('%', 1)[0]!
  const family = isIP(normalized)
  const addressFamily = family === 4 ? 'ipv4' : 'ipv6'
  const allowedSyntheticAddress = allowSyntheticProxyAddress
    && family === 4
    && syntheticProxyAddresses.check(normalized, 'ipv4')
  if (family === 0 || blockedAddresses.check(normalized, addressFamily) && !allowedSyntheticAddress) {
    throw new CatalogNetworkError('blocked-address')
  }
  return family as 4 | 6
}

export function pinnedLookupResult(options: { readonly all?: boolean | undefined }, pinned: PinnedAddress): PinnedAddress | PinnedAddress[] {
  return options.all ? [pinned] : pinned
}

function validateUrl(value: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new CatalogNetworkError('invalid-url')
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.port && url.port !== '443') {
    throw new CatalogNetworkError('invalid-url')
  }
  return url
}

function readBody(response: IncomingMessage, maxBodyBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    response.on('data', (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > maxBodyBytes) {
        response.destroy(new CatalogNetworkError('response'))
        return
      }
      chunks.push(buffer)
    })
    response.once('end', () => resolve(Buffer.concat(chunks)))
    response.once('error', reject)
  })
}

async function defaultLookupAddresses(hostname: string): Promise<readonly PinnedAddress[]> {
  const entries = await dns.promises.lookup(hostname, { all: true, verbatim: true })
  return entries.map(entry => ({
    address: entry.address,
    family: entry.family === 6 ? 6 : 4,
  }))
}

async function resolvePinnedAddress(
  hostname: string,
  lookupAddresses: (hostname: string) => Promise<readonly PinnedAddress[]>,
  syntheticProxyHostnames: ReadonlySet<string>,
): Promise<PinnedAddress> {
  const literal = hostname.replace(/^\[|\]$/gu, '')
  if (isIP(literal)) return { address: literal, family: assertSafeAddress(literal) }
  const addresses = await lookupAddresses(hostname)
  if (addresses.length === 0) throw new CatalogNetworkError('blocked-address')
  const allowSyntheticProxyAddress = syntheticProxyHostnames.has(hostname.toLowerCase())
  // 产品覆盖：fake-IP 代理可能同时返回 IPv4 与 IPv6 假地址，而豁免网段只有
  // IPv4（198.18.0.0/15）。豁免主机名仅保留能通过校验的地址；非豁免主机名
  // 保持任一地址越界即拒绝的上游原语义。
  const usable = []
  for (const entry of addresses) {
    if (!allowSyntheticProxyAddress) {
      if (entry.family !== assertSafeAddress(entry.address, false)) {
        throw new CatalogNetworkError('blocked-address')
      }
      usable.push(entry)
      continue
    }
    try {
      if (entry.family === assertSafeAddress(entry.address, true)) usable.push(entry)
    } catch {}
  }
  const first = usable[0]
  if (first === undefined) throw new CatalogNetworkError('blocked-address')
  return { address: first.address, family: first.family }
}

function requestOnce(
  url: URL,
  signal: AbortSignal,
  pinned: PinnedAddress,
  maxBodyBytes: number,
  authorization?: string,
): Promise<RestrictedHttpResponse> {
  return new Promise((resolve, reject) => {
    let settled = false
    let firstByteTimer: NodeJS.Timeout | undefined
    const finish = (callback: () => void) => {
      if (settled) return
      settled = true
      if (firstByteTimer !== undefined) clearTimeout(firstByteTimer)
      callback()
    }
    const request = https.request(url, {
      method: 'GET',
      headers: {
        ...(authorization ? { authorization } : {}),
        accept: 'application/json',
        'accept-encoding': 'identity',
        'user-agent': 'dsh-community-market/0.1',
        'x-dsh-catalog-registries': 'npm tokenscowork',
      },
      servername: url.hostname,
      lookup: (_hostname, options, callback) => {
        const result = pinnedLookupResult(options, pinned)
        if (Array.isArray(result)) callback(null, result)
        else callback(null, result.address, result.family)
      },
      signal,
      timeout: CONNECT_TIMEOUT_MS,
    }, response => {
      if (firstByteTimer !== undefined) {
        clearTimeout(firstByteTimer)
        firstByteTimer = undefined
      }
      void readBody(response, maxBodyBytes).then(
        body => finish(() => resolve({
          statusCode: response.statusCode ?? 0,
          headers: response.headers,
          body,
        })),
        cause => finish(() => reject(cause)),
      )
    })
    firstByteTimer = setTimeout(() => {
      request.destroy(new CatalogNetworkError('timeout'))
    }, FIRST_BYTE_TIMEOUT_MS)
    request.once('error', cause => finish(() => reject(cause)))
    request.once('timeout', () => request.destroy(new CatalogNetworkError('timeout')))
    request.end()
  })
}

async function fetchJson(
  start: string,
  signal: AbortSignal,
  resolveAddress: (hostname: string) => Promise<PinnedAddress>,
  request: (url: URL, signal: AbortSignal, pinned: PinnedAddress) => Promise<RestrictedHttpResponse>,
  allowedOrigin: string | undefined,
  redirectCount = 0,
): Promise<CatalogHttpResponse> {
  if (signal.aborted) throw new CatalogNetworkError('timeout')
  const url = validateUrl(start)
  if (allowedOrigin !== undefined && url.origin !== allowedOrigin) throw new CatalogNetworkError('redirect')
  if (redirectCount > MAX_REDIRECTS) throw new CatalogNetworkError('redirect')
  const pinned = await resolveAddress(url.hostname)
  if (signal.aborted) throw new CatalogNetworkError('timeout')
  const response = await request(url, signal, pinned)
  const status = response.statusCode
  if (status >= 300 && status < 400) {
    const location = response.headers.location
    if (location === undefined) throw new CatalogNetworkError('redirect')
    return await fetchJson(
      new URL(location, url).href,
      signal,
      resolveAddress,
      request,
      allowedOrigin,
      redirectCount + 1,
    )
  }
  if (status < 200 || status >= 300) throw new CatalogNetworkError('http')
  const contentType = response.headers['content-type'] ?? ''
  const encoding = response.headers['content-encoding']
  if (!/^(?:application\/json|application\/[^;]+\+json)(?:;|$)/iu.test(contentType)
    || encoding !== undefined && encoding !== 'identity') {
    throw new CatalogNetworkError('response')
  }
  let value: unknown
  try {
    value = JSON.parse(response.body.toString('utf8')) as unknown
  } catch {
    throw new CatalogNetworkError('response')
  }
  return { value, finalUrl: url.href }
}

export function createRestrictedHttpClient(
  options: RestrictedHttpClientOptions = {},
): CatalogHttpClient {
  const syntheticProxyHostnames = new Set(
    (options.syntheticProxyHostnames ?? []).map(hostname => hostname.toLowerCase()),
  )
  const lookupAddresses = options.lookupAddresses ?? defaultLookupAddresses
  const resolveAddress = options.resolveAddress
    ?? (async hostname => await resolvePinnedAddress(hostname, lookupAddresses, syntheticProxyHostnames))
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES
  const request = options.request
    ?? (async (url, signal, pinned) => await requestOnce(url, signal, pinned, maxBodyBytes, await options.authorization?.(url)))
  const totalTimeoutMs = options.totalTimeoutMs ?? TOTAL_TIMEOUT_MS

  return {
    async getJson(start, signal, policy: CatalogHttpRequestPolicy = {}) {
      if (signal.aborted) throw new CatalogNetworkError('timeout')
      const totalController = new AbortController()
      let rejectAbort!: (cause: unknown) => void
      const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject })
      const onAbort = () => {
        const cause = signal.reason ?? new DOMException('The operation was aborted', 'AbortError')
        totalController.abort(cause)
        rejectAbort(cause)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      let totalTimer!: NodeJS.Timeout
      const timedOut = new Promise<never>((_resolve, reject) => {
        totalTimer = setTimeout(() => {
          const cause = new CatalogNetworkError('timeout')
          totalController.abort(cause)
          reject(cause)
        }, totalTimeoutMs)
      })
      const operation = fetchJson(start, totalController.signal, resolveAddress, request, policy.allowedOrigin)
      try {
        return await Promise.race([operation, aborted, timedOut])
      } finally {
        clearTimeout(totalTimer)
        signal.removeEventListener('abort', onAbort)
      }
    },
  }
}

export interface CachedCatalogHttpClientOptions {
  readonly ttlMs?: number
  readonly now?: () => number
  readonly maxEntries?: number
}

interface CachedCatalogResponse {
  response?: CatalogHttpResponse
  savedAt?: number
  inFlight?: Promise<CatalogHttpResponse>
  inFlightController?: AbortController
  waiters: number
}

/**
 * Drop expired or abandoned entries first, then the least recently used ones,
 * until the cache is back within bounds. Entries whose request is still in
 * flight are skipped so concurrent reads of the same URL keep collapsing into
 * one delegate request; their object graph is collected once the last waiter
 * settles if they were already removed.
 */
function isCachedEntryFresh(
  entry: CachedCatalogResponse,
  now: () => number,
  ttlMs: number,
): boolean {
  return entry.response !== undefined && entry.savedAt !== undefined && now() - entry.savedAt < ttlMs
}

function evictCachedEntries(
  cache: Map<string, CachedCatalogResponse>,
  maxEntries: number,
  now: () => number,
  ttlMs: number,
): void {
  if (cache.size <= maxEntries) return
  for (const [key, entry] of cache) {
    if (entry.inFlight !== undefined) continue
    if (entry.response === undefined || !isCachedEntryFresh(entry, now, ttlMs)) cache.delete(key)
  }
  for (const [key, entry] of cache) {
    if (cache.size <= maxEntries) return
    if (entry.inFlight !== undefined) continue
    cache.delete(key)
  }
}

function awaitCachedResponse(
  promise: Promise<CatalogHttpResponse>,
  signal: AbortSignal,
  release: () => void,
): Promise<CatalogHttpResponse> {
  const abortReason = () => signal.reason ?? new DOMException('The operation was aborted', 'AbortError')
  if (signal.aborted) {
    release()
    return Promise.reject(abortReason())
  }
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (callback: () => void) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      release()
      callback()
    }
    const onAbort = () => finish(() => reject(abortReason()))
    signal.addEventListener('abort', onAbort, { once: true })
    void promise.then(
      response => finish(() => resolve(response)),
      cause => finish(() => reject(cause)),
    )
  })
}

/** Cache completed catalog responses and collapse concurrent reads by URL. */
export function createCachedCatalogHttpClient(
  delegate: CatalogHttpClient,
  options: CachedCatalogHttpClientOptions = {},
): CatalogHttpClient {
  const ttlMs = options.ttlMs ?? 5 * 60 * 1000
  const now = options.now ?? Date.now
  const maxEntries = options.maxEntries ?? 256
  const cache = new Map<string, CachedCatalogResponse>()
  return {
    async getJson(url, signal, policy: CatalogHttpRequestPolicy = {}) {
      if (signal.aborted) {
        throw signal.reason ?? new DOMException('The operation was aborted', 'AbortError')
      }
      const key = `${policy.allowedOrigin ?? ''}\0${url}`
      let entry = cache.get(key)
      if (entry === undefined || policy.cacheMode === 'reload') {
        entry = { waiters: 0 }
        cache.set(key, entry)
      } else if (isCachedEntryFresh(entry, now, ttlMs)) {
        // Refresh insertion order so eviction removes the least recently used entry.
        cache.delete(key)
        cache.set(key, entry)
      }
      const cachedResponse = isCachedEntryFresh(entry, now, ttlMs) ? entry.response : undefined
      if (cachedResponse !== undefined) {
        return cachedResponse
      }
      if (entry.inFlight === undefined) {
        const inFlightController = new AbortController()
        entry.inFlightController = inFlightController
        const request = delegate.getJson(url, inFlightController.signal, policy)
        entry.inFlight = request
        // Evict only once the new entry is in flight: entries without a
        // response and without an in-flight request are eviction candidates,
        // and the freshly created one must not sweep itself.
        evictCachedEntries(cache, maxEntries, now, ttlMs)
        void request.then(
          response => {
            if (entry.inFlight !== request || inFlightController.signal.aborted) return
            entry.response = response
            entry.savedAt = now()
            // A URL that just paid a network refetch is recently used; move
            // it to the back of the LRU order unless eviction already
            // removed it (re-inserting would resurrect a dead entry).
            if (cache.get(key) === entry) {
              cache.delete(key)
              cache.set(key, entry)
            }
          },
          () => {},
        ).finally(() => {
          if (entry.inFlight === request) {
            delete entry.inFlight
            delete entry.inFlightController
          }
          // Eviction at request start skips in-flight entries, so a burst of
          // concurrent requests can leave the cache over the limit once they
          // all settle. Re-run eviction here so the bound holds without
          // waiting for the next request to come in.
          evictCachedEntries(cache, maxEntries, now, ttlMs)
        })
      }
      entry.waiters += 1
      let released = false
      return await awaitCachedResponse(entry.inFlight, signal, () => {
        if (released) return
        released = true
        entry.waiters -= 1
        if (entry.waiters === 0 && entry.inFlightController !== undefined) {
          const abandoned = entry.inFlight
          entry.inFlightController.abort()
          if (entry.inFlight === abandoned) {
            delete entry.inFlight
            delete entry.inFlightController
          }
        }
      })
    },
  }
}

let productMarketAuthorizationHook: ((url: URL) => Promise<string | undefined>) | undefined

/** Product overlay: install the market credential hook on the shared client. */
export function setProductMarketAuthorization(hook: (url: URL) => Promise<string | undefined>): void {
  productMarketAuthorizationHook = hook
}

export const restrictedHttpClient: CatalogHttpClient = createRestrictedHttpClient({
  // 产品覆盖：产品插件源在 fake-IP 代理下解析进保留网段，加入豁免。
  syntheticProxyHostnames: ['market.tokensapi.ai'],
  authorization: async (url) => productMarketAuthorizationHook?.(url),
  totalTimeoutMs: PRODUCT_CATALOG_REQUEST_BUDGET_MS,
})

export function createProductMarketAuthorization(readKey: () => Promise<string>) {
  return async (url: URL): Promise<string | undefined> => {
    if (url.origin !== "https://market.tokensapi.ai") return undefined
    if (!['/v1/plugins', '/v1/plugins/', '/roster.json'].includes(url.pathname)
      && !/^\/v1\/plugins\/[a-z0-9][a-z0-9-]{0,79}\/notes$/u.test(url.pathname)) return undefined
    const key = await readKey()
    return /^sk-\S{1,509}$/u.test(key) ? 'Bearer ' + key : undefined
  }
}
