import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { BundleInfo, ChangeResult } from '@deepseek-ai/dsh-plugin-manager'
import type { CatalogSnapshot } from '../src/contracts/index.js'
import { createHostCompatibilityCheck } from '../src/install/compatibility.js'
import { MarketInstallService, type MarketNpmPackageVerification, type MarketPluginManager } from '../src/install/service.js'

/**
 * TokensCowork: the Market marks what the Host would refuse before anyone clicks install, with the Host's own
 * `evaluatePluginCompatibility` (the real one from @deepseek-ai/dsh-app-boot, pinned to the 0.2.3 runtime here).
 */

const RUNTIME = '0.2.3-alpha.4'
const profileDir = mkdtempSync(join(tmpdir(), 'market-compatibility-'))
afterAll(() => { rmSync(profileDir, { recursive: true, force: true }) })
const profile = () => ({ name: 'desktop', dir: profileDir })
const signal = () => new AbortController().signal
const check = createHostCompatibilityCheck(undefined, RUNTIME)

/** A registry manifest as the 0.2.1-era plugins publish it: DSH peers capped at 0.2.1, all marked optional. */
function manifest(name: string, version: string, range: string): Record<string, unknown> {
  return {
    name,
    version,
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    peerDependencies: { '@deepseek-ai/dsh-app-boot': range, '@deepseek-ai/dsh-client-ui-primitives': range, react: '>=18' },
    peerDependenciesMeta: { '@deepseek-ai/dsh-app-boot': { optional: true }, '@deepseek-ai/dsh-client-ui-primitives': { optional: true } },
  }
}

const OLD = '>=0.2.0 <=0.2.1-rc.2'
const CURRENT = '>=0.2.3-alpha.4 <0.3.0-0'
const registry: Record<string, Record<string, unknown> | Error> = {
  '@tokensapi/media-generation': manifest('@tokensapi/media-generation', '0.3.15', OLD),
  '@tokensapi/connect': manifest('@tokensapi/connect', '0.4.0', CURRENT),
  '@tokensapi/unreachable': new Error('registry timed out'),
}

function verifier() {
  return {
    verify: vi.fn(async (candidate: { packageName?: string }): Promise<MarketNpmPackageVerification> => {
      const answer = registry[candidate.packageName ?? '']
      if (answer === undefined) throw new Error('unknown package')
      if (answer instanceof Error) throw answer
      return { version: answer.version as string, manifest: answer }
    }),
  }
}

function item(name: string, latestVersion: string): CatalogSnapshot['items'][number] {
  const id = name.split('/').at(-1) as string
  return {
    id,
    name: id,
    displayName: id,
    summary: 'fixture',
    latestVersion,
    package: { registry: 'tokenscowork', name },
    provenance: { sourceRecordId: 'source-1', providerId: 'com.tokensapi.plugins', itemId: id },
  }
}

function snapshot(): CatalogSnapshot {
  return {
    schemaVersion: '1.0.0',
    source: {
      sourceRecordId: 'source-1',
      providerId: 'com.tokensapi.plugins',
      adapterId: 'market.standard-http-v1',
      registrationKind: 'user-added',
      fetchedAt: '2026-12-14T00:00:00.000Z',
      finalUrl: 'https://market.tokensapi.ai/v1/plugins',
    },
    items: [
      item('@tokensapi/media-generation', '0.3.15'),
      item('@tokensapi/connect', '0.4.0'),
      item('@tokensapi/unreachable', '1.0.0'),
    ],
    page: {},
  }
}

function bundle(name: string, version: string): BundleInfo {
  return {
    name, official: false, availability: 'profile', version, enabled: true, installed: true,
    optional: false, removable: true, rows: [], overrides: [],
  }
}

function manager(bundles: BundleInfo[] = []) {
  const applied = (target: string): ChangeResult => ({ changed: true, application: 'applied', stage: 'install', target })
  const fake = {
    listBundles: vi.fn(async () => [...bundles]),
    listPlugins: vi.fn(async () => []),
    installBundle: vi.fn(async (spec: string) => ({ ...applied(spec), bundle: spec.slice(0, spec.lastIndexOf('@')), version: spec.slice(spec.lastIndexOf('@') + 1) })),
    setBundleEnabled: vi.fn(async (name: string) => applied(name)),
    removeBundle: vi.fn(async (name: string) => applied(name)),
  }
  const contract: MarketPluginManager = fake
  void contract
  return fake
}

describe('the Host compatibility rule, reused', () => {
  it('refuses DSH peers capped below the runtime even when marked optional, and passes current ones', async () => {
    await expect(check(registry['@tokensapi/media-generation'] as object, profileDir)).resolves.toEqual({
      version: '0.3.15',
      runtimeVersion: RUNTIME,
      requirements: { '@deepseek-ai/dsh-app-boot': OLD, '@deepseek-ai/dsh-client-ui-primitives': OLD },
    })
    await expect(check(registry['@tokensapi/connect'] as object, profileDir)).resolves.toBeUndefined()
  })

  it('honours the exact-version exemption the profile granted, as the installation does', async () => {
    const exempted = mkdtempSync(join(tmpdir(), 'market-compatibility-exempt-'))
    try {
      writeFileSync(join(exempted, 'compatibility.json'), JSON.stringify({ '@tokensapi/media-generation@0.3.15': [RUNTIME] }))
      await expect(check(registry['@tokensapi/media-generation'] as object, exempted)).resolves.toBeUndefined()
    } finally {
      rmSync(exempted, { recursive: true, force: true })
    }
  })
})

