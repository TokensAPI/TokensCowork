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
 * - personal settings: the `config` of allow-listed rows of the legacy profile's patch layer (appearance and other
 *   interface preferences, the built-in plugins' own settings) goes into `settings.yaml`, which DSH 0.2.3 imports into
 *   the new profile on its first start, checking each section against the running plugin's schema; a section it
 *   rejects is logged and left in `settings.yaml.imported`, and the Host starts either way. Model routes, credentials,
 *   enable / disable state and every other row stay in the archive only;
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
 * Rows whose `config` is carried from the 0.7.x profile patch into the new profile: interface preferences that both
 * DSH lines name the same, and the built-in TokensCowork plugins' own settings. Model routes (llm-*), the default
 * model, credentials, web providers and Host wiring are left out on purpose: their 0.2.1 values can stop 0.2.3 from
 * working, and the built-in plugins write them again.
 */
export const IMPORTED_SETTINGS: readonly string[] = Object.freeze([
  'ui-theme', 'ui-chat', 'ui-conversation', 'ui-trajectory', 'ui-session', 'ui-settings-general',
  'ui-permission-presets', 'ui-shortcuts', 'ui-agent-preset', 'client-locale',
  'tokens-dsh-web-search', 'tokens-session-log', 'tokens-loop-guard', 'dsh-tokensapi-ui',
])

/** DSH 0.2.3 moves the sections of this file into the active profile once, then renames it (dsh-settings). */
export const SETTINGS_DOCUMENT = 'settings.yaml'

/**
 * Turn the top-level `- id: X` / `config:` rows of a profile patch into `settings.yaml` sections, for allow-listed ids
 * only. Text-level on purpose: the rows a profile patch holds are the settings forms' own output (block style, two
 * spaces), and anything unexpected is simply not carried -- the Host validates every section it imports again.
 * @param patch - the legacy profile's `cordis.patch.yml`.
 * @param allowed - entry ids to carry.
 * @returns the document text and the ids it holds (empty when nothing qualifies).
 */
