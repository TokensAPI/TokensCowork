/**
 * TokensCowork: built-in product plugins.
 *
 * The application ships each built-in plugin inside its runtime tree (`app.asar/dsh/node_modules`) and selects it as a
 * profile bundle. The plugin market can install a newer version into the Desktop profile; the profile copy then wins
 * (profile `node_modules` precedes the runtime interception, and `resolveBundleDir` reads a product bundle the profile
 * declares from the profile). This module runs before every Host start and keeps the newer of the two copies:
 *
 * - profile copy newer than the shipped one: kept (an application upgrade never rolls back an online update);
 * - profile copy equal or older: removed from the profile, so the shipped copy runs again;
 * - built-in missing from `dsh.profile.bundles` of an existing profile: appended once, and remembered so a person who
 *   later removes it from the list is not overridden on the next start.
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { lte, valid } from 'semver'

/** Package names of the plugins this product ships inside the application. */
export const BUILTIN_PLUGINS: readonly string[] = [
  // BUILTIN_PLUGINS: filled from product.json at build time (build/modules/builtins).
]

/** Profile-relative record of the built-ins this product already selected once. */
export const BUILTIN_RECORD_FILE = 'tokenscowork-builtins.json'

/** What reconciliation did for one built-in plugin. */
export interface BuiltinReconciliation {
  readonly name: string
  readonly shipped?: string
  readonly installed?: string
  readonly action: 'shipped' | 'kept-profile' | 'removed-older-profile' | 'selected' | 'missing'
}

interface Manifest {
  dependencies?: Record<string, string>
  dsh?: { profile?: { bundles?: string[] } }
  [key: string]: unknown
}

function readVersion(packageDir: string): string | undefined {
  try {
    const version = (JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as { version?: unknown }).version
    return typeof version === 'string' && valid(version) !== null ? version : undefined
  } catch {
    return undefined
  }
}

/**
 * Keep the newer of the shipped and the profile-installed copy of every built-in plugin.
 * @param profileDir - the Desktop profile directory (`$DSH_HOME/profiles/desktop`).
 * @param runtimeModules - the runtime tree's `node_modules` (inside `app.asar/dsh`).
 * @param names - built-in package names; defaults to {@link BUILTIN_PLUGINS}.
 * @returns one entry per built-in, in order.
 */
export function reconcileBuiltinPlugins(
  profileDir: string, runtimeModules: string, names: readonly string[] = BUILTIN_PLUGINS,
): BuiltinReconciliation[] {
  const manifestPath = join(profileDir, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest
  const recordPath = join(profileDir, BUILTIN_RECORD_FILE)
  const recorded = new Set<string>(existsSync(recordPath) ? JSON.parse(readFileSync(recordPath, 'utf8')) as string[] : [])
  const bundles = [...(manifest.dsh?.profile?.bundles ?? [])]
  const dependencies = new Map(Object.entries(manifest.dependencies ?? {}))
  const results: BuiltinReconciliation[] = []
  let changed = false
  for (const name of names) {
    const shipped = readVersion(join(runtimeModules, name))
    const declared = dependencies.has(name)
    const installed = declared ? readVersion(join(profileDir, 'node_modules', name)) : undefined
    let action: BuiltinReconciliation['action'] = shipped === undefined ? 'missing' : 'shipped'
    if (declared && shipped !== undefined && (installed === undefined || lte(installed, shipped))) {
      dependencies.delete(name)
      rmSync(join(profileDir, 'node_modules', name), { recursive: true, force: true })
      action = 'removed-older-profile'
      changed = true
    } else if (declared) {
      action = 'kept-profile'
    }
    if (!recorded.has(name)) {
      if (!bundles.includes(name)) {
        bundles.push(name)
        changed = true
        if (action === 'shipped') action = 'selected'
      }
      recorded.add(name)
    }
    results.push({ name, ...shipped === undefined ? {} : { shipped }, ...installed === undefined ? {} : { installed }, action })
  }
  if (changed) {
    const next: Manifest = {
      ...manifest,
      dependencies: Object.fromEntries(dependencies),
      dsh: { ...manifest.dsh, profile: { ...manifest.dsh?.profile, bundles } },
    }
    writeFileSync(manifestPath, `${JSON.stringify(next, undefined, 2)}\n`, { mode: 0o600 })
  }
  writeFileSync(recordPath, `${JSON.stringify([...recorded].sort(), undefined, 2)}\n`, { mode: 0o600 })
  return results
}
