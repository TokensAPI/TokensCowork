/**
 * TokensCowork: which copy of a built-in plugin runs when the
 * application ships one version inside its runtime tree (app.asar/dsh/node_modules)
 * and the user has installed another version into the Desktop profile.
 *
 * Uses the real profile loader and runtime interception, with fixture packages:
 *   <home>/install                 stands for app.asar/dsh (dsh + desktop host + built-ins)
 *   <home>/profiles/desktop        the Desktop profile the plugin manager installs into
 */

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { installRuntimeInterception, type RuntimeInterception } from '../src/profile-resolution/resolver.ts'
import { createRuntimeResolution, loadProfileDirectory, type RuntimeResolution } from '../src/profile.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function file(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

/** A bundle package that inserts its own row (how every TokensCowork plugin is shaped). */
function pluginBundle(dir: string, name: string, version: string, manifest: Record<string, unknown> = {}): void {
  file(join(dir, 'package.json'), JSON.stringify({
    name, version, type: 'module', main: './index.js',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    ...manifest,
  }))
  file(join(dir, 'cordis.patch.yml'), `- insert:\n    - id: ${name.replace(/\W/gu, '-')}\n      name: ${JSON.stringify(name)}\n      config: { version: '${version}' }\n`)
  file(join(dir, 'index.js'), `export const version = '${version}'\n`)
}

/** A bundle that only inserts rows for other packages. */
function rowsBundle(dir: string, name: string, rows: string[], manifest: Record<string, unknown>): void {
  file(join(dir, 'package.json'), JSON.stringify({
    name, version: '1.0.0', type: 'module', main: './index.js',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    ...manifest,
  }))
  file(join(dir, 'cordis.patch.yml'), `- insert:\n${rows.map(row => `    - id: ${row.replace(/\W/gu, '-')}\n      name: ${JSON.stringify(row)}\n`).join('')}`)
  file(join(dir, 'index.js'), 'export {}\n')
}

const PLUGIN = '@tokensapi/dsh-login'

function world(options: {
  shipped?: string
  installed?: string
  layout: 'own-bundle' | 'rows-dependency' | 'rows-peer'
  /** The real Desktop: dsh (the installation anchor) does not depend on the desktop host, so nothing the host declares is in the installation scope. */
  hostOutsideInstallScope?: boolean
}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'tcw-builtin-')))
  roots.push(root)
  const installDir = join(root, 'install')
  const hostName = '@deepseek-ai/dsh-desktop-host'
  const installDeps: Record<string, string> = options.hostOutsideInstallScope === true ? {} : { [hostName]: '*' }
  file(join(installDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.3', type: 'module', dependencies: installDeps }))
  const hostDir = join(installDir, 'node_modules', '@deepseek-ai', 'dsh-desktop-host')
  const bundles = [hostName]
  if (options.layout === 'own-bundle') {
    // The built-in plugin is a profile bundle of its own; the desktop host only carries it in the runtime tree.
    rowsBundle(hostDir, hostName, [], { dependencies: options.shipped === undefined ? {} : { [PLUGIN]: options.shipped } })
    bundles.push(PLUGIN)
  } else {
    // A product bundle (here: the desktop host) inserts the built-in row and declares the package.
    const declared = options.shipped === undefined ? {} : { [PLUGIN]: options.shipped }
    rowsBundle(hostDir, hostName, [PLUGIN], options.layout === 'rows-dependency'
      ? { dependencies: declared }
      : { peerDependencies: declared, dependencies: {} })
  }
  if (options.shipped !== undefined) pluginBundle(join(installDir, 'node_modules', PLUGIN), PLUGIN, options.shipped)
  const profileDir = join(root, 'profiles', 'desktop')
  const deps: Record<string, string> = {}
  if (options.installed !== undefined) {
    deps[PLUGIN] = options.installed
    pluginBundle(join(profileDir, 'node_modules', PLUGIN), PLUGIN, options.installed)
  }
  file(join(profileDir, 'package.json'), JSON.stringify({
    name: 'dsh-profile-desktop', private: true, dependencies: deps, dsh: { profile: { bundles } },
  }))
  const installAnchor = join(installDir, 'package.json')
  const load = async () => {
    const profile = loadProfileDirectory('dsh', profileDir, installAnchor)
    const resolution = await createRuntimeResolution({ installAnchor, home: root, profile })
    return { profile, resolution }
  }
  return { root, installDir, profileDir, load, tree: `${pathToFileURL(profileDir).href}/` }
}

function rowVersion(resolution: RuntimeResolution, tree: string): string | undefined {
  const registration: RuntimeInterception = installRuntimeInterception(resolution)
  try {
    const dir = registration.packageDir(PLUGIN, tree)
    return dir === undefined ? undefined : (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version: string }).version
  } finally {
    registration.dispose()
  }
}

