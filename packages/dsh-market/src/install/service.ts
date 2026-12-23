import { randomBytes } from 'node:crypto'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import type { BundleInfo, ChangeResult, InstallBundleOptions, ManagementError, PluginInfo } from '@deepseek-ai/dsh-plugin-manager'
import { gt, prerelease, valid } from 'semver'
import type {
  MarketCatalogCompatibility,
  MarketCatalogMetadata,
  MarketCompatibilityIssue,
  MarketPendingRestart,
  MarketRestartReason,
  MarketInstallableResponse,
  MarketInstallationView,
  MarketOperationApplication,
  MarketSourceView,
} from '../api-types.js'
import type { CatalogHttpClient } from '../contracts/types.js'
import {
  normalizeGitHubInstallSource,
  type CatalogSnapshot,
  type NormalizedGitHubInstallSource,
} from '../contracts/index.js'
import {
  createGitHubPackageVerifier,
  githubPackageTarget,
  type GitHubPackageVerification,
} from './github.js'
import { manualInstallHints } from './manual.js'
import { describeCompatibilityIssue, type MarketCompatibilityCheck } from './compatibility.js'
import {
  readMarketMigration,
  writeMarketMigrationOutcome,
  type MarketMigrationOutcome,
  type MarketMigrationResponse,
} from '../host/migration.js'

const NPM_REGISTRY_ORIGIN = 'https://registry.npmjs.org'
/** Public npm as pnpm compares registries: lower-case host, trailing slash. */
const NPM_REGISTRY = `${NPM_REGISTRY_ORIGIN}/`
const PRIVATE_REGISTRY_KIND = 'tokenscowork'
/** The npm scope the product publishes under, and the only one routed privately. */
const PRIVATE_REGISTRY_SCOPE = '@tokensapi'
/** One package download's budget, in milliseconds; see productNpmrcLines. */
const PNPM_FETCH_TIMEOUT_MS = 600000
const PRODUCT_NPMRC_FILENAME = '.npmrc'
const PRODUCT_NPMRC_MARKER = '# @tokensapi/dsh-market: written for one package operation and removed after it'

/**
 * Remove a product `.npmrc` a killed process left in the profile directory.
 * A file whose first line is not the product marker belongs to the user and is
 * never touched.
 * @param dir - profile directory.
 */
export async function removeProductNpmrc(dir: string): Promise<void> {
  let existing: string
  try { existing = await readFile(join(dir, PRODUCT_NPMRC_FILENAME), 'utf8') }
  catch { return }
  if (!existing.startsWith(PRODUCT_NPMRC_MARKER)) return
  await unlink(join(dir, PRODUCT_NPMRC_FILENAME)).catch(() => {})
}
const PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u
const INSTALL_INTENT_TTL_MS = 5 * 60 * 1000
const CANDIDATE_TTL_MS = 30 * 60 * 1000
const MAX_INTENTS = 256
const MAX_CANDIDATES = 10_000
/** How long a saved selection may keep activating before its pending rows count as a failure. */
const ACTIVATION_GRACE_MS = 5000
const ACTIVATION_POLL_MS = 250
/** TokensCowork: how long one version's compatibility answer is reused, and how soon an unknown one is asked again. */
const COMPATIBILITY_TTL_MS = 30 * 60 * 1000
const COMPATIBILITY_RETRY_MS = 60 * 1000
/** TokensCowork: one registry read for a compatibility answer; it outlives the page request so the next read is cached. */
const COMPATIBILITY_LOOKUP_TIMEOUT_MS = 15000
/** TokensCowork: how long a catalog page waits for compatibility answers before it is sent with what it has. */
const COMPATIBILITY_PAGE_BUDGET_MS = 4000
const BLOCKED_PRODUCT_PACKAGES = new Set([
  'dsh-plugin-desktop',
  'dsh-plugin-desktop-beta',
  'dsh-desktop-next',
  'dsh-community-market',
  '@tokensapi/dsh-market',
])
/** Bundles Desktop ships and manages on the official Plugins page; the Market lists none of them. */
const DESKTOP_BUILT_IN_BUNDLES = new Set([
  ...BLOCKED_PRODUCT_PACKAGES,
  'dshmarket',
  '@agents-anywhere/dsh-bridge-next',
])
/**
 * TokensCowork: the plugins the product ships built in (product.json builtinPackages, without the market itself).
 * These ship with the app. Exclude them from both the Installed inventory and standalone package operations.
 * build/modules/market/product-builtins.test.mjs keeps this list equal to product.json.
 */
export const PRODUCT_BUILTIN_BUNDLES: ReadonlySet<string> = new Set([
  '@tokenscowork/desktop-product',
  'dsh-tokensapi-ui',
  '@tokensapi/dsh-login',
  '@tokens/dsh-model-manager',
  'tokens-dsh-web-search',
  '@tokens/dsh-loop-guard',
  '@tokensapi/dsh-session-log',
])
/** DeepSeek's own packages are official plugins whatever the manager's catalog flags say. */
const OFFICIAL_SCOPE = '@deepseek-ai/'

export interface MarketDesktopProfile {
  readonly name: string
  readonly dir: string
  /** The Harness home the profile lives in; the 0.7.x migration record sits there. */
  readonly home?: string
}

/**
 * The official profile plugin manager operations the Market delegates every
 * package mutation to. The upstream `pluginManager` service satisfies this
 * interface structurally; tests supply an in-memory implementation.
 */
export interface MarketPluginManager {
  listBundles(): Promise<readonly BundleInfo[]>
  /**
   * Only these packages, host-side (TokensCowork's product overlay `market.plugin-manager-named-listing`): a cold full
   * listing computes every official bundle's rows and holds the Host for tens of seconds. Optional so a plugin manager
   * without the overlay still works through the full listing.
   */
  listNamedBundles?(names: readonly string[]): Promise<readonly BundleInfo[]>
  listPlugins(): Promise<readonly PluginInfo[]>
  installBundle(spec: string, options?: InstallBundleOptions): Promise<ChangeResult>
  /** TokensCowork Host only. Stock DSH has just the ordinary manager method. */
  installProductBundle?(spec: string, options?: InstallBundleOptions): Promise<ChangeResult>
  setBundleEnabled(name: string, enabled: boolean): Promise<ChangeResult>
  removeBundle(name: string): Promise<ChangeResult>
}

export interface MarketInstallPreview {
  readonly intent: string
  readonly action: 'install'
  readonly profileName: string
  readonly packageName: string
  readonly version: string
  readonly displayName: string
  readonly expiresAt: string
}

export interface MarketUninstallPreview {
  readonly intent: string
  readonly action: 'uninstall'
  readonly profileName: string
  readonly packageName: string
  readonly version?: string
  readonly displayName: string
  readonly expiresAt: string
}

export interface MarketInstallResult {
  readonly packageName: string
  readonly version: string
  readonly application: MarketOperationApplication
  readonly restartReason?: MarketRestartReason
}

export interface MarketUninstallResult {
  readonly packageName: string
  readonly application: MarketOperationApplication
  readonly restartReason?: MarketRestartReason
}

export interface MarketToggleResult {
  readonly packageName: string
  readonly enabled: boolean
  readonly application: MarketOperationApplication
  readonly restartReason?: MarketRestartReason
}

export type MarketOperationResult =
  | ({ readonly action: 'update' } & MarketInstallResult)
  | ({ readonly action: 'install' } & MarketInstallResult)
  | ({ readonly action: 'uninstall' } & MarketUninstallResult)

export type MarketInstallErrorCode =
  | 'invalid-request'
  | 'not-available'
  | 'conflict'
  | 'intent-expired'
  | 'verification-failed'
  | 'operation-failed'
  | 'operation-timeout'
  | 'persistence-failed'
  | 'incompatible-version'

/** Error whose message is safe to return through the loopback API. */
export class MarketInstallError extends Error {
  constructor(
    readonly code: MarketInstallErrorCode,
    message: string,
    readonly details?: string,
  ) {
    super(message)
    this.name = 'MarketInstallError'
  }
}

