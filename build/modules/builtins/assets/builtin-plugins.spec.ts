/** TokensCowork: the newer of the shipped and the profile copy of a built-in plugin wins. */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { reconcileBuiltinPlugins } from '../src/builtin-plugins.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const NAME = '@tokensapi/dsh-login'

function pkg(dir: string, version: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: NAME, version }))
}

function world(options: { shipped: string; installed?: string; bundles?: string[] }) {
  const root = mkdtempSync(join(tmpdir(), 'tcw-builtins-'))
  roots.push(root)
  const runtime = join(root, 'app.asar', 'dsh', 'node_modules')
  pkg(join(runtime, NAME), options.shipped)
  const profile = join(root, 'profiles', 'desktop')
  mkdirSync(profile, { recursive: true })
  const dependencies: Record<string, string> = {}
  if (options.installed !== undefined) {
    dependencies[NAME] = options.installed
    pkg(join(profile, 'node_modules', NAME), options.installed)
  }
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'p', private: true, dependencies, dsh: { profile: { bundles: options.bundles ?? ['@deepseek-ai/dsh-base', NAME] } },
  }))
  const manifest = () => JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>
    dsh: { profile: { bundles: string[] } }
  }
  return { runtime, profile, manifest, reconcile: () => reconcileBuiltinPlugins(profile, runtime, [NAME]) }
}

describe('reconcileBuiltinPlugins', () => {
  it('keeps a profile copy that is newer than the shipped one (online update survives an application upgrade)', () => {
    const w = world({ shipped: '0.1.14', installed: '0.1.15' })
    expect(w.reconcile()).toEqual([{ name: NAME, shipped: '0.1.14', installed: '0.1.15', action: 'kept-profile' }])
    expect(w.manifest().dependencies[NAME]).toBe('0.1.15')
    expect(existsSync(join(w.profile, 'node_modules', NAME))).toBe(true)
  })

  it('removes a profile copy once the application ships a newer version', () => {
    const w = world({ shipped: '0.1.16', installed: '0.1.15' })
    expect(w.reconcile()[0]?.action).toBe('removed-older-profile')
    expect(w.manifest().dependencies[NAME]).toBeUndefined()
    expect(w.manifest().dsh.profile.bundles).toContain(NAME)
    expect(existsSync(join(w.profile, 'node_modules', NAME))).toBe(false)
  })

  it('removes a profile copy equal to the shipped version', () => {
    const w = world({ shipped: '0.1.15', installed: '0.1.15' })
    expect(w.reconcile()[0]?.action).toBe('removed-older-profile')
  })

  it('selects a newly shipped built-in once and respects a later removal', () => {
    const w = world({ shipped: '0.1.14', bundles: ['@deepseek-ai/dsh-base'] })
    expect(w.reconcile()[0]?.action).toBe('selected')
    expect(w.manifest().dsh.profile.bundles).toEqual(['@deepseek-ai/dsh-base', NAME])
    const manifest = w.manifest()
    manifest.dsh.profile.bundles = ['@deepseek-ai/dsh-base']
    writeFileSync(join(w.profile, 'package.json'), JSON.stringify(manifest))
    expect(w.reconcile()[0]?.action).toBe('shipped')
    expect(w.manifest().dsh.profile.bundles).toEqual(['@deepseek-ai/dsh-base'])
  })
})
