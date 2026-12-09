/**
 * TokensCowork: one-time copy of the 0.7.x Harness home into the product's own home.
 *
 * TokensCowork 0.7.x (anywhere-labs desktop, DSH 0.2.1) keeps its data in `~/.dsh`, or in the directory its
 * Recovery screen recorded in `<userData>/data-directory/state.json`. From 0.8 the product runs DSH 0.2.3 in
 * `~/.tokenscowork`. On the first start without that home, this module copies the user's data across:
 *
 * - copied: credentials (`.credentials.yaml`: TokensAPI login and API key), sessions and their attachments,
 *   storages (workspace list, session caches, market state), skills, agent presets and plugin data directories;
 * - not copied: the 0.2.1 profile packages (rebuilt by the new desktop for 0.2.3; its package list and patch layer
 *   are archived under `migration/0.7/` for later reinstall), runtime caches, backups and the anonymous telemetry id;
 * - the legacy home is only read, never written: reinstalling 0.7.x keeps working on untouched data (rollback).
 *
 * The copy goes to a sibling staging directory and is renamed into place, so an interrupted copy leaves no
 * half-migrated home and the next start simply tries again. Session files keep their 0.2.1 format (v3); DSH 0.2.3
 * reads them and writes its own generation next to them only in the copy.
 */

import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

/** Record written into the new home; its presence also tells support how the home was created. */
export const MIGRATION_RECORD = 'tokenscowork-migration.json'

/** Where the legacy profile's package list and patch layer are archived (never loaded). */
export const LEGACY_PROFILE_ARCHIVE = join('migration', '0.7', 'profile')

/** Top-level legacy entries that are not carried over, with the reason recorded in the report. */
export const EXCLUDED_ENTRIES: Readonly<Record<string, string>> = Object.freeze({
  'profiles': 'rebuilt for DSH 0.2.3; package list and patch layer archived',
  'runtime': 'runtime cache of the previous application',
  'cache': 'cache',
  'backups': 'maintenance backups stay in the legacy home',
  'plugin-backups': 'maintenance backups stay in the legacy home',
  'agents-anywhere': 'remote-control state of the previous desktop shell',
  '.anonymous-user-id': 'telemetry identifier (the product sends no telemetry)',
  'lock': 'lock file',
})

const EXCLUDED_PATTERNS: readonly RegExp[] = [/^dsh-purge/u, /\.lock$/u, /^\.?tmp-/u]

export interface LegacyHomeMigrationOptions {
  /** The product's Harness home (normally `~/.tokenscowork`). */
  readonly home: string
  /** Electron user data directory, shared with 0.7.x because both are named after the product. */
  readonly userData: string
  readonly homeDirectory?: string
  readonly legacyDirectoryName?: string
  readonly legacyProfile?: string
  readonly environment?: NodeJS.ProcessEnv
  readonly now?: () => Date
}

export type LegacyHomeMigrationResult =
  | { readonly status: 'skipped'; readonly reason: 'disabled' | 'home-exists' | 'no-legacy-home' | 'same-home'; readonly from?: string }
  | { readonly status: 'migrated'; readonly from: string; readonly copied: readonly string[]; readonly skipped: readonly string[] }
  | { readonly status: 'failed'; readonly from: string; readonly error: string }

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory() } catch { return false }
}

/** The 0.7.x Recovery screen may have moved the home; its record wins over the default. */
export function resolveLegacyHome(options: LegacyHomeMigrationOptions): string {
  const statePath = join(options.userData, 'data-directory', 'state.json')
  try {
    const state = JSON.parse(readFileSync(statePath, 'utf8')) as { version?: unknown; activeHome?: unknown }
    if (state.version === 1 && typeof state.activeHome === 'string' && isAbsolute(state.activeHome) && isDirectory(state.activeHome)) {
      return resolve(state.activeHome)
    }
  } catch { /* no record: default home */ }
  return resolve(options.homeDirectory ?? homedir(), options.legacyDirectoryName ?? '.dsh')
}

/** A usable DSH home has at least one of these. */
export function looksLikeHarnessHome(path: string): boolean {
  return isDirectory(path) && ['profiles', 'sessions', '.credentials.yaml'].some(name => existsSync(join(path, name)))
}