interface InstallCandidate {
  readonly key: string
  readonly sourceRecordId: string
  readonly providerId: string
  readonly itemId: string
  readonly displayName: string
  readonly packageName?: string
  readonly packageRegistry?: 'npm' | 'tokenscowork'
  readonly source?: NormalizedGitHubInstallSource
  readonly savedAt: number
}

/**
 * Whether the catalog still offers the same install target. A rescan (the update check, a refresh, another window)
 * re-observes every item as a new object; only a changed package identity or source invalidates a verification.
 */
function sameInstallTarget(current: InstallCandidate | undefined, verified: InstallCandidate): boolean {
  return current !== undefined
    && current.sourceRecordId === verified.sourceRecordId
    && current.providerId === verified.providerId
    && current.itemId === verified.itemId
    && current.packageName === verified.packageName
    && current.packageRegistry === verified.packageRegistry
    && JSON.stringify(current.source) === JSON.stringify(verified.source)
}

interface InstallIntent {
  readonly kind: 'install'
  readonly candidate: InstallCandidate
  readonly verification: MarketPackageVerification
  readonly profile: MarketDesktopProfile
  readonly expiresAt: number
}

interface UninstallIntent {
  readonly kind: 'uninstall'
  readonly packageName: string
  readonly displayName: string
  readonly profile: MarketDesktopProfile
  readonly expiresAt: number
}

/** Which Registry an update reads, and the catalog version hint that saved a lookup. */
export interface UpdateTarget {
  readonly packageRegistry: 'npm' | 'tokenscowork'
  readonly itemId: string
  readonly latestVersion?: string
}

/** Re-authorize one update against a freshly read catalog, and answer with what it offers. */
export type UpdateAuthorization = (signal: AbortSignal) => Promise<UpdateTarget | undefined>

interface UpdateIntent {
  readonly kind: 'update'
  readonly packageName: string
  readonly packageRegistry: 'npm' | 'tokenscowork'
  readonly itemId?: string
  readonly version: string
  readonly updateFrom: string
  /** Selection read before the removal and restored by the reinstall. */
  readonly enabled: boolean
  readonly profile: MarketDesktopProfile
  readonly expiresAt: number
  readonly authorize: UpdateAuthorization
}

type MarketIntent = InstallIntent | UninstallIntent | UpdateIntent

export interface MarketNpmPackageVerifier {
  verify(
    candidate: Pick<InstallCandidate, 'packageName' | 'packageRegistry'> & { readonly itemId?: string },
    signal: AbortSignal,
  ): Promise<MarketNpmPackageVerification>
}

export interface MarketNpmPackageVerification {
  readonly version: string
  /** TokensCowork: the registry manifest of `version`, which the Host's compatibility check reads. */
  readonly manifest?: Readonly<Record<string, unknown>>
}

export interface MarketPackageVerification extends MarketNpmPackageVerification {
  readonly packageName?: string
  readonly source?: NormalizedGitHubInstallSource
}

export interface MarketInstallCandidateInput {
  readonly packageName?: string
  readonly packageRegistry?: 'npm' | 'tokenscowork'
  readonly itemId?: string
  readonly source?: NormalizedGitHubInstallSource
}

export interface MarketPackageVerifier {
  verify(candidate: MarketInstallCandidateInput, signal: AbortSignal): Promise<MarketPackageVerification>
}

export interface MarketInstallServiceOptions {
  readonly now?: () => number
  readonly intentTtlMs?: number
  readonly candidateTtlMs?: number
  readonly maxIntents?: number
  readonly maxCandidates?: number
  /** How long a saved selection may keep activating before its pending rows count as a failure. */
  readonly activationGraceMs?: number
  /** How often the activation of a saved selection is re-read during the grace period. */
  readonly activationPollMs?: number
  /** Receives bounded package-manager failures for the Desktop persistent log. */
  readonly logFailure?: (message: string) => void
  /** Product overlay: origin of the private Registry proxy; absent disables it. */
  readonly registryOrigin?: string
  /** Product overlay: short-lived customer API Key used only for the private Registry proxy. */
  readonly registryToken?: () => Promise<string | undefined>
  /** TokensCowork: the Host's own compatibility rule; absent, every target counts as unknown and the installation decides. */
  readonly checkCompatibility?: MarketCompatibilityCheck
  /** TokensCowork: how long a catalog page waits for compatibility answers. */
  readonly compatibilityPageBudgetMs?: number
}

/** TokensCowork: one registry package a compatibility answer is about. */
interface CompatibilityTarget {
  readonly packageName: string
  readonly packageRegistry: 'npm' | 'tokenscowork'
  readonly itemId?: string
  /** The catalog's version hint; a new one asks again. */
  readonly latestVersion?: string
}

/** `null`: compatible; `undefined`: not known. */
type CompatibilityAnswer = MarketCompatibilityIssue | null | undefined

/**
 * Product overlay: one log line for a failed update check. Only the error's
 * name and message are kept, without URL credentials, query strings or
 * token-shaped values, so no API Key or signed URL reaches the log.
 */