function layerVersion(profile: Awaited<ReturnType<ReturnType<typeof world>['load']>>['profile']): string | undefined {
  const layer = profile.layers.find(item => item.packageName === PLUGIN)
  if (layer === undefined) return undefined
  return (JSON.parse(readFileSync(join(layer.packageDir, 'package.json'), 'utf8')) as { version: string }).version
}

describe('TokensCowork built-in plugin vs profile-installed copy', () => {
  it('own bundle: shipped 1.0.0, profile 1.1.0 — row code and (fork) bundle layer both from the profile', async () => {
    const w = world({ layout: 'own-bundle', shipped: '1.0.0', installed: '1.1.0' })
    const { profile, resolution } = await w.load()
    const result = { layer: layerVersion(profile), row: rowVersion(resolution, w.tree) }
    console.log('own-bundle shipped=1.0.0 installed=1.1.0', result)
    expect(result).toEqual({ layer: '1.1.0', row: '1.1.0' })
  })

  it('own bundle: app upgrade ships 1.2.0 while the profile holds 1.1.0 — the older profile copy still runs', async () => {
    const w = world({ layout: 'own-bundle', shipped: '1.2.0', installed: '1.1.0' })
    const { profile, resolution } = await w.load()
    const result = { layer: layerVersion(profile), row: rowVersion(resolution, w.tree) }
    console.log('own-bundle shipped=1.2.0 installed=1.1.0', result)
    expect(result.row).toBe('1.1.0')
  })

  it('own bundle: nothing installed in the profile — the shipped copy runs', async () => {
    const w = world({ layout: 'own-bundle', shipped: '1.0.0' })
    const { profile, resolution } = await w.load()
    const result = { layer: layerVersion(profile), row: rowVersion(resolution, w.tree) }
    console.log('own-bundle shipped=1.0.0 installed=-', result)
    expect(result.row).toBe('1.0.0')
  })

  it('real Desktop layout (dsh does not depend on the host): a built-in bundle inserting its own row still runs', async () => {
    // 2026-12-12 regression: without the self-insert rule every product plugin row was dropped silently.
    const w = world({ layout: 'own-bundle', shipped: '1.0.0', hostOutsideInstallScope: true })
    const { resolution } = await w.load()
    expect(resolution.bundlePlugins.map(plugin => plugin.name)).toContain(PLUGIN)
    expect(rowVersion(resolution, w.tree)).toBe('1.0.0')
  })

  it('real Desktop layout with a newer profile copy — the profile copy runs', async () => {
    const w = world({ layout: 'own-bundle', shipped: '1.0.0', installed: '1.1.0', hostOutsideInstallScope: true })
    const { profile, resolution } = await w.load()
    expect({ layer: layerVersion(profile), row: rowVersion(resolution, w.tree) }).toEqual({ layer: '1.1.0', row: '1.1.0' })
  })

  it('product bundle inserting the row and declaring it as a dependency — the shipped copy always wins', async () => {
    const w = world({ layout: 'rows-dependency', shipped: '1.0.0', installed: '1.1.0' })
    const { resolution } = await w.load()
    const row = rowVersion(resolution, w.tree)
    console.log('rows-dependency shipped=1.0.0 installed=1.1.0', { row })
    expect(row).toBe('1.0.0')
  })

  it('product bundle inserting the row and declaring it as a peer — the profile copy wins', async () => {
    const w = world({ layout: 'rows-peer', shipped: '1.0.0', installed: '1.1.0' })
    const { resolution } = await w.load()
    const row = rowVersion(resolution, w.tree)
    console.log('rows-peer shipped=1.0.0 installed=1.1.0', { row })
    expect(row).toBe('1.1.0')
  })
})
