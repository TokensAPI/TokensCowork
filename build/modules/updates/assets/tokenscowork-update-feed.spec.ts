// TokensCowork (T0129): the feed request carries the TokensAPI Key and the UI language, the
// downloads never do, the differential download uses single ranges, and release notes reach the
// update state. Runs on the staged sources with `node build/build.mjs check`.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { RequestOptions } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppUpdater } from 'electron-updater'
import type { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DesktopUpdateProvider, installDesktopUpdateProvider } from '../src/updates/electron-updater/provider.ts'
import { releaseNotesText, setTokensCoworkFeedLocale } from '../src/updates/electron-updater/tokenscowork-feed.ts'

const FEED = 'version: 0.8.1\nfiles:\n  - url: TokensCowork-0.8.1-win-x64.exe\n    sha512: ZmFrZQ==\n    size: 4\n'
  + 'releaseNotes: "### 新功能\\n- 增量更新"\n'

function updaterFor(url: string, captured: RequestOptions[], runtime: Record<string, unknown>[]) {
  const executor = {
    request: vi.fn(async (options: RequestOptions) => { captured.push(options); return FEED }),
  } as object as ElectronHttpExecutor
  return {
    channel: 'stable',
    isAddNoCacheQuery: false,
    app: { whenReady: async () => {} },
    clientPromise: null as Promise<DesktopUpdateProvider> | null,
    configOnDisk: { value: Promise.resolve({ provider: 'generic' as const, url }) },
    stagingUserIdPromise: { value: Promise.resolve('11111111-2222-5333-8444-555555555555') },
    createProviderRuntimeOptions: () => ({ isUseMultipleRangeRequest: true, platform: 'win32' as const, executor }),
    async getUpdateInfoAndProvider() {
      const provider = await this.clientPromise
      if (provider === null) throw new Error('missing provider')
      runtime.push({ ...(provider as unknown as { runtimeOptions: Record<string, unknown> }).runtimeOptions })
      return { info: await provider.getLatestVersion(), provider }
    },
  }
}

const metadata = () => ({ configVersion: '1' as const, channel: 'stable' as const, channelSource: 'default' as const,
  clientVersion: '0.8.0', bundledDshVersion: '0.2.3-alpha.4', platform: 'win32' as const, arch: 'x64' })

describe('TokensCowork feed identity', () => {
  const previousHome = process.env.DSH_HOME
  let home: string | undefined
  afterEach(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    if (home !== undefined) rmSync(home, { recursive: true, force: true })
    setTokensCoworkFeedLocale(() => undefined)
  })

  it('sends the Key from the Harness credentials and the UI language on the feed YAML request only', async () => {
    home = mkdtempSync(join(tmpdir(), 'tcw-feed-'))
    writeFileSync(join(home, '.credentials.yaml'), 'version: 1\nrefs:\n  TOKENSAPI_API_KEY: "sk-feed-fixture-123"\n')
    process.env.DSH_HOME = home
    setTokensCoworkFeedLocale(() => 'en')
    const captured: RequestOptions[] = []
    const runtime: Record<string, unknown>[] = []
    const updater = updaterFor('https://download.tokensapi.ai/dsh-desk/feeds/win-x64/', captured, runtime)
    installDesktopUpdateProvider(updater as object as AppUpdater, metadata)
    const { info, provider } = await updater.getUpdateInfoAndProvider()
    expect(captured[0]?.path).toMatch(/^\/dsh-desk\/feeds\/win-x64\/stable\.yml/u)
    expect(captured[0]?.headers).toMatchObject({
      authorization: 'Bearer sk-feed-fixture-123',
      'x-client-locale': 'en',
      'x-client-device-id': '11111111-2222-5333-8444-555555555555',
    })
    // GitHub release storage refuses multi-range requests (501); single ranges keep the differential download.
    expect(runtime[0]?.isUseMultipleRangeRequest).toBe(false)
    // The installer download goes out without the feed headers (electron-updater's own request headers only).
    const [file] = provider.resolveFiles(info)
    expect(file?.url.href).toBe('https://download.tokensapi.ai/dsh-desk/feeds/win-x64/TokensCowork-0.8.1-win-x64.exe')
    expect(JSON.stringify((provider as unknown as { requestHeaders: unknown }).requestHeaders ?? null)).not.toContain('sk-feed-fixture')
    expect(releaseNotesText(info.releaseNotes)).toBe('新功能\n• 增量更新')
  })

  it('sends no Key without credentials or to a plain-http remote feed', async () => {
    home = mkdtempSync(join(tmpdir(), 'tcw-feed-'))
    process.env.DSH_HOME = home
    const captured: RequestOptions[] = []
    const first = updaterFor('https://download.tokensapi.ai/dsh-desk/feeds/win-x64/', captured, [])
    installDesktopUpdateProvider(first as object as AppUpdater, metadata)
    await first.getUpdateInfoAndProvider()
    expect(captured[0]?.headers).not.toHaveProperty('authorization')
    expect(captured[0]?.headers).not.toHaveProperty('x-client-locale')

    writeFileSync(join(home, '.credentials.yaml'), 'version: 1\nrefs:\n  TOKENSAPI_API_KEY: sk-feed-fixture-123\n')
    const second = updaterFor('http://updates.example.com/dsh-desk/feeds/win-x64/', captured, [])
    installDesktopUpdateProvider(second as object as AppUpdater, metadata)
    await second.getUpdateInfoAndProvider()
    expect(captured[1]?.headers).not.toHaveProperty('authorization')
  })
})