describe('catalog compatibility marks', () => {
  it('marks only the incompatible item, leaves an unreadable one unknown, and caches the answers', async () => {
    const verify = verifier()
    const logFailure = vi.fn()
    const service = new MarketInstallService(profile, manager(), verify, { checkCompatibility: check, logFailure })

    const marks = await service.catalogIncompatibility(snapshot(), signal())
    expect(Object.keys(marks)).toEqual(['media-generation'])
    expect(marks['media-generation']).toMatchObject({ version: '0.3.15', runtimeVersion: RUNTIME })
    // A Registry failure is "not known", never "incompatible"; it is logged for the Desktop log.
    expect(marks).not.toHaveProperty('unreachable')
    expect(marks).not.toHaveProperty('connect')
    expect(logFailure).toHaveBeenCalledWith(expect.stringContaining('@tokensapi/unreachable'))

    await service.catalogIncompatibility(snapshot(), signal())
    // Answers are cached per version; only the failed lookup waits for its short retry window.
    expect(verify.verify).toHaveBeenCalledTimes(3)
    service.dispose()
  })

  it('marks nothing without the Host rule', async () => {
    const service = new MarketInstallService(profile, manager(), verifier())
    await expect(service.catalogIncompatibility(snapshot(), signal())).resolves.toEqual({})
    service.dispose()
  })
})

describe('install and update keep refusing an incompatible target', () => {
  it('uses the desktop host installation method only after a verified preview', async () => {
    const official = manager()
    const installProductBundle = vi.fn(official.installBundle.getMockImplementation()!)
    const service = new MarketInstallService(profile, { ...official, installProductBundle }, verifier(), { checkCompatibility: check })
    service.observeCatalog(snapshot())
    const preview = await service.previewInstall('source-1', 'connect', signal())
    expect(installProductBundle).not.toHaveBeenCalled()
    await service.executePreview(preview.intent, signal())
    expect(installProductBundle).toHaveBeenCalledExactlyOnceWith('@tokensapi/connect@0.4.0', {
      enabled: true, saveExact: true, registry: 'https://registry.npmjs.org/',
    })
    expect(official.installBundle).not.toHaveBeenCalled()
    service.dispose()
  })

  it('refuses the install preview for an incompatible item and installs a compatible one', async () => {
    const official = manager()
    const service = new MarketInstallService(profile, official, verifier(), { checkCompatibility: check })
    service.observeCatalog(snapshot())

    await expect(service.previewInstall('source-1', 'media-generation', signal())).rejects.toMatchObject({
      code: 'incompatible-version',
      message: expect.stringContaining(`requires DSH ${OLD}`),
    })
    const preview = await service.previewInstall('source-1', 'connect', signal())
    await service.executePreview(preview.intent, signal())
    expect(official.installBundle.mock.calls.map(call => call[0])).toEqual(['@tokensapi/connect@0.4.0'])
    // An unreadable target is not refused here: the installation decides, as before.
    await expect(service.previewInstall('source-1', 'unreachable', signal())).rejects.not.toMatchObject({ code: 'incompatible-version' })
    service.dispose()
  })

  it('does not offer an update to a version the Host refuses, and refuses its preview', async () => {
    const official = manager([bundle('@tokensapi/media-generation', '0.3.10'), bundle('@tokensapi/connect', '0.3.0')])
    const service = new MarketInstallService(profile, official, verifier(), { checkCompatibility: check })
    const installations = await service.listInstallations(signal())
    const targets = new Map([
      ['@tokensapi/media-generation', { packageRegistry: 'tokenscowork' as const, itemId: 'media-generation', latestVersion: '0.3.15' }],
      ['@tokensapi/connect', { packageRegistry: 'tokenscowork' as const, itemId: 'connect', latestVersion: '0.4.0' }],
    ])

    const checked = await service.checkUpdates(installations, targets, signal())
    expect(checked.find(view => view.packageName === '@tokensapi/media-generation')).toMatchObject({
      updateStatus: 'incompatible', updateVersion: '0.3.15', updateIncompatible: { version: '0.3.15', runtimeVersion: RUNTIME },
    })
    expect(checked.find(view => view.packageName === '@tokensapi/connect')).toMatchObject({ updateStatus: 'available', updateVersion: '0.4.0' })

    const authorize = async () => targets.get('@tokensapi/media-generation')
    await expect(service.previewUpdate('@tokensapi/media-generation', signal(), authorize)).rejects.toMatchObject({ code: 'incompatible-version' })
    // The update removes the installed version first; a refused target never gets that far.
    expect(official.removeBundle).not.toHaveBeenCalled()
    service.dispose()
  })
})