export function describeUpdateCheckFailure(subject: string, phase: 'catalog scan' | 'version check' | 'compatibility check', cause: unknown): string {
  const name = cause instanceof Error ? cause.name : typeof cause
  const message = (cause instanceof Error ? cause.message : String(cause))
    .replace(/\s+/g, ' ')
    .replace(/\b([a-z][a-z\d+.-]*:\/\/)[^\s/@]*@/gi, '$1')
    .replace(/(\b[a-z][a-z\d+.-]*:\/\/[^\s?#]*)[?#]\S*/gi, '$1')
    .replace(/\b(bearer|basic)\s+\S+/gi, '$1 ****')
    .replace(/(auth_?token|token|api[_-]?key|authorization|password)(\s*[=:]\s*)\S+/gi, '$1$2****')
    .replace(/\bsk-[\w-]{8,}/g, 'sk-****')
  const bounded = message.length > 300 ? message.slice(0, 300) + '…' : message
  return '@tokensapi/dsh-market: update check failed for ' + subject + ' (' + phase + '): ' + name + ': ' + bounded
}

function stableExactVersion(value: unknown): value is string {
  return typeof value === 'string'
    && valid(value, { loose: false }) === value
    && prerelease(value, { loose: false }) === null
}

function safePackageName(value: unknown): value is string {
  return typeof value === 'string' && PACKAGE_NAME_PATTERN.test(value)
}

function marketManagedPackage(value: string): boolean {
  return !BLOCKED_PRODUCT_PACKAGES.has(value) && !PRODUCT_BUILTIN_BUNDLES.has(value)
}

function communityPackage(name: string): boolean {
  return !name.startsWith(OFFICIAL_SCOPE) && !DESKTOP_BUILT_IN_BUNDLES.has(name) && !PRODUCT_BUILTIN_BUNDLES.has(name)
}

/** Local eligibility only. An authorized catalog entry is still required before looking up a version. */
export function canCheckUpdate(item: MarketInstallationView): item is MarketInstallationView & { readonly version: string } {
  return item.installed && item.removable && stableExactVersion(item.version)
    && safePackageName(item.packageName) && communityPackage(item.packageName)
}

function candidateKey(sourceRecordId: string, itemId: string): string {
  return `${sourceRecordId}\0${itemId}`
}

function opaqueToken(): string {
  return randomBytes(32).toString('base64url')
}

function safeBundlePatch(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512 || value.includes('\0')) return false
  const path = value.startsWith('./') ? value.slice(2) : value
  return path.length > 0
    && !path.startsWith('/')
    && !path.includes('\\')
    && path.split('/').every(segment => segment.length > 0 && segment !== '.' && segment !== '..' && !segment.includes(':'))
}

/** Resolve public npm or the product private Registry and confirm the minimum DSH package shape. */
export function createNpmRegistryVerifier(http: CatalogHttpClient, options: { privateRegistryOrigin?: string } = {}): MarketNpmPackageVerifier {
  return {
    async verify(candidate, signal) {
      if (!safePackageName(candidate.packageName) || !marketManagedPackage(candidate.packageName)) {
        throw new MarketInstallError('verification-failed', 'The plugin package target is invalid.')
      }
      const isPrivate = candidate.packageRegistry === PRIVATE_REGISTRY_KIND
      const origin = isPrivate ? options.privateRegistryOrigin : NPM_REGISTRY_ORIGIN
      if (origin === undefined || (isPrivate && !candidate.itemId)) {
        throw new MarketInstallError('verification-failed', 'The private Registry is not configured for this Desktop build.')
      }
      const url = isPrivate
        ? `${origin}/registry/${encodeURIComponent(candidate.itemId ?? '')}/${encodeURIComponent(candidate.packageName)}`
        : `${NPM_REGISTRY_ORIGIN}/${encodeURIComponent(candidate.packageName)}/latest`
      let response
      try { response = await http.getJson(url, signal, { allowedOrigin: origin }) }
      catch { throw new MarketInstallError('verification-failed', isPrivate ? 'The private Registry package could not be verified.' : 'The plugin package could not be verified with npm.') }
      let finalOrigin
      try { finalOrigin = new URL(response.finalUrl).origin }
      catch { throw new MarketInstallError('verification-failed', 'The Registry verification response was invalid.') }
      if (finalOrigin !== origin || response.value === null || typeof response.value !== 'object' || Array.isArray(response.value)) {
        throw new MarketInstallError('verification-failed', 'The Registry verification response was invalid.')
      }
      const document = response.value as Record<string, unknown>
      let manifest = document
      if (isPrivate) {
        const tags = document['dist-tags']
        const versions = document.versions
        const latest = tags !== null && typeof tags === 'object' && !Array.isArray(tags) ? (tags as Record<string, unknown>).latest : undefined
        const versionDocument = versions !== null && typeof versions === 'object' && !Array.isArray(versions) && typeof latest === 'string' ? (versions as Record<string, unknown>)[latest] : undefined
        if (versionDocument === null || typeof versionDocument !== 'object' || Array.isArray(versionDocument)) {
          throw new MarketInstallError('verification-failed', 'The private Registry did not return a latest package.')
        }
        manifest = versionDocument as Record<string, unknown>
      }
      if (manifest.name !== candidate.packageName || !stableExactVersion(manifest.version)) {
        throw new MarketInstallError('verification-failed', 'The Registry package identity did not match the catalog.')
      }
      const dsh = manifest.dsh
      const bundle = dsh !== null && typeof dsh === 'object' && !Array.isArray(dsh) ? (dsh as Record<string, unknown>).bundle : undefined
      const patch = bundle !== null && typeof bundle === 'object' && !Array.isArray(bundle) ? (bundle as Record<string, unknown>).patch : undefined
      if (!safeBundlePatch(patch)) throw new MarketInstallError('verification-failed', 'The package does not declare a valid DSH bundle.')
      return { version: manifest.version as string, manifest }
    },
  }
}

/** Combine the stable npm verifier and the pinned GitHub manifest verifier. */
export function createMarketPackageVerifier(
  http: CatalogHttpClient,
  options: { privateRegistryOrigin?: string } = {},
): MarketPackageVerifier {
  const npm = createNpmRegistryVerifier(http, options)
  return {
    async verify(candidate, signal) {
      if (candidate.source !== undefined) {
        try {
          const verification: GitHubPackageVerification = await createGitHubPackageVerifier(http)
            .verify(candidate.source, signal)
          return verification
        } catch (cause) {
          signal.throwIfAborted()
          throw new MarketInstallError(
            'verification-failed',
            cause instanceof Error ? cause.message : 'The GitHub package could not be verified.',
          )
        }
      }
      if (candidate.packageName === undefined) {
        throw new MarketInstallError('verification-failed', 'The plugin install source is incomplete.')
      }
      return await npm.verify(candidate, signal)
    },
  }
}

/** Whether the official manager already holds the package: declared, selected, or shipped by the installation. */
function bundleKnown(bundle: BundleInfo): boolean {
  return bundle.installed || bundle.enabled || bundle.availability === 'installation'
}

/**
 * Whether the Installed view lists a bundle: a community plugin the profile
 * declares or selects. Official bundles, bundles the installation ships,
 * DeepSeek's own scope, and Desktop's built-in bundles are managed on the
 * official Plugins page and stay out of the Market; absent on-demand catalog
 * entries and unselected shipped bundles are not part of the profile at all.
 */
function marketListedBundle(bundle: BundleInfo): boolean {
  return !bundle.official
    && bundle.availability !== 'installation'
    && communityPackage(bundle.name)
    && (bundle.installed || bundle.enabled)
}

/**
 * Project one official bundle onto the Installed view, or nothing for a bundle
 * the Market does not list. Actions follow the manager's flags: a bundle it
 * protects is read-only, and a bundle it cannot read can be switched off but not on.
 */
export function marketInstallationView(bundle: BundleInfo): MarketInstallationView | undefined {
  if (!marketListedBundle(bundle)) return undefined
  const editable = bundle.readOnlyReason === undefined
  return {
    kind: 'profile',
    packageName: bundle.name,
    ...(bundle.version === undefined ? {} : { version: bundle.version }),
    enabled: bundle.enabled,
    installed: bundle.installed,
    // A bundle the Host cannot read can still be switched off, never on.
    toggleable: editable && (bundle.enabled || bundle.error === undefined),
    removable: editable && bundle.removable,
    ...(bundle.error === undefined ? {} : { error: bundle.error.code }),
  }
}

/** A safe sentence for the management refusal codes the official manager reports. */
function managementMessage(error: ManagementError | undefined): string | undefined {
  switch (error?.code) {
    case undefined: return undefined
    case 'incompatible-version': {
      const named = (error.incompatible ?? []).map(plugin => `${plugin.name}@${plugin.version}`).join(', ')
      return `The plugin is not compatible with the running DSH version${named === '' ? '' : ` (${named})`}.`
    }
    case 'already-installed': return 'This plugin is already managed by the active profile.'
    case 'not-bundle': return 'The package does not declare a DSH plugin bundle.'
    case 'ambiguous-install': return 'The package manager changed more than one dependency, so the installed plugin could not be identified.'
    case 'not-removable': return 'This plugin cannot be removed by the plugin manager.'
    case 'stop-profile': return 'This plugin started the current process. Stop DSH before removing it.'
    case 'bundle-in-use': return 'This plugin is still running and could not be unloaded.'
    case 'management-required': return 'This plugin is part of the plugin management components and cannot be changed here.'
    case 'unaddressable':
    case 'unknown-plugin': return 'The plugin manager could not address this plugin.'
    case 'invalid-spec': return 'The plugin manager rejected the install target.'
    case 'stale-approval': return 'The build-script approval is no longer current.'
    case 'operation-error': return undefined
    default: return undefined
  }
}

/** Host-owned package workflow over the official plugin manager. No provider command or Renderer package spec crosses this boundary. */
export class MarketInstallService {
  private readonly candidates = new Map<string, InstallCandidate>()
  private readonly intents = new Map<string, MarketIntent>()
  /** Product overlay: packages whose last completed change waits for a restart, with the manager's reason. */
  private readonly pendingRestarts = new Map<string, MarketRestartReason | undefined>()
  private readonly now: () => number
  private readonly intentTtlMs: number
  private readonly candidateTtlMs: number
  private readonly maxIntents: number
  private readonly maxCandidates: number
  private readonly activationGraceMs: number
  private readonly activationPollMs: number
  private readonly logFailure: ((message: string) => void) | undefined
  private readonly updateRegistry = new Map<string, { readonly packageRegistry: 'npm' | 'tokenscowork'; readonly itemId: string }>()
  private readonly registryOrigin: string | undefined
  private readonly registryToken: (() => Promise<string | undefined>) | undefined
  private readonly checkCompatibility: MarketCompatibilityCheck | undefined
  private readonly compatibilityPageBudgetMs: number
  private readonly compatibility = new Map<string, { expiresAt: number; readonly answer: Promise<CompatibilityAnswer> }>()
  private readonly generation = new AbortController()
  private operationActive = false
  private closed = false

  constructor(
    private readonly currentProfile: () => MarketDesktopProfile,
    private readonly manager: MarketPluginManager,
    private readonly verifier: MarketPackageVerifier,
    options: MarketInstallServiceOptions = {},
  ) {
    this.now = options.now ?? Date.now
    this.intentTtlMs = options.intentTtlMs ?? INSTALL_INTENT_TTL_MS
    this.candidateTtlMs = options.candidateTtlMs ?? CANDIDATE_TTL_MS
    this.maxIntents = options.maxIntents ?? MAX_INTENTS
    this.maxCandidates = options.maxCandidates ?? MAX_CANDIDATES
    this.activationGraceMs = options.activationGraceMs ?? ACTIVATION_GRACE_MS
    this.activationPollMs = options.activationPollMs ?? ACTIVATION_POLL_MS
    this.logFailure = options.logFailure
    this.registryOrigin = options.registryOrigin
    this.registryToken = options.registryToken
    this.checkCompatibility = options.checkCompatibility
    this.compatibilityPageBudgetMs = options.compatibilityPageBudgetMs ?? COMPATIBILITY_PAGE_BUDGET_MS
    for (const [label, value] of [
      ['intent TTL', this.intentTtlMs],
      ['candidate TTL', this.candidateTtlMs],
      ['intent limit', this.maxIntents],
      ['candidate limit', this.maxCandidates],
      ['activation grace', this.activationGraceMs],
      ['activation poll interval', this.activationPollMs],
    ] as const) {
      if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`invalid market install ${label}`)
    }
    // A product .npmrc a killed process left behind is cleared before the first operation.
    try { void removeProductNpmrc(this.profile().dir).catch(() => {}) } catch {}
  }

  observeCatalog(snapshot: CatalogSnapshot): void {
    if (this.closed) return
    this.purge()
    for (const item of snapshot.items) {
      const key = candidateKey(snapshot.source.sourceRecordId, item.id)
      this.candidates.delete(key)
      let source: NormalizedGitHubInstallSource | undefined
      if (item.installSource !== undefined) {
        try { source = normalizeGitHubInstallSource(item.repository, item.installSource) }
        catch { continue }
      }
      const packageName = source === undefined && (item.package?.registry === 'npm' || item.package?.registry === 'tokenscowork') && safePackageName(item.package.name)
        ? item.package.name
        : undefined
      if (
        item.provenance.sourceRecordId !== snapshot.source.sourceRecordId
        || item.provenance.providerId !== snapshot.source.providerId
        || item.provenance.itemId !== item.id
        || (packageName === undefined && source === undefined)
        || (packageName !== undefined && !marketManagedPackage(packageName))
        || (packageName !== undefined && item.package?.registry !== 'npm' && item.package?.registry !== PRIVATE_REGISTRY_KIND)
      ) {
        continue
      }
      const candidate: InstallCandidate = {
        key,
        sourceRecordId: snapshot.source.sourceRecordId,
        providerId: snapshot.source.providerId,
        itemId: item.id,
        displayName: item.displayName,
        ...(packageName === undefined ? {} : { packageName }),
        ...(packageName === undefined ? {} : { packageRegistry: item.package?.registry ?? 'npm' }),
        ...(source === undefined ? {} : { source }),
        savedAt: this.now(),
      }
      this.candidates.set(key, candidate)
      this.trim(this.candidates, this.maxCandidates)
    }
  }

  invalidateSource(sourceRecordId: string): void {
    for (const [key, candidate] of this.candidates) {
      if (candidate.sourceRecordId === sourceRecordId) {
        this.candidates.delete(key)
      }
    }
    for (const [token, intent] of this.intents) {
      if (intent.kind === 'install' && intent.candidate.sourceRecordId === sourceRecordId) this.intents.delete(token)
    }
  }

  listInstallablePage(
    source: MarketSourceView,
    snapshot: CatalogSnapshot,
    categories: readonly string[],
    signal: AbortSignal,
    metadata?: MarketCatalogMetadata,
  ): MarketInstallableResponse {
    const operationSignal = this.operationSignal(signal)
    operationSignal.throwIfAborted()
    this.purge()
    this.observeCatalog(snapshot)
    const items = snapshot.items.filter(item => {
      const candidate = this.candidates.get(candidateKey(source.sourceRecordId, item.id))
      return candidate !== undefined
        && candidate.providerId === item.provenance.providerId
    })
    operationSignal.throwIfAborted()
    return {
      source,
      items,
      categories,
      manualInstall: manualInstallHints(items),
      ...(snapshot.page.nextCursor === undefined ? {} : { nextCursor: snapshot.page.nextCursor }),
      ...(metadata === undefined ? {} : { metadata }),
      fetchedAt: new Date(this.now()).toISOString(),
    }
  }

  /**
   * The 0.7.x plugins this profile lacks, and whether the person already answered the reinstall prompt.
   * A profile outside a Harness home (no migration record) reports nothing.
   *
   * Every page load asks this. The profile listing it needs is costly on DSH 0.2.3: the first one after a Host start
   * resolves each bundle's metadata synchronously and holds the Host's event loop for 10 s or more, stalling every
   * other request on the page. So the record is read first, and the profile is listed only while the record still
   * has plugins to offer and the person has not answered.
   */
  async readMigration(signal: AbortSignal): Promise<MarketMigrationResponse> {
    const home = this.migrationHome()
    if (home === undefined) return { packages: [], handled: false }
    const operationSignal = this.operationSignal(signal)
    const recorded = await readMarketMigration(home, new Set())
    operationSignal.throwIfAborted()
    if (recorded.handled) return { packages: [], handled: true }
    if (recorded.packages.length === 0) return recorded
    // Only the recorded 0.7.x packages matter here (T0138: a full listing is the slow part of a cold Host).
    const bundles = await this.listBundles(recorded.packages.map(item => item.packageName))
    operationSignal.throwIfAborted()
    // Shipped bundles count as present: a 0.7.x plugin that 0.8 now ships is not reinstalled into the profile.
    const present = new Set(bundles.filter(bundle => bundle.installed || bundle.availability === 'installation').map(bundle => bundle.name))
    return await readMarketMigration(home, present)
  }

  /** Remember the person's answer to the reinstall prompt. */
  async settleMigration(outcome: MarketMigrationOutcome): Promise<void> {
    const home = this.migrationHome()
    if (home === undefined) throw new MarketInstallError('not-available', 'This profile has no Harness home to record the answer in.')
    await writeMarketMigrationOutcome(home, outcome)
  }

  private migrationHome(): string | undefined {
    const home = this.currentProfile().home
    return home !== undefined && isAbsolute(home) && !home.includes('\0') ? resolve(home) : undefined
  }

  /** Read the active profile's bundles as the official manager reports them. */
  async listInstallations(signal: AbortSignal): Promise<readonly MarketInstallationView[]> {
    const operationSignal = this.operationSignal(signal)
    const bundles = await this.listBundles(await this.marketBundleNames())
    operationSignal.throwIfAborted()
    return bundles.flatMap(bundle => {
      const view = marketInstallationView(bundle)
      return view === undefined ? [] : [view]
    })
  }

  async previewInstall(
    sourceRecordId: string,
    itemId: string,
    signal: AbortSignal,
  ): Promise<MarketInstallPreview> {
    const operationSignal = this.operationSignal(signal)
    operationSignal.throwIfAborted()
    this.purge()
    const key = candidateKey(sourceRecordId, itemId)
    const candidate = this.candidates.get(key)
    if (candidate === undefined) {
      throw new MarketInstallError('not-available', 'This catalog item has no verified install target. Refresh the active source and try again.')
    }
    const profile = this.profile()
    if (candidate.packageName !== undefined) await this.assertNotInstalled(candidate.packageName)
    let verification: MarketPackageVerification
    try { verification = await this.verifier.verify({ ...candidate, itemId: candidate.itemId, ...(candidate.packageRegistry === undefined ? {} : { packageRegistry: candidate.packageRegistry }) }, operationSignal) }
    catch (cause) {
      operationSignal.throwIfAborted()
      throw cause
    }
    operationSignal.throwIfAborted()
    this.assertOpen()
    if (!sameInstallTarget(this.candidates.get(key), candidate)) {
      throw new MarketInstallError('not-available', 'The catalog source changed during verification. Refresh it and try again.')
    }
    await this.assertCompatible(verification.packageName ?? candidate.packageName ?? candidate.displayName, verification, profile)
    operationSignal.throwIfAborted()
    const token = this.issueIntent({
      kind: 'install',
      candidate,
      verification,
      profile,
      expiresAt: this.now() + this.intentTtlMs,
    })
    const packageName = verification.packageName ?? candidate.packageName
    if (packageName === undefined || !safePackageName(packageName)) {
      throw new MarketInstallError('verification-failed', 'The verified package name is invalid.')
    }
    await this.assertNotInstalled(packageName)
    return {
      intent: token,
      action: 'install',
      profileName: profile.name,
      packageName,
      version: verification.version,
      displayName: candidate.displayName,
      expiresAt: new Date(this.now() + this.intentTtlMs).toISOString(),
    }
  }

  async executeInstall(token: string, signal: AbortSignal): Promise<MarketInstallResult> {
    return await this.runExclusive(async () => {
      const operationSignal = this.operationSignal(signal)
      const intent = this.consumeIntent(token, 'install')
      this.sameProfile(intent.profile)
      const candidate = intent.candidate
      if (!sameInstallTarget(this.candidates.get(candidate.key), candidate)) {
        throw new MarketInstallError('not-available', 'The verified catalog item is no longer available.')
      }
      const verification = intent.verification
      const packageName = verification.packageName ?? candidate.packageName
      if (packageName === undefined || !safePackageName(packageName)) {
        throw new MarketInstallError('verification-failed', 'The verified package name is invalid.')
      }
      await this.assertNotInstalled(packageName)
      if (!sameInstallTarget(this.candidates.get(candidate.key), candidate)) {
        throw new MarketInstallError('not-available', 'The catalog source changed before installation.')
      }
      operationSignal.throwIfAborted()
      const target = candidate.source === undefined
        ? `${packageName}@${verification.version}`
        : githubPackageTarget(candidate.source)
      // The official manager validates the bundle, restores the profile files on
      // failure, selects the bundle, and applies it live where HMR is mounted. A
      // bundle it installed and selected but judged before its rows activated is
      // given the same activation grace as a toggle.
      const result = await this.runChange(
        () => this.installVerified(target, true),
        'The plugin could not be installed.',
        failed => failed.bundle === undefined ? Promise.resolve(false) : this.awaitActivation(failed.bundle, true, failed, operationSignal),
      )
      const installed = result.bundle ?? packageName
      if (installed !== packageName) {
        throw this.packageManagerError(
          'The package manager installed a different package than the verified target.',
          `expected ${packageName}, installed ${installed}`,
        )
      }
      return { packageName, version: result.version ?? verification.version, application: result.application, ...this.restartFacts(packageName, result) }
    })
  }

  /**
   * The one bundle shape an update applies to: a community package the
   * official manager reports as installed with a readable stable version and
   * allows this surface to remove, because the removal is an update's first
   * step.
   * @throws {MarketInstallError} when the bundle cannot be updated from here.
   */
  private updatableBundle(
    installations: readonly MarketInstallationView[],
    packageName: string,
  ): MarketInstallationView & { readonly version: string } {
    if (!safePackageName(packageName) || !marketManagedPackage(packageName)) {
      throw new MarketInstallError('not-available', 'This package cannot be updated separately.')
    }
    const view = installations.find(item => item.packageName === packageName)
    if (view === undefined || !view.installed || !view.removable) {
      throw new MarketInstallError('not-available', 'This plugin can no longer be updated here. Refresh the installed list.')
    }
    const version = view.version
    if (!stableExactVersion(version)) {
      throw new MarketInstallError('not-available', 'The installed plugin version could not be verified.')
    }
    return { ...view, version }
  }

  /**
   * Annotate the Host inventory with what the authorized catalog offers.
   * A plugin the catalog does not list is never updated from here, so it
   * reports `unavailable` rather than a version.
   */
  async checkUpdates(
    installations: readonly MarketInstallationView[],
    allowedPackages: ReadonlySet<string> | ReadonlyMap<string, UpdateTarget>,
    signal: AbortSignal,
  ): Promise<readonly MarketInstallationView[]> {
    const profile = this.profile()
    const operationSignal = this.operationSignal(signal)
    // Bounded concurrency avoids one registry request per plugin flooding the network.
    const result: MarketInstallationView[] = []
    if (allowedPackages instanceof Map) {
      this.updateRegistry.clear()
      for (const [name, target] of allowedPackages) this.updateRegistry.set(name, target)
    }
    for (let offset = 0; offset < installations.length; offset += 4) {
      operationSignal.throwIfAborted()
      result.push(...await Promise.all(installations.slice(offset, offset + 4).map(async item => {
        if (!canCheckUpdate(item)) return item
        const target = allowedPackages instanceof Map ? allowedPackages.get(item.packageName) : undefined
        if (target === undefined && !allowedPackages.has(item.packageName)) return { ...item, updateStatus: 'unavailable' as const }
        try {
          const latest = target?.latestVersion !== undefined && stableExactVersion(target.latestVersion)
            ? { version: target.latestVersion }
            : await this.verifier.verify({ packageName: item.packageName, ...(target ?? {}) }, operationSignal)
          if (!stableExactVersion(latest.version)) throw new Error('invalid latest')
          if (!gt(latest.version, item.version)) return { ...item, updateVersion: latest.version, updateStatus: 'current' as const }
          // A newer version this Host refuses is not offered as an update; unknown stays available, the update re-checks.
          const issue = await this.lookupCompatibility({ packageName: item.packageName, packageRegistry: target?.packageRegistry ?? 'npm',
            ...(target?.itemId === undefined ? {} : { itemId: target.itemId }), latestVersion: latest.version }, profile)
          return issue === null || issue === undefined
            ? { ...item, updateVersion: latest.version, updateStatus: 'available' as const }
            : { ...item, updateVersion: latest.version, updateStatus: 'incompatible' as const, updateIncompatible: issue }
        } catch (cause) {
          // The badge degrades to "check failed"; the reason goes to the Desktop log.
          try { this.logFailure?.(describeUpdateCheckFailure(item.packageName, 'version check', cause)) } catch {}
          return { ...item, updateStatus: 'failed' as const }
        }
      })))
    }
    operationSignal.throwIfAborted()
    this.sameProfile(profile)
    return result
  }

  async previewUpdate(packageName: string, signal: AbortSignal, authorize: UpdateAuthorization) {
    const operationSignal = this.operationSignal(signal)
    const profile = this.profile()
    const authorized = await authorize(operationSignal)
    const current = this.updatableBundle(await this.listInstallations(operationSignal), packageName)
    const updateTarget = authorized ?? this.updateRegistry.get(packageName)
    const verified = await this.verifier.verify({ packageName, ...(updateTarget ?? {}) }, operationSignal)
    if (!stableExactVersion(verified.version) || !gt(verified.version, current.version)) {
      throw new MarketInstallError('conflict', 'No newer stable version is available. Refresh the installed list.')
    }
    // An update removes the installed version first, so a target the Host refuses must stop here.
    await this.assertCompatible(packageName, verified, profile)
    this.sameProfile(profile)
    operationSignal.throwIfAborted()
    const expiresAt = this.now() + this.intentTtlMs
    const intent = this.issueIntent({ kind: 'update', packageName, packageRegistry: updateTarget?.packageRegistry ?? 'npm',
      ...(updateTarget?.itemId === undefined ? {} : { itemId: updateTarget.itemId }), profile, version: verified.version,
      updateFrom: current.version, enabled: current.enabled, expiresAt, authorize })
    return { intent, action: 'update' as const, packageName, displayName: packageName,
      profileName: profile.name, version: verified.version, updateFrom: current.version,
      expiresAt: new Date(expiresAt).toISOString() }
  }

  async executeUpdate(token: string, signal: AbortSignal): Promise<MarketInstallResult> {
    return await this.runExclusive(async () => {
      const operationSignal = this.operationSignal(signal)
      const intent = this.consumeIntent(token, 'update')
      this.sameProfile(intent.profile)
      await intent.authorize(operationSignal)
      const current = this.updatableBundle(await this.listInstallations(operationSignal), intent.packageName)
      if (current.version !== intent.updateFrom) {
        throw new MarketInstallError('conflict', 'The installed plugin changed after preview. Check for updates again.')
      }
      operationSignal.throwIfAborted()
      // Two steps, like the official Plugins page: the manager has no in-place
      // upgrade, so the installed package is removed and the new version is
      // installed over it. The plugin's own configuration lives in the profile
      // patch, which neither step rewrites; the selection comes from the preview.
      // The pair is not atomic: a removal that fails changes nothing, while an
      // installation that fails leaves the plugin removed, and its message says so.
      await this.runChange(
        () => this.withProductNpmrc(() => this.manager.removeBundle(intent.packageName)),
        'The plugin could not be removed, so the update did not start and nothing changed.',
      )
      const result = await this.runChange(
        () => this.installVerified(`${intent.packageName}@${intent.version}`, intent.enabled),
        'The previous version was removed, but the new one could not be installed. Install the plugin again from the plugin market.',
        failed => failed.bundle === undefined
          ? Promise.resolve(false)
          : this.awaitActivation(failed.bundle, intent.enabled, failed, operationSignal),
      )
      const installed = result.bundle ?? intent.packageName
      if (installed !== intent.packageName) {
        throw this.packageManagerError(
          'The package manager installed a different package than the update target.',
          `expected ${intent.packageName}, installed ${installed}`,
        )
      }
      return { packageName: intent.packageName, version: result.version ?? intent.version, application: result.application, ...this.restartFacts(intent.packageName, result) }
    })
  }

  async executePreview(token: string, signal: AbortSignal): Promise<MarketOperationResult> {
    this.assertOpen()
    this.purge()
    const intent = this.intents.get(token)
    if (intent === undefined) {
      throw new MarketInstallError('intent-expired', 'The confirmation expired or was already used. Preview the operation again.')
    }
    if (intent.kind === 'update') return { action: 'update', ...await this.executeUpdate(token, signal) }
    const result: MarketOperationResult = intent.kind === 'install'
      ? { action: 'install', ...await this.executeInstall(token, signal) }
      : { action: 'uninstall', ...await this.executeUninstall(token, signal) }
    return result
  }

  async previewUninstallPackage(packageName: string, signal: AbortSignal): Promise<MarketUninstallPreview> {
    const operationSignal = this.operationSignal(signal)
    operationSignal.throwIfAborted()
    const profile = this.profile()
    const bundle = await this.removableBundle(packageName)
    operationSignal.throwIfAborted()
    const expiresAt = this.now() + this.intentTtlMs
    const token = this.issueIntent({
      kind: 'uninstall',
      packageName,
      displayName: packageName,
      profile,
      expiresAt,
    })
    return {
      intent: token,
      action: 'uninstall',
      profileName: profile.name,
      packageName,
      ...(bundle.version === undefined ? {} : { version: bundle.version }),
      displayName: packageName,
      expiresAt: new Date(expiresAt).toISOString(),
    }
  }

  async executeUninstall(token: string, signal: AbortSignal): Promise<MarketUninstallResult> {
    return await this.runExclusive(async () => {
      const operationSignal = this.operationSignal(signal)
      const intent = this.consumeIntent(token, 'uninstall')
      this.sameProfile(intent.profile)
      await this.removableBundle(intent.packageName)
      operationSignal.throwIfAborted()
      // The official manager deselects and unloads the bundle before pnpm removes it.
      const result = await this.runChange(
        () => this.withProductNpmrc(() => this.manager.removeBundle(intent.packageName)),
        'The plugin could not be removed.',
      )
      return { packageName: intent.packageName, application: result.application, ...this.restartFacts(intent.packageName, result) }
    })
  }

  /** Select or deselect one profile bundle's layer through the official manager, keeping its dependency installed. */
  async setEnabled(packageName: string, enabled: boolean, signal: AbortSignal): Promise<MarketToggleResult> {
    return await this.runExclusive(async () => {
      const operationSignal = this.operationSignal(signal)
      if (!safePackageName(packageName) || !marketManagedPackage(packageName)) {
        throw new MarketInstallError('invalid-request', 'The Profile plugin package name is invalid.')
      }
      const view = (await this.listInstallations(operationSignal)).find(item => item.packageName === packageName)
      if (view === undefined || !view.toggleable) {
        throw new MarketInstallError('not-available', 'This plugin can no longer be enabled or disabled here. Refresh and try again.')
      }
      operationSignal.throwIfAborted()
      const result = await this.runChange(
        () => this.manager.setBundleEnabled(packageName, enabled),
        enabled ? 'The plugin could not be enabled.' : 'The plugin could not be disabled.',
        failed => this.awaitActivation(packageName, enabled, failed, operationSignal),
      )
      return { packageName, enabled, application: result.application, ...this.restartFacts(packageName, result) }
    })
  }

  /**
   * TokensCowork: the items of one catalog page whose install target the Host refuses. Each answer comes from the
   * same Registry read the install verification makes and the Host's own compatibility check; answers are cached,
   * and the page waits at most the page budget, so a slow Registry leaves an item unknown (installable as before)
   * rather than holding the page. An unreadable answer is never reported as incompatible.
   */
  async catalogIncompatibility(snapshot: CatalogSnapshot, signal: AbortSignal): Promise<MarketCatalogCompatibility> {
    if (this.checkCompatibility === undefined || this.closed) return {}
    const operationSignal = this.operationSignal(signal)
    const profile = this.profile()
    const found: Record<string, MarketCompatibilityIssue> = {}
    const lookups = snapshot.items.flatMap(item => {
      const registry = item.package?.registry
      const packageName = item.package?.name
      if (item.installSource !== undefined || (registry !== 'npm' && registry !== PRIVATE_REGISTRY_KIND)
        || !safePackageName(packageName) || !marketManagedPackage(packageName)) return []
      return [this.lookupCompatibility({ packageName, packageRegistry: registry, itemId: item.id,
        ...(item.latestVersion === undefined ? {} : { latestVersion: item.latestVersion }) }, profile)
        .then(issue => { if (issue !== null && issue !== undefined) found[item.id] = issue })]
    })
    if (lookups.length === 0) return {}
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      Promise.all(lookups),
      new Promise<void>(resolve => { timer = setTimeout(resolve, this.compatibilityPageBudgetMs) }),
      new Promise<void>(resolve => operationSignal.addEventListener('abort', () => resolve(), { once: true })),
    ])
    clearTimeout(timer)
    operationSignal.throwIfAborted()
    return { ...found }
  }

  /** TokensCowork: refuse a verified target the Host would refuse; an unknown answer lets the installation decide. */
  private async assertCompatible(packageName: string, verification: MarketNpmPackageVerification, profile: MarketDesktopProfile): Promise<void> {
    if (this.checkCompatibility === undefined || verification.manifest === undefined) return
    let issue: MarketCompatibilityIssue | undefined
    try { issue = await this.checkCompatibility(verification.manifest, profile.dir) }
    catch { return }
    if (issue === undefined) return
    throw new MarketInstallError('incompatible-version', describeCompatibilityIssue(packageName, issue), JSON.stringify(issue))
  }

  /** Only called after consuming a verified install/update preview. Never retry a refused installation. */
  private installVerified(target: string, enabled: boolean): Promise<ChangeResult> {
    const install = this.manager.installProductBundle ?? this.manager.installBundle
    return this.withProductNpmrc(() => install.call(this.manager, target, { enabled, saveExact: true, registry: NPM_REGISTRY }))
  }

  /** TokensCowork: one cached compatibility answer for the version the Registry offers now. */
  private lookupCompatibility(target: CompatibilityTarget, profile: MarketDesktopProfile): Promise<CompatibilityAnswer> {
    const check = this.checkCompatibility
    if (check === undefined) return Promise.resolve(undefined)
    const key = [target.packageRegistry, target.itemId ?? '', target.packageName, target.latestVersion ?? '', profile.dir].join('\0')
    const now = this.now()
    const cached = this.compatibility.get(key)
    if (cached !== undefined && cached.expiresAt > now) return cached.answer
    const entry: { expiresAt: number; answer: Promise<CompatibilityAnswer> } = { expiresAt: now + COMPATIBILITY_TTL_MS, answer: Promise.resolve(undefined) }
    entry.answer = (async (): Promise<CompatibilityAnswer> => {
      try {
        const signal = AbortSignal.any([this.generation.signal, AbortSignal.timeout(COMPATIBILITY_LOOKUP_TIMEOUT_MS)])
        const verified = await this.verifier.verify({ packageName: target.packageName, packageRegistry: target.packageRegistry,
          ...(target.itemId === undefined ? {} : { itemId: target.itemId }) }, signal)
        if (verified.manifest === undefined) throw new Error('the Registry returned no manifest')
        return await check(verified.manifest, profile.dir) ?? null
      } catch (cause) {
        entry.expiresAt = this.now() + COMPATIBILITY_RETRY_MS
        try { this.logFailure?.(describeUpdateCheckFailure(target.packageName, 'compatibility check', cause)) } catch {}
        return undefined
      }
    })()
    this.compatibility.set(key, entry)
    this.trim(this.compatibility, this.maxCandidates)
    return entry.answer
  }

  dispose(): void {
    if (this.closed) return
    this.closed = true
    this.generation.abort(new DOMException('Market install service was disposed', 'AbortError'))
    this.candidates.clear()
    this.intents.clear()
    this.pendingRestarts.clear()
    this.compatibility.clear()
  }

  private profile(): MarketDesktopProfile {
    const profile = this.currentProfile()
    if (!profile.name || !isAbsolute(profile.dir) || profile.dir.includes('\0')) {
      throw new MarketInstallError('operation-failed', 'The active profile is unavailable.')
    }
    return Object.freeze({ name: profile.name, dir: resolve(profile.dir) })
  }

  private sameProfile(expected: MarketDesktopProfile): MarketDesktopProfile {
    const current = this.profile()
    if (current.name !== expected.name || current.dir !== expected.dir) {
      throw new MarketInstallError('conflict', 'The active profile changed after preview.')
    }
    return current
  }

  /**
   * The packages the Installed view can list: the profile's direct dependencies and selected bundles, without the
   * official ones (marketListedBundle drops those anyway). Undefined, a full listing, when the manifest is unreadable.
   */
  private async marketBundleNames(): Promise<readonly string[] | undefined> {
    let manifest: { dependencies?: Record<string, string>; dsh?: { profile?: { bundles?: unknown } } }
    try { manifest = JSON.parse(await readFile(join(this.profile().dir, 'package.json'), 'utf8')) as typeof manifest }
    catch { return undefined }
    const bundles = Array.isArray(manifest.dsh?.profile?.bundles) ? manifest.dsh.profile.bundles.filter(name => typeof name === 'string') : []
    const names = new Set([...Object.keys(manifest.dependencies ?? {}), ...bundles as string[]])
    return [...names].filter(communityPackage).sort()
  }

  private async readBundles(names?: readonly string[]): Promise<readonly BundleInfo[]> {
    if (names === undefined) return await this.manager.listBundles()
    if (this.manager.listNamedBundles !== undefined) return await this.manager.listNamedBundles(names)
    const wanted = new Set(names)
    return (await this.manager.listBundles()).filter(bundle => wanted.has(bundle.name))
  }

  private async listBundles(names?: readonly string[]): Promise<readonly BundleInfo[]> {
    try {
      return await this.readBundles(names)
    } catch (cause) {
      throw this.packageManagerError(
        'The plugin manager could not read the active profile.',
        cause instanceof Error ? cause.message : String(cause),
      )
    }
  }

  private async assertNotInstalled(packageName: string): Promise<void> {
    const bundles = await this.listBundles([packageName])
    if (bundles.some(bundle => bundle.name === packageName && bundleKnown(bundle))) {
      throw new MarketInstallError('conflict', 'This plugin is already managed by the active profile.')
    }
  }

  private async removableBundle(packageName: string): Promise<BundleInfo> {
    if (!safePackageName(packageName) || !marketManagedPackage(packageName)) {
      throw new MarketInstallError('invalid-request', 'The Profile plugin package name is invalid.')
    }
    const bundle = (await this.listBundles([packageName])).find(item => item.name === packageName)
    if (bundle === undefined || marketInstallationView(bundle)?.removable !== true) {
      throw new MarketInstallError('conflict', 'This plugin is no longer a removable dependency of the active Profile.')
    }
    return bundle
  }

  /**
   * Run one official change and settle it: an applied, restart-pending or
   * overridden change returns; a failed or cancelled one becomes a Market
   * error carrying the manager's bounded pnpm output for the failure dialog
   * and the Desktop log. `recover` may turn a failed change whose files were
   * saved into an applied one once the Host state settles.
   */
  /**
   * Product overlay: record one completed change the Host could not apply, and
   * report its reason back to the caller.
   *
   * The official manager says so exactly once, in the response to the change
   * itself, so the Profile's service is where it can be remembered: a renderer
   * that remounts — moving between the sidebar panel and the Plugins page — asks
   * the Host again instead of losing the warning.
   * @returns The manager's reason, when it gave one.
   */
  private restartFacts(
    packageName: string,
    result: { readonly application: MarketOperationApplication; readonly restartReason?: MarketRestartReason },
  ): { readonly restartReason?: MarketRestartReason } {
    if (result.application !== 'restart-required') return {}
    this.pendingRestarts.set(packageName, result.restartReason)
    return result.restartReason === undefined ? {} : { restartReason: result.restartReason }
  }

  /** Product overlay: every change this profile saved but cannot apply before a restart. */
  listPendingRestarts(): readonly MarketPendingRestart[] {
    return [...this.pendingRestarts].map(([packageName, reason]) =>
      reason === undefined ? { packageName } : { packageName, reason })
  }

  private async runChange(
    operation: () => Promise<ChangeResult>,
    fallback: string,
    recover?: (failed: ChangeResult) => Promise<boolean>,
  ): Promise<ChangeResult & { readonly application: MarketOperationApplication }> {
    let result: ChangeResult
    try {
      result = await operation()
    } catch (cause) {
      if (cause instanceof MarketInstallError) throw cause
      throw this.packageManagerError(
        'The plugin manager could not run the package operation.',
        cause instanceof Error ? cause.stack ?? cause.message : String(cause),
      )
    }
    switch (result.application) {
      case 'applied':
      case 'restart-required':
      case 'overridden':
        return { ...result, application: result.application }
      case 'cancelled':
        throw this.packageManagerError('The package operation was cancelled.', result.packageResult?.output ?? '')
      case 'failed': {
        if (result.changed && recover !== undefined && await recover(result)) return { ...result, application: 'applied' }
        const details = [
          result.error?.diagnostic ?? '',
          result.packageResult?.output ?? '',
          result.pendingBuilds === undefined || result.pendingBuilds.length === 0
            ? ''
            : `pending build scripts: ${result.pendingBuilds.join(', ')}`,
        ].filter(section => section.trim().length > 0).join('\n\n')
        if (result.packageResult?.kind === 'timeout' || result.packageResult?.timedOut === true) {
          throw this.downloadTimeoutError(details)
        }
        throw this.packageManagerError(managementMessage(result.error) ?? fallback, details)
      }
    }
  }

  /**
   * Whether a saved selection the manager reported as failed has in fact
   * settled. The manager judges activation the moment its reload returns, so a
   * row still waiting for a service it injects counts as a failure there even
   * when it activates right after; the Market re-reads the rows' live phases
   * for a bounded grace period and accepts the change once every row of an
   * enabled bundle is active, or no row of a disabled bundle is live. A row
   * that fails, a selection that does not match, or a bundle the manager
   * cannot read keeps the original failure.
   * @returns true once the requested selection is live.
   */
  private async awaitActivation(name: string, enabled: boolean, failed: ChangeResult, signal: AbortSignal): Promise<boolean> {
    const deadline = this.now() + this.activationGraceMs
    while (!signal.aborted) {
      const bundle = (await this.readBundles([name])).find(item => item.name === name)
      if (bundle === undefined || bundle.enabled !== enabled || bundle.error !== undefined) return false
      if (!enabled) {
        if (bundle.rows.every(row => row.entryId === undefined)) return true
      } else if (bundle.rows.length > 0 && bundle.rows.every(row => row.entryId !== undefined)) {
        const plugins = await this.manager.listPlugins()
        const phases = bundle.rows.map(row => plugins.find(plugin => plugin.entryId === row.entryId)?.fiberPhase)
        if (phases.some(phase => phase === 'failed' || phase === undefined)) return false
        if (phases.every(phase => phase === 'active')) return true
      }
      if (this.now() >= deadline) return false
      await new Promise<void>(resolve => {
        const finish = (): void => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve() }
        const timer = setTimeout(finish, this.activationPollMs)
        signal.addEventListener('abort', finish, { once: true })
      })
    }
    this.logFailure?.(`@tokensapi/dsh-market: activation wait for ${name} ended before the Host settled: ${failed.error?.diagnostic ?? ''}`)
    return false
  }

  private issueIntent(intent: MarketIntent): string {
    this.assertOpen()
    this.purge()
    let token = opaqueToken()
    while (this.intents.has(token)) token = opaqueToken()
    this.intents.set(token, intent)
    this.trim(this.intents, this.maxIntents)
    return token
  }

  private consumeIntent<K extends MarketIntent['kind']>(token: string, kind: K): Extract<MarketIntent, { kind: K }> {
    this.purge()
    const intent = this.intents.get(token)
    if (intent === undefined || intent.kind !== kind) {
      throw new MarketInstallError('intent-expired', 'The confirmation expired or was already used. Preview the operation again.')
    }
    this.intents.delete(token)
    return intent as Extract<MarketIntent, { kind: K }>
  }

  private purge(): void {
    const now = this.now()
    for (const [key, candidate] of this.candidates) {
      if (now - candidate.savedAt >= this.candidateTtlMs) {
        this.candidates.delete(key)
      }
    }
    for (const [token, intent] of this.intents) {
      if (now >= intent.expiresAt) this.intents.delete(token)
    }
  }

  private trim<T>(map: Map<string, T>, limit: number): void {
    while (map.size > limit) {
      const oldest = map.keys().next().value as string | undefined
      if (oldest === undefined) return
      map.delete(oldest)
    }
  }

  private async runExclusive<T>(task: () => Promise<T>): Promise<T> {
    this.assertOpen()
    if (this.operationActive) throw new MarketInstallError('conflict', 'Another market package operation is already running.')
    this.operationActive = true
    try {
      return await task()
    } finally {
      this.operationActive = false
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new MarketInstallError('operation-failed', 'The market install service is unavailable.')
  }

  private operationSignal(signal: AbortSignal): AbortSignal {
    signal.throwIfAborted()
    this.assertOpen()
    return AbortSignal.any([signal, this.generation.signal])
  }

  /** The pnpm settings one package operation needs; empty when the product adds none. */
  private async productNpmrcLines(): Promise<readonly string[]> {
    const lines: string[] = []
    // Product policy: one package download gets a budget long enough for a
    // slow link instead of pnpm's 60-second default, which fails any archive
    // whose transfer runs longer. Retries stay at the pnpm default: each
    // attempt already has ten times the budget, so raising the count only
    // multiplies the wait before the user learns the download failed.
    lines.push(`fetch-timeout=${PNPM_FETCH_TIMEOUT_MS}`)
    if (this.registryOrigin !== undefined) {
      const registry = `${this.registryOrigin}/registry/by-package/`
      const token = await this.registryToken?.() ?? ''
      if (token !== '' && !/^sk-\S{1,509}$/u.test(token)) {
        throw new MarketInstallError('operation-failed', 'The API Key format is invalid.')
      }
      // Only the product scope is routed to the private Registry; every other
      // dependency keeps resolving through the registry the manager asks.
      lines.push(`${PRIVATE_REGISTRY_SCOPE}:registry=${registry}`)
      // Authorization is per plugin on the server; an anonymous operation is
      // still allowed so a public package never requires a signed-in user.
      if (token !== '') lines.push(`//${new URL(registry).host}/registry/:_authToken=${token}`)
    }
    return lines
  }

  /**
   * Run one package operation with the product pnpm configuration in place.
   *
   * pnpm reads `.npmrc` from the directory it runs in, which is the profile
   * directory. That file is the only channel left: the official plugin manager
   * builds its own argv, and the environment every package run starts from has
   * already dropped each credential-shaped name. Nothing here is a persistent
   * rewrite of the profile's package-manager configuration — the file exists
   * for the duration of one operation and goes away in `finally`, and one left
   * behind by a killed process is removed when this service starts.
   *
   * The first line is the product marker. A `.npmrc` without it belongs to the
   * user, and the operation refuses rather than overwriting or merging it.
   *
   * The file is created 0o600, which Windows does not enforce; there its
   * protection is its lifetime, not its permissions.
   */
  private async withProductNpmrc<T>(operation: () => Promise<T>): Promise<T> {
    const lines = await this.productNpmrcLines()
    if (lines.length === 0) return await operation()
    const dir = this.profile().dir
    const path = join(dir, PRODUCT_NPMRC_FILENAME)
    let existing: string | undefined
    try { existing = await readFile(path, 'utf8') }
    catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new MarketInstallError('operation-failed', 'The profile package-manager configuration could not be read.')
      }
    }
    if (existing !== undefined && !existing.startsWith(PRODUCT_NPMRC_MARKER)) {
      throw new MarketInstallError(
        'conflict',
        'The active profile has its own package-manager configuration file, so the plugin market cannot configure this operation. Move that file aside and try again.',
      )
    }
    await writeFile(path, `${PRODUCT_NPMRC_MARKER}\n${lines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 })
    try { return await operation() }
    finally { await removeProductNpmrc(dir) }
  }

/**
   * Product policy: a download that ran out of time is the one package-manager
   * failure the user can act on, so it carries its own code and its own copy;
   * every other failure keeps the official manager's message. The detailed
   * output is unchanged either way.
   */
  private downloadTimeoutError(details: string): MarketInstallError {
    const message = 'The plugin package download timed out.'
    try { this.logFailure?.(`@tokensapi/dsh-market: ${message}${details === '' ? '' : `\n${details}`}`) } catch {}
    return new MarketInstallError('operation-timeout', message, ...(details === '' ? [] : [details]))
  }

  private packageManagerError(message: string, details: string): MarketInstallError {
    try { this.logFailure?.(`@tokensapi/dsh-market: ${message}${details === '' ? '' : `\n${details}`}`) } catch {}
    return new MarketInstallError('operation-failed', message, ...(details === '' ? [] : [details]))
  }
}