function excluded(name: string): string | undefined {
  if (Object.hasOwn(EXCLUDED_ENTRIES, name)) return EXCLUDED_ENTRIES[name]
  return EXCLUDED_PATTERNS.some(pattern => pattern.test(name)) ? 'temporary or lock file' : undefined
}

function archiveLegacyProfile(legacy: string, staging: string, profileName: string): Record<string, unknown> {
  const profile = join(legacy, 'profiles', profileName)
  if (!isDirectory(profile)) return { found: false }
  const archive = join(staging, LEGACY_PROFILE_ARCHIVE)
  mkdirSync(archive, { recursive: true })
  const archived: string[] = []
  for (const name of ['package.json', 'cordis.patch.yml', 'cordis.yml']) {
    if (!existsSync(join(profile, name))) continue
    cpSync(join(profile, name), join(archive, name), { preserveTimestamps: true })
    archived.push(name)
  }
  let dependencies: Record<string, string> = {}
  try {
    const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> }
    dependencies = manifest.dependencies ?? {}
  } catch { /* unreadable manifest: nothing to list */ }
  return { found: true, name: profileName, archived, dependencies }
}

/**
 * Copy the legacy home into `options.home` when that home does not exist yet.
 * Never throws: a failure is reported, the staging copy is removed, and the next start retries.
 */
export function migrateLegacyHome(options: LegacyHomeMigrationOptions): LegacyHomeMigrationResult {
  const environment = options.environment ?? process.env
  if (environment.TOKENSCOWORK_SKIP_LEGACY_MIGRATION === '1') return { status: 'skipped', reason: 'disabled' }
  const home = resolve(options.home)
  if (existsSync(home)) return { status: 'skipped', reason: 'home-exists' }
  const legacy = resolveLegacyHome(options)
  if (legacy === home) return { status: 'skipped', reason: 'same-home', from: legacy }
  if (!looksLikeHarnessHome(legacy)) return { status: 'skipped', reason: 'no-legacy-home', from: legacy }

  const staging = `${home}.migrating-${process.pid}`
  try {
    // A copy interrupted by a crash or power loss left its staging directory behind; it is never a home.
    const parent = dirname(home)
    for (const name of readdirSync(parent)) {
      if (name.startsWith(`${basename(home)}.migrating-`)) rmSync(join(parent, name), { recursive: true, force: true })
    }
    mkdirSync(staging, { recursive: true, mode: 0o700 })
    const copied: string[] = []
    const skipped: string[] = []
    const reasons: Record<string, string> = {}
    for (const name of readdirSync(legacy).sort()) {
      const reason = excluded(name)
      const source = join(legacy, name)
      if (reason === undefined && lstatSync(source).isSymbolicLink()) {
        skipped.push(name)
        reasons[name] = 'symbolic link'
        continue
      }
      if (reason !== undefined) {
        skipped.push(name)
        reasons[name] = reason
        continue
      }
      cpSync(source, join(staging, name), {
        recursive: true,
        preserveTimestamps: true,
        verbatimSymlinks: true,
        // Installed packages belong to the previous runtime; plugins reinstall their own.
        filter: path => basename(path) !== 'node_modules',
      })
      copied.push(name)
    }
    const profile = archiveLegacyProfile(legacy, staging, options.legacyProfile ?? 'desktop')
    writeFileSync(join(staging, MIGRATION_RECORD), `${JSON.stringify({
      schemaVersion: 1,
      migratedAt: (options.now ?? (() => new Date()))().toISOString(),
      from: legacy,
      copied,
      skipped: reasons,
      legacyProfile: profile,
      rollback: 'The legacy home was only read. Reinstalling TokensCowork 0.7.x continues on it unchanged; '
        + 'data created in this home after the migration is not visible there.',
    }, undefined, 2)}\n`, { mode: 0o600 })
    renameSync(staging, home)
    return { status: 'migrated', from: legacy, copied, skipped }
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    return { status: 'failed', from: legacy, error: error instanceof Error ? error.message : String(error) }
  }
}
