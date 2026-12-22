import type { CatalogSnapshot } from './contracts/generated/catalog-snapshot.js'
import type { CatalogSourceManifest } from './contracts/generated/catalog-source.js'
import type { LocalSourceRecord } from './contracts/types.js'

export interface MarketBuiltInProvider {
  readonly key: string
  readonly name: string
  readonly description: string
  readonly providerId: string
  readonly adapterId: string
  readonly endpoint: string
  readonly attribution: {
    readonly name: string
    readonly url: string
    readonly notice?: string
  }
  readonly partnership: boolean
}

export interface MarketSourceView extends LocalSourceRecord {
  readonly name: string
  readonly description?: string
  readonly endpoint: string
  readonly homepage?: string
  readonly attribution?: {
    readonly name: string
    readonly url: string
    readonly notice?: string
  }
  readonly partnership: boolean
}

/** Product overlay: one completed change that only takes effect at the next start. */
export interface MarketPendingRestart {
  readonly packageName: string
  readonly reason?: MarketRestartReason
}

export interface MarketStateResponse {
  readonly sources: readonly MarketSourceView[]
  readonly builtIns: readonly MarketBuiltInProvider[]
  /**
   * Product overlay: completed changes the Host saved but cannot apply before a
   * restart. Read from the Host rather than remembered by the renderer: the
   * market surface remounts whenever the user moves between the sidebar panel
   * and the Plugins page, and the warning has to outlive that. Optional so that
   * a state fixture or an older Host without it still reads as "nothing pending"
   * instead of failing the whole surface.
   */
  readonly pendingRestarts?: readonly MarketPendingRestart[]
  readonly desktopActions: {
    readonly openTerminal: boolean
    /** Product overlay: whether this Host can restart the application on request. */
    readonly restart?: boolean
  }
}

/** Display-only instruction reconstructed by the Host from normalized identity. */
export interface MarketManualInstallHint {
  readonly sourceRecordId: string
  readonly providerId: string
  readonly itemId: string
  readonly kind: 'npm' | 'github'
  /** GitHub instructions resolve a moving repository HEAD; exact npm targets do not. */
  readonly mutable: boolean
  readonly desktopVerification: 'not-verified'
  readonly displayCommand: string
}

export interface MarketCatalogSourceResult {
  readonly source: MarketSourceView
  readonly snapshot?: CatalogSnapshot
  /** Complete provider categories when a reviewed paginated adapter exposes them. */
  readonly categories?: readonly string[]
  readonly error?: string
  readonly stale: boolean
}

/**
 * TokensCowork: why the version an install would take cannot run on this Host, as the Host's own
 * `evaluatePluginCompatibility` answered for that version's registry manifest.
 */
export interface MarketCompatibilityIssue {
  /** The plugin version that was checked: the one an install or update would take. */
  readonly version: string
  /** The running DSH version. */
  readonly runtimeVersion: string
  /** Only the unmet requirements: `engines.dsh`, or DSH peer package names, mapped to their ranges. */
  readonly requirements: Readonly<Record<string, string>>
}

/**
 * TokensCowork: catalog item ids whose install target is known to be incompatible with this Host.
 * An item that is absent is compatible or not known (metadata unreadable); either way the installation decides.
 */
export type MarketCatalogCompatibility = Readonly<Record<string, MarketCompatibilityIssue>>

export interface MarketCatalogResponse {
  readonly query: Record<string, unknown>
  readonly results: readonly MarketCatalogSourceResult[]
  /** Categories derived from the complete active-source index, not only this page. */
  readonly categories: readonly string[]
  /** Display-only hints for items in this response page; never executable targets. */
  readonly manualInstall: readonly MarketManualInstallHint[]
  /** TokensCowork: items of this page whose install target this Host refuses. */
  readonly incompatible?: MarketCatalogCompatibility
  readonly metadata?: MarketCatalogMetadata
  readonly fetchedAt: string
}

/** Bounded catalog failure identity returned by the Host without upstream details. */
export type MarketCatalogErrorCode =
  | 'catalog-timeout'
  | 'catalog-invalid-response'
  | 'catalog-unavailable'

export interface MarketCatalogMetadata {
  readonly scannedAt: string
  readonly expiresAt: string
  readonly providerRevision?: string
  readonly cacheStatus: 'fresh' | 'cached' | 'stale'
}

export interface MarketSourceManifestResponse {
  readonly source: CatalogSourceManifest
}

export type MarketSourceMutation =
  | { readonly action: 'add-builtin'; readonly key: string }
  | { readonly action: 'add-standard'; readonly manifestUrl: string }
  | { readonly action: 'select'; readonly sourceRecordId: string }
  | { readonly action: 'move'; readonly sourceRecordId: string; readonly direction: 'up' | 'down' }
  | { readonly action: 'remove'; readonly sourceRecordId: string }

/** How the official plugin manager applied a completed change to the running profile. */
export type MarketOperationApplication = 'applied' | 'restart-required' | 'overridden'

/**
 * Product overlay: why the official plugin manager says a completed change only
 * takes effect at the next start. Same values as the manager's own
 * `RestartReason`; `module-comparison` and `host-module` mean modules the change
 * replaced on disk are already loaded, so the Host keeps running the old code.
 */
