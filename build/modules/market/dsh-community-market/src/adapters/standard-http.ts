import type { CatalogAdapter, CatalogFetchContext } from '../contracts/types.js'
import type { CatalogProviderPage } from '../contracts/generated/catalog-provider-page.js'
import type { CatalogSourceManifest } from '../contracts/generated/catalog-source.js'
import type { CatalogSnapshot } from '../contracts/generated/catalog-snapshot.js'
import { normalizeRepositoryIdentity } from '../contracts/identity.js'
import { normalizeCatalogQuery, serializeCatalogQuery } from '../contracts/query.js'
import { parseCatalogProviderPage, parseCatalogSnapshot, parseCatalogSource } from '../contracts/validate.js'

function safeHttpsUrl(value: string, label: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${label} is not a valid URL`)
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || (url.port && url.port !== '443')) {
    throw new Error(`${label} must use credential-free standard HTTPS port 443 without a fragment`)
  }
  return url
}

function requireOrigin(value: string, expectedOrigin: string, label: string): URL {
  const url = safeHttpsUrl(value, label)
  if (url.origin !== expectedOrigin) throw new Error(`${label} changed the registered source origin`)
  return url
}

export function assertStandardSourceTrustRoot(
  manifestUrlValue: string,
  manifestFinalUrl: string,
  endpointValue: string,
): string {
  const manifestUrl = safeHttpsUrl(manifestUrlValue, 'standard source manifest URL')
  requireOrigin(manifestFinalUrl, manifestUrl.origin, 'standard source manifest final URL')
  requireOrigin(endpointValue, manifestUrl.origin, 'standard source endpoint')
  return manifestUrl.origin
}

/**
 * Product policy: how long the product source's manifest may be reused. It
 * carries only the provider's identity claim and its query transport, both of
 * which change with a product release, yet re-reading it before every catalog
 * scan costs a second TLS handshake on a proxied link — about a second, paid
 * before the catalog request even starts. Only this one origin is reused: the
 * product builds and hosts that manifest, and the copy pinned in the source
 * record is the copy being served. Any other standard source keeps the
 * upstream contract, where the provider's own manifest is re-read every scan
 * and a drifted one is caught on the spot.
 */
const PRODUCT_MANIFEST_ORIGIN = "https://market.tokensapi.ai"
const SOURCE_MANIFEST_TTL_MS = 86400000

interface CachedSourceManifest {
  readonly manifest: CatalogSourceManifest
  readonly savedAt: number
}

/** Reusable manifests, keyed by source record and registered manifest URL. */
const sourceManifests = new Map<string, CachedSourceManifest>()

/** Drop a source's manifest, so its next scan reads one from the provider. */
export function forgetStandardSourceManifest(sourceRecordId: string): void {
  for (const key of [...sourceManifests.keys()]) {
    if (key.startsWith(`${sourceRecordId}\0`)) sourceManifests.delete(key)
  }
}

/**
 * The two claims a manifest has to keep whichever way it arrived: it describes
 * the provider the record was registered against, and its query endpoint stays
 * inside the registered origin.
 */
function acceptSourceManifest(
  manifest: CatalogSourceManifest,
  source: CatalogFetchContext['source'],
  registeredOrigin: string,
): CatalogSourceManifest {
  if (manifest.providerId !== source.providerId) {
    throw new Error('standard source provider identity changed after registration')
  }
  requireOrigin(manifest.transport.endpoint, registeredOrigin, 'standard source endpoint')
  return manifest
}

async function resolveSourceManifest(
  context: CatalogFetchContext,
  manifestUrl: string,
  registeredOrigin: string,
): Promise<CatalogSourceManifest> {
  const key = `${context.source.sourceRecordId}\0${manifestUrl}`
  const cached = sourceManifests.get(key)
  if (registeredOrigin === PRODUCT_MANIFEST_ORIGIN && context.force !== true) {
    if (cached !== undefined && Date.now() - cached.savedAt < SOURCE_MANIFEST_TTL_MS) return cached.manifest
    const pinned = context.source.manifest
    if (cached === undefined && pinned !== undefined) {
      // The registry validated this manifest against the record's provider
      // claim and registered origin before writing it, so reusing it reaches
      // the same trust root a fresh read would, without the handshake. Both
      // invariants are re-checked here rather than trusted from storage.
      const manifest = acceptSourceManifest(parseCatalogSource(pinned), context.source, registeredOrigin)
      sourceManifests.set(key, { manifest, savedAt: Date.now() })
      return manifest
    }
  }
  const response = await context.http.getJson(manifestUrl, context.signal, { allowedOrigin: registeredOrigin })
  const manifest = acceptSourceManifest(parseCatalogSource(response.value), context.source, registeredOrigin)
  assertStandardSourceTrustRoot(manifestUrl, response.finalUrl, manifest.transport.endpoint)
  if (registeredOrigin === PRODUCT_MANIFEST_ORIGIN) sourceManifests.set(key, { manifest, savedAt: Date.now() })
  return manifest
}

export function snapshotFromStandardPage(
  page: CatalogProviderPage,
  context: Pick<CatalogFetchContext, 'source' | 'media'>,
  finalUrl: string,
): CatalogSnapshot {
  const fetchedAt = new Date().toISOString()
  const providerOrigin = new URL(finalUrl).origin
  return parseCatalogSnapshot({
    schemaVersion: '1.0.0',
    source: {
      sourceRecordId: context.source.sourceRecordId,
      providerId: context.source.providerId,
      adapterId: context.source.adapterId,
      registrationKind: context.source.registrationKind,
      fetchedAt,
      finalUrl,
      ...(page.generatedAt === undefined ? {} : { providerGeneratedAt: page.generatedAt }),
      ...(page.revision === undefined ? {} : { providerRevision: page.revision }),
    },
    items: page.items.map(item => {
      const { media, repository, ...plainItem } = item
      const normalizedRepository = repository === undefined
        ? undefined
        : normalizeRepositoryIdentity(repository)
      let resolvedMedia: CatalogSnapshot['items'][number]['media']
      if (media !== undefined) {
        try {
          const remoteUrl = new URL(media.icon.url)
          if (remoteUrl.origin !== providerOrigin) {
            throw new Error('standard catalog icons must use the provider response origin')
          }
          const assetRef = context.media.register({
            remoteUrl: remoteUrl.href,
            role: 'plugin-icon',
            ...(media.icon.alt === undefined ? {} : { alt: media.icon.alt }),
            sourceRecordId: context.source.sourceRecordId,
            itemId: item.id,
            allowedHostnames: [remoteUrl.hostname],
          })
          resolvedMedia = {
            icon: {
              assetRef,
              role: 'plugin-icon',
              ...(media.icon.alt === undefined ? {} : { alt: media.icon.alt }),
            },
          }
        } catch {
          // Optional media is isolated from the otherwise valid catalog item.
        }
      }
      return {
        ...plainItem,
        ...(normalizedRepository === undefined ? {} : { repository: normalizedRepository }),
        ...(resolvedMedia === undefined ? {} : { media: resolvedMedia }),
        provenance: {
          sourceRecordId: context.source.sourceRecordId,
          providerId: context.source.providerId,
          itemId: item.id,
        },
      }
    }),
    page: page.page,
  })
}

export const standardHttpAdapter: CatalogAdapter = {
  adapterId: 'market.standard-http-v1',
  async fetch(queryValue, context) {
    const manifestUrl = context.source.manifestUrl
    if (manifestUrl === undefined) throw new Error('standard source has no manifest URL')
    const sourceOrigin = safeHttpsUrl(manifestUrl, 'standard source manifest URL').origin
    const manifest = await resolveSourceManifest(context, manifestUrl, sourceOrigin)
    const query = normalizeCatalogQuery(queryValue)
    const url = serializeCatalogQuery(manifest, query)
    const response = await context.http.getJson(url.href, context.signal, { allowedOrigin: sourceOrigin })
    requireOrigin(response.finalUrl, sourceOrigin, 'standard source provider page final URL')
    const effectiveLimit = manifest.query.supported.includes('limit')
      ? Math.min(query.limit ?? 50, manifest.query.maxLimit)
      : manifest.query.defaultLimit
    const page = parseCatalogProviderPage(response.value, effectiveLimit)
    return snapshotFromStandardPage(page, context, response.finalUrl)
  },
}