export function settingsFromProfilePatch(patch: string, allowed: readonly string[] = IMPORTED_SETTINGS): { text: string; ids: string[] } {
  const lines = patch.replaceAll('\r\n', '\n').split('\n')
  const blocks: string[][] = []
  for (const line of lines) {
    if (line.startsWith('- ')) blocks.push([line])
    else if (blocks.length > 0) blocks.at(-1)?.push(line)
  }
  const sections: string[] = []
  const ids: string[] = []
  for (const block of blocks) {
    const id = /^- id:\s*(["']?)([A-Za-z0-9@/._-]+)\1\s*$/u.exec(block[0] ?? '')?.[2]
    if (id === undefined || !allowed.includes(id) || ids.includes(id)) continue
    const at = block.findIndex(line => /^ {2}config:/u.test(line))
    if (at === -1) continue
    const inline = block[at]?.slice('  config:'.length).trim() ?? ''
    if (inline !== '') {
      if (!/^\{.*\}$/u.test(inline)) continue
      sections.push(`${id}: ${inline}`)
      ids.push(id)
      continue
    }
    const body: string[] = []
    for (const line of block.slice(at + 1)) {
      if (line.trim() === '') { body.push(''); continue }
      if (!line.startsWith('    ')) break
      body.push(line.slice(2))
    }
    while (body.at(-1) === '') body.pop()
    if (body.length === 0) continue
    sections.push(`${id}:\n${body.join('\n')}`)
    ids.push(id)
  }
  return { text: sections.length === 0 ? '' : `# Imported from the TokensCowork 0.7.x profile (allow-listed rows only).\n${sections.join('\n')}\n`, ids }
}

/** Write `settings.yaml` from the archived 0.7.x profile patch unless the home already carries one. */
function importLegacySettings(staging: string): Record<string, unknown> {
  const archived = join(staging, LEGACY_PROFILE_ARCHIVE, 'cordis.patch.yml')
  if (!existsSync(archived)) return { imported: [] }
  if (existsSync(join(staging, SETTINGS_DOCUMENT))) return { imported: [], reason: 'settings.yaml copied from the legacy home' }
  try {
    const { text, ids } = settingsFromProfilePatch(readFileSync(archived, 'utf8'))
    if (ids.length > 0) writeFileSync(join(staging, SETTINGS_DOCUMENT), text, { mode: 0o600 })
    return { imported: ids }
  } catch (error) {
    return { imported: [], error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Whether `home` already is the product's Harness home: a migration record or Harness data in it. 0.7.x plugins
 * (such as report plugins) keep their own data in `~/.tokenscowork/<plugin>`, so the directory alone does not mean
 * the desktop has used it yet.
 */
function isProductHome(home: string): boolean {
  return existsSync(join(home, MIGRATION_RECORD)) || looksLikeHarnessHome(home)
}

/** Entries whose arrival makes a directory a Harness home; moved last into a home that already holds plugin data. */
const HOME_MARKERS: readonly string[] = ['.credentials.yaml', 'profiles', 'sessions']

/**
 * Copy the legacy home into `options.home` when that home is not a Harness home yet. A home that holds only other
 * data (0.7.x plugin directories) receives the copied entries next to that data; entries already there are kept.
 * Never throws: a failure is reported, the staging copy is removed, and the next start retries.
 */
export function migrateLegacyHome(options: LegacyHomeMigrationOptions): LegacyHomeMigrationResult {
  const environment = options.environment ?? process.env
  if (environment.TOKENSCOWORK_SKIP_LEGACY_MIGRATION === '1') return { status: 'skipped', reason: 'disabled' }
  const home = resolve(options.home)
  if (existsSync(home) && (!isDirectory(home) || isProductHome(home))) return { status: 'skipped', reason: 'home-exists' }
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
    const settings = importLegacySettings(staging)
    writeFileSync(join(staging, MIGRATION_RECORD), `${JSON.stringify({
      schemaVersion: 1,
      migratedAt: (options.now ?? (() => new Date()))().toISOString(),
      from: legacy,
      copied,
      skipped: reasons,
      legacyProfile: profile,
      settings,
      rollback: 'The legacy home was only read. Reinstalling TokensCowork 0.7.x continues on it unchanged; '
        + 'data created in this home after the migration is not visible there.',
    }, undefined, 2)}\n`, { mode: 0o600 })
    if (!existsSync(home)) {
      renameSync(staging, home)
      return { status: 'migrated', from: legacy, copied, skipped }
    }
    // The home already holds 0.7.x plugin data: move the copy in beside it, Harness markers and the record last, so an
    // interrupted move is retried on the next start rather than taken for a finished home.
    const entries = readdirSync(staging).filter(name => name !== MIGRATION_RECORD)
      .sort((a, b) => Number(HOME_MARKERS.includes(a)) - Number(HOME_MARKERS.includes(b)) || a.localeCompare(b))
    const kept: string[] = []
    for (const name of entries) {
      if (existsSync(join(home, name))) kept.push(name)
      else renameSync(join(staging, name), join(home, name))
    }
    if (kept.length > 0) {
      const recordPath = join(staging, MIGRATION_RECORD)
      const record = JSON.parse(readFileSync(recordPath, 'utf8')) as Record<string, unknown>
      writeFileSync(recordPath, `${JSON.stringify({ ...record, keptInHome: kept }, undefined, 2)}
`, { mode: 0o600 })
    }
    renameSync(join(staging, MIGRATION_RECORD), join(home, MIGRATION_RECORD))
    rmSync(staging, { recursive: true, force: true })
    return { status: 'migrated', from: legacy, copied: copied.filter(name => !kept.includes(name)), skipped: [...skipped, ...kept] }
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    return { status: 'failed', from: legacy, error: error instanceof Error ? error.message : String(error) }
  }
}