export type MarketRestartReason = 'no-hmr' | 'package-moved' | 'host-module' | 'unmanaged-plugin' | 'module-comparison'

/** One community plugin bundle as the official plugin manager reports it, with the actions the Market offers for it. */
export interface MarketInstallationView {
  readonly kind: 'profile'
  readonly packageName: string
  readonly version?: string
  /** Selected in the profile's bundle list; a load error means its layer was skipped. */
  readonly enabled: boolean
  /** Declared as a profile dependency; a selected bundle without one is not. */
  readonly installed: boolean
  /** Whether the Market may enable or disable the bundle's layer. */
  readonly toggleable: boolean
  /** Whether the Market may remove the dependency. */
  readonly removable: boolean
  /** The official manager's error code when it cannot read or load the bundle. */
  readonly error?: string
  /** Product overlay: newest stable version the authorized catalog offers. */
  readonly updateVersion?: string
  /**
   * Product overlay: how this bundle's last update check ended. `incompatible`: a newer version exists
   * (`updateVersion`) but this Host refuses it, for the reason in `updateIncompatible`.
   */
  readonly updateStatus?: 'available' | 'current' | 'unavailable' | 'failed' | 'incompatible'
  /** TokensCowork: why the newer version cannot be installed here; set with `updateStatus: 'incompatible'`. */
  readonly updateIncompatible?: MarketCompatibilityIssue
}

export interface MarketInstallationsResponse {
  /** The active profile's community plugin bundles, read from the official plugin manager; official and Desktop built-in bundles are omitted. */
  readonly installations: readonly MarketInstallationView[]
}

/** Renderer input for selecting or deselecting one profile bundle's layer. */
export interface MarketInstallationToggleRequest {
  readonly packageName: string
  readonly enabled: boolean
}

export interface MarketInstallationToggleResponse {
  readonly packageName: string
  readonly enabled: boolean
  readonly application: MarketOperationApplication
  readonly restartReason?: MarketRestartReason
}

/** One Host-filtered provider page; local install state never changes catalog membership. */
export interface MarketInstallableResponse {
  readonly source: MarketSourceView
  readonly items: CatalogSnapshot['items']
  readonly categories: readonly string[]
  readonly manualInstall: readonly MarketManualInstallHint[]
  /** TokensCowork: items of this page whose install target this Host refuses. */
  readonly incompatible?: MarketCatalogCompatibility
  readonly nextCursor?: string
  readonly metadata?: MarketCatalogMetadata
  readonly fetchedAt: string
}

/** Renderer input for the non-mutating verification stage. */
export type MarketOperationPreviewRequest =
  | {
      readonly action: 'update'
      /** A removable, catalog-listed package name; the Host re-authorizes it before each step. */
      readonly packageName: string
    }
  | {
      readonly action: 'install'
      readonly sourceRecordId: string
      readonly itemId: string
    }
  | {
      readonly action: 'uninstall'
      /** A removable package name from the current Profile inventory; the Host rechecks it before each step. */
      readonly packageName: string
    }

/** Host-verified facts shown before the user confirms a package mutation. */
export interface MarketOperationPreviewResponse {
  readonly action: 'install' | 'uninstall' | 'update'
  readonly updateFrom?: string
  readonly profileName: string
  readonly packageName: string
  readonly version?: string
  readonly displayName: string
  readonly expiresAt: string
  readonly previewId: string
}

export type MarketOperationExecuteResponse =
  | {
      readonly action: 'update'
      readonly packageName: string
      readonly version: string
      readonly application: MarketOperationApplication
      readonly restartReason?: MarketRestartReason
    }
  | {
      readonly action: 'install'
      readonly packageName: string
      readonly version: string
      readonly application: MarketOperationApplication
      readonly restartReason?: MarketRestartReason
    }
  | {
      readonly action: 'uninstall'
      readonly packageName: string
      readonly application: MarketOperationApplication
      readonly restartReason?: MarketRestartReason
    }

export interface MarketDesktopActionResponse {
  readonly ok: true
}

/** Product overlay: one version's release notes as the market stores them (plain text or a safe Markdown subset). */
export interface MarketPluginNote {
  readonly version: string
  readonly publishedAt: string | null
  readonly zh: string | null
  readonly en: string | null
}

/** Product overlay: the notes of the versions after `from` up to `to`, newest first. */
export interface MarketPluginNotesResponse {
  readonly items: readonly MarketPluginNote[]
}

/** TokensCowork: one plugin of the 0.7.x profile that the current profile lacks. */
export interface MarketLegacyPackage {
  readonly packageName: string
  /** The 0.7.x dependency spec, for display only; reinstalling uses the market's current answer. */
  readonly previousSpec?: string
}

/** TokensCowork: the 0.7.x plugins to offer for reinstalling, and whether the person already answered. */
export interface MarketMigrationResponse {
  /** Missing 0.7.x plugins; empty when the home was not migrated from 0.7.x, nothing is missing, or the person already answered. */
  readonly packages: readonly MarketLegacyPackage[]
  /** The person already reinstalled or dismissed; Discover shows no prompt. */
  readonly handled: boolean
}

/** TokensCowork: the person's answer to the reinstall prompt. */
export type MarketMigrationOutcome = 'reinstalled' | 'dismissed'
