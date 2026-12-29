/* ====================================================================
 * product：产品身份与组合
 * - 打包身份：产品名、应用标识（来自 .env，见 pipeline/package-env.mjs）、
 *   Electron 包名、安装包名、NSIS GUID（与 0.7.x 相同，升级直接替换旧版）
 * - 版本线：应用版本跟 product.json，而不是 dsh 运行时版本
 * - 关掉 DeepSeek 欢迎页 / 强制更新策略；生产更新源取 product.json
 * - 产品 bundle：只用 cordis patch 关掉官方遥测、远程配置、反馈上传、
 *   DeepSeek 账户与品牌行，不改上游源码
 * - 产品包进入工作区、Desktop Host 依赖与打包包集
 * ==================================================================== */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AnchorError, insertAfter, replaceOnce, requireOnce, requireText } from '../../pipeline/anchors.mjs'
import { builtinPackageDirs, builtinPackages, PRODUCT_PACKAGES } from '../../pipeline/paths.mjs'
import { localFeatures } from './local-features.mjs'

const desktop = 'apps/desktop'
const builder = `${desktop}/scripts/electron-builder-config.mjs`
const here = import.meta.dirname

/** Electron 用户数据目录按包名 / 产品名推导；两者都用产品名，与 0.7.x 的 %APPDATA%\TokensCowork 一致。 */
export function packageIdentity(source, product) {
  const name = product.product.name
  let text = replaceOnce(source, "    protocols: [{ name: 'DeepSeek Harness', schemes: ['dsh'] }],\n",
    // dsh:// 属于官方 DeepSeek Harness；本产品不注册，两者可以并存。
    '    protocols: [],\n', 'protocols')
  text = replaceOnce(text, '    extraMetadata: {\n      dshDesktopAppId: appId,',
    `    extraMetadata: {\n      name: '${name}',\n      dshDesktopAppId: appId,`, 'package name')
  text = replaceOnce(text, "    productName: 'DeepSeek Harness',", `    productName: '${name}',`, 'productName')
  text = replaceOnce(text, 'artifactName: `deepseek-harness-\\${version}', `artifactName: \`${name}-\\\${version}`, 'artifactName')
  text = replaceOnce(text, "NSMicrophoneUsageDescription: 'DeepSeek Harness uses", `NSMicrophoneUsageDescription: '${name} uses`, 'microphone usage')
  text = insertAfter(text, '    nsis: {\n',
    `      // Same NSIS GUID as TokensCowork 0.7.x, so the installer replaces that installation in place.\n      guid: '${product.product.windowsInstallerGuid}',\n`,
    'nsis guid')
  return replaceOnce(text,
    '  const policy = !packagesWindows && unsigned ? undefined : resolveDesktopPolicyEnvironment(env)',
    "  // TokensCowork: DSH_DESKTOP_MANDATORY_UPDATE_CONFIG=off ships no mandatory-update policy at all.\n"
    + "  const policy = env.DSH_DESKTOP_MANDATORY_UPDATE_CONFIG === 'off' || (!packagesWindows && unsigned)\n"
    + '    ? undefined : resolveDesktopPolicyEnvironment(env)',
    'mandatory policy')
}

/** 强制更新依赖 DeepSeek 的策略服务；off 时不带任何策略。 */
export function policySwitch(source) {
  return insertAfter(source, 'export function resolveDesktopPolicyEnvironment(environment) {\n',
    "  // TokensCowork: 'off' ships no mandatory-update policy (no DeepSeek policy service).\n"
    + "  if (environment.DSH_DESKTOP_MANDATORY_UPDATE_CONFIG === 'off') return undefined\n",
    'policy off switch')
}

// 仅在主进程提供强更状态接口时启动 Windows 预加载层。普通更新检查继续独立运行。
const policyFlag = '--tokenscowork-mandatory-ui'
const policyArgs = `hasPolicy && process.platform === 'win32' ? ['${policyFlag}'] : []`
const versionArg = '--tokenscowork-app-version='

function policyWindow(source) {
  let main = replaceOnce(source, 'function createWindow(preload: string, show = false, primary = false)',
    'function createWindow(preload: string, show = false, primary = false, hasPolicy = false)', 'window options')
  main = insertAfter(main, '    webPreferences: {\n      preload,\n',
    `      additionalArguments: ${policyArgs},\n`, 'policy flag')
  main = replaceOnce(main, 'createWindow(appPreload, false, true)', 'createWindow(appPreload, false, true, policyConfig !== undefined)', 'primary window')
  main = replaceOnce(main, '  mainWindow = createMainWindow()\n', '', 'defer window creation')
  main = replaceOnce(main, 'developmentPolicy === undefined ? undefined : JSON.parse(developmentPolicy)',
    "developmentPolicy === undefined || developmentPolicy === 'off' ? undefined : JSON.parse(developmentPolicy)", 'development policy')
  return insertAfter(main, '  const policyConfig = resolveDesktopPolicyConfig(policyInput, !app.isPackaged)\n',
    '  mainWindow = createMainWindow()\n', 'resolved policy')
}

function policyPreloadSpec(source) {
  const start = "it.each(['win32', 'darwin'] as const)('installs the embedded mandatory UI only in the Windows app document (%s)', async (platform) => {\n"
  return replaceOnce(source, start + '  vi.stubGlobal(\'process\', { ...process, platform })',
    `it('skips the status request on Windows without a configured policy', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32', argv: [] })
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  await import('../src/preload-app.ts')
  expect(installMandatoryUpdateOverlay).not.toHaveBeenCalled()
})

${start}  vi.stubGlobal('process', { ...process, platform, argv: ['${policyFlag}'] })`, 'mandatory UI tests')
}

/**
 * 上游要求构建版本延伸 dsh 运行时版本（应用版本 = dsh 版本）。产品有自己的版本线：
 * 构建版本改为延伸 product.json 的版本；运行时版本校验（verifyDesktopRuntime）不受影响。
 */
export function productVersionLine(source, product) {
  return replaceOnce(source,
    'export function validateDesktopBuildVersion(buildVersion, productVersion) {\n',
    'export function validateDesktopBuildVersion(buildVersion, productVersion) {\n'
    + `  // TokensCowork: builds extend the product version line, not the bundled dsh version.\n`
    + `  productVersion = '${product.product.version}'\n`,
    'build version base')
}

/** 生产更新源与官网下载地址都取 product.json，不再写死 DeepSeek 的 CDN。 */
export function updateOrigin(source, product) {
  const origin = new URL(product.officialBase.updates.origin).origin
  let text = replaceOnce(source, "    fixedOrigin: 'https://download.deepseek.com',",
    `    // TokensCowork: production feeds come from the product's own download origin.\n    fixedOrigin: '${origin}',`,
    'production origin')
  return text
}

export function noDeepSeekWelcome(source) {
  return replaceOnce(source, '  return !authentication.loggedIn && !authentication.hasApiKey\n',
    '  // TokensCowork: the TokensAPI login plugin gates inside the workspace; the DeepSeek welcome never opens.\n'
    + '  void authentication\n  return false\n',
    'needsWelcome')
}

export function noProtocolClaim(source) {
  return replaceOnce(source,
    "  } else if (app.isPackaged || process.env.DSH_DESKTOP_DEV_APP === '1') app.setAsDefaultProtocolClient('dsh')\n",
    '  } // TokensCowork: dsh:// belongs to the official DeepSeek Harness; this product never claims it.\n',
    'dsh protocol')
}

function desktopVersionDisplay(source, product) {
  // 开发模式的 app.getVersion() 是基座版本，仍供运行时兼容性判断使用。
  let main = insertAfter(source, 'app.setAppLogsPath()\n',
    `const tokensCoworkVersion = app.isPackaged ? app.getVersion() : '${product.product.version}'\n`, 'product display version')
  main = replaceOnce(main, `additionalArguments: ${policyArgs},`,
    `additionalArguments: ['${versionArg}' + tokensCoworkVersion, ...(${policyArgs})],`, 'desktop version argument')
  main = replaceOnce(main, 'locale.messages.aboutVersion, { version: app.getVersion() }',
    'locale.messages.aboutVersion, { version: tokensCoworkVersion }', 'about dialog version')
  return replaceOnce(main, 'applicationVersion: app.getVersion(),',
    'applicationVersion: tokensCoworkVersion,', 'native about panel version')
}

function desktopVersionSpec(source, product) {
  let spec = replaceOnce(source, `additionalArguments: enabled ? ['${policyFlag}'] : []`,
    `additionalArguments: ['${versionArg}' + harness.app.setAboutPanelOptions.mock.calls[0]![0].applicationVersion, ...(enabled ? ['${policyFlag}'] : [])]`, 'about version parity')
  spec = replaceOnce(spec, "new URL('./expected/about-panel.json', import.meta.url), 'utf8')) as Record<string, unknown>",
    `new URL('./expected/about-panel.json', import.meta.url), 'utf8')) as Record<string, { options: { applicationVersion: string } }>
    const expectedVersion = packaged ? '1.0.0' : '${product.product.version}'
    if (!packaged) expected[\`\${platform}:\${locale}\`]!.options.applicationVersion = expectedVersion`, 'about panel fixture version')
  return replaceOnce(spec, "detail: zh ? '版本 V1.0.0' : 'Version V1.0.0'",
    "detail: (zh ? '版本 V' : 'Version V') + expectedVersion", 'about dialog test version')
}

/** 让侧栏显示与设置、关于窗口相同的版本，宿主仍使用 DSH_CLIENT_VERSION 判断兼容性。 */
export function productVersionToHost(source) {
  return replaceOnce(source,
    '      environment: { ...hostEnvironment, DSH_CLIENT_VERSION: desktopClientVersion() },\n',
    '      environment: { ...hostEnvironment, DSH_CLIENT_VERSION: desktopClientVersion(), TOKENSCOWORK_VERSION: tokensCoworkVersion },\n',
    'host environment')
}

/** 产品 bundle 的清单：版本跟产品，只有 patch 层。 */
export function productBundleManifest(product) {
  return {
    name: product.officialBase.productBundle.package,
    version: product.product.version,
    private: true,
    description: 'TokensCowork product layer on the official DeepSeek Harness desktop: disables DeepSeek services by patch.',
    license: 'MIT',
    files: ['cordis.patch.yml'],
    dsh: { bundle: { patch: './cordis.patch.yml', listedByDefault: false } },
  }
}

export function hostDependencies(manifest, product) {
  const dependencies = { ...manifest.dependencies }
  for (const name of builtinPackages(product)) dependencies[name] = 'workspace:*'
  return { ...manifest, dependencies }
}

export function workspacePackages(source) {
  return insertAfter(source, '  - python/sdk-runtime\n',
    `  # TokensCowork: product packages (product bundle, built-in plugins, market).\n  - ${PRODUCT_PACKAGES}/*\n`,
    'workspace packages')
}

/** 产品包与 Desktop Host 一起打成本地 tarball，进入安装包运行时树（app.asar/dsh/node_modules）。 */
export function packageSet(source, product) {
  const hostPack = "      'apps/desktop-host',\n      'pack',\n      '--pack-destination',\n      buildPaths.packedDsh,\n    ], buildEnv, REPOSITORY_ROOT)\n"
  return insertAfter(source, hostPack,
    '    // TokensCowork: product bundle and built-in plugins join the Desktop package set as local tarballs.\n'
    + `    for (const product of ${JSON.stringify(builtinPackageDirs(product))}) {\n`
    + `      await executePreparation(['--dir', \`${PRODUCT_PACKAGES}/\${product}\`, 'pack', '--pack-destination', buildPaths.packedDsh],\n`
    + '        buildEnv, REPOSITORY_ROOT)\n    }\n',
    'package set')
}

/** 按「deepseek-harness-<版本>-<平台>」拼产物文件名的脚本。 */
const ARTIFACT_NAME_FILES = [
  `${desktop}/scripts/package-macos.ts`,
  `${desktop}/scripts/package-target.ts`,
  `${desktop}/scripts/desktop-build-version-discovery.ts`,
  `${desktop}/scripts/desktop-upload-plan.ts`,
  `${desktop}/scripts/retain-desktop-ci.ts`,
  'apps/desktop-publisher/src/desktop-publish-targets.ts',
  // The website and rollout scripts now use desktop-publish-targets.ts.
]

const bundleDir = product => `${PRODUCT_PACKAGES}/${product.officialBase.productBundle.directory}`

/**
 * 通用设置不提供更新通道：主页面拿不到通道桥，「更新通道」一行、切换提示和「当前版本」连点五次
 * 解锁 nightly 都不注册（上游在没有桌面通道桥时本来就这样，例如网页端）。谁收到哪个版本只由市场
 * 「版本发布」页决定。上游用例里验证通道行的那一条换成验证它不出现。
 */
export function noUpdateChannel(index, spec) {
  const text = replaceOnce(index,
    '  const channelBridge = carrier?.protocolVersion === 1 ? carrier.updates?.channels : undefined\n',
    `  // TokensCowork: no update channel choice; the market rollout page decides who gets which version.
  const channelBridge: NonNullable<NonNullable<typeof carrier>['updates']>['channels'] | undefined = undefined
`, 'update channel bridge')
  const start = "  it('removes the Desktop channel row and shell subscription when its plugin unloads'"
  const end = "  it('the nav label thunk follows the active locale without re-registration'"
  requireOnce(spec, start, 'channel row test')
  requireOnce(spec, end, 'next test')
  const from = spec.indexOf(start)
  const to = spec.indexOf(end)
  if (to < from) throw new AnchorError('channel row test：后一条用例出现在前面')
  const test = `  it('offers no update channel even when the Desktop bridge has one', async ({ mock, start }) => {
    const channels = { get: vi.fn(), set: vi.fn(), unlockNightly: vi.fn(), subscribe: vi.fn(() => () => {}) }
    vi.stubGlobal('dshDesktop', { protocolVersion: 1, updates: { channels,
      status: async () => ({ phase: 'idle' }), open: vi.fn(async () => {}), subscribe: () => () => {} } })
    onTestFinished(() => { vi.unstubAllGlobals() })
    const { c } = await client(mock, start)
    const items = c.ctx.slots.entries('settings.general.group.updates.item')
    expect(items.some(row => row.options.id === 'desktop-update-channel')).toBe(false)
    expect(c.ctx.slots.entries('shell.overlay').some(entry => entry.options.id === 'desktop-channel-toast')).toBe(false)
    expect(items.find(row => row.options.id === 'current-version')!.inject!().unlock).toBeUndefined()
    expect(channels.subscribe).not.toHaveBeenCalled()
  })

`
  return { index: text, spec: removeImports(spec.slice(0, from) + test + spec.slice(to)) }
}

// 换掉的那条用例是这三个类型导入的唯一使用者。
const removeImports = spec => [
  "import type { CurrentVersionRowInjected } from '../src/client/CurrentVersionRow.tsx'\n",
  "import type { DesktopChannelRowInjected, DesktopChannelToastInjected } from '../src/client/DesktopChannelRow.tsx'\n",
  "import type { DesktopChannelBridge } from '../src/types.ts'\n",
].reduce((text, line) => replaceOnce(text, line, '', 'channel test imports'), spec)

export default [
  ...localFeatures,
  {
    id: 'product.package-identity',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: { config: builder },
    apply: ({ config }, { product }) => ({ config: packageIdentity(config, product) }),
    why: '产品名、Electron 包名（决定用户数据目录）、安装包名、NSIS GUID 都是 TokensCowork，升级替换 0.7.x；不抢 dsh:// ；可关闭强制更新策略。',
    retireWhen: '不删除：产品身份。上游改动配置结构时随锚点更新。',
  },
  {
    id: 'product.publisher',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: { manifest: { path: `${desktop}/package.json`, json: true } },
    apply: ({ manifest }, { product }) => {
      if (manifest.author?.name === undefined) throw new Error('apps/desktop/package.json has no author.name')
      return { manifest: { ...manifest, author: { ...manifest.author, name: product.officialBase.publisher } } }
    },
    why: 'electron-builder 用 author.name 作 exe 的 CompanyName 与安装登记的发布者；上游写的是 DeepSeek 公司名（演练 48363490322 安装包属性里可见）。',
    retireWhen: '不删除：产品发布者。',
  },
  {
    id: 'product.artifact-names',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: Object.fromEntries(ARTIFACT_NAME_FILES.map((path, index) => [`f${index}`, path])),
    apply: (input, { product }) => Object.fromEntries(Object.entries(input).map(([key, text]) => {
      requireText(text, 'deepseek-harness-', key)
      return [key, text.split('deepseek-harness-').join(`${product.product.name}-`)]
    })),
    why: '打包、公证、构建号推算、上传与灰度脚本按安装包文件名找产物；文件名前缀随 artifactName 改为产品名（演练 48355512431 macOS 公证后按旧前缀找 DMG 失败）。',
    retireWhen: '上游改为从 electron-builder 配置读取产物名后删除。',
  },
  {
    id: 'product.policy-switch',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: {
      policy: `${desktop}/scripts/desktop-policy-environment.mjs`,
      main: `${desktop}/src/main.ts`,
      preload: `${desktop}/src/preload-app.ts`,
      spec: `${desktop}/tests/preload-app.spec.ts`,
      startup: `${desktop}/tests/main-startup.spec.ts`,
    },
    apply: ({ policy, main, preload, spec, startup }) => ({
      policy: policySwitch(policy),
      main: policyWindow(main),
      preload: replaceOnce(preload, "if (process.platform === 'win32') installMandatoryUpdateOverlay()",
        `if (process.platform === 'win32' && process.argv.includes('${policyFlag}')) installMandatoryUpdateOverlay()`, 'mandatory UI'),
      spec: policyPreloadSpec(spec),
      startup: insertAfter(startup, "describe('desktop main startup', () => {\n", `
  it.each([true, false])('matches Windows mandatory preload and IPC registration (policy=%s)', async (enabled) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    harness.app.isPackaged = true
    if (enabled) harness.embeddedPolicy = { origin: 'https://policy.example.com', allowedPageOrigins: ['https://downloads.example.com'] }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 0, data: { biz_code: 0, biz_data: null } })))
    await readyForUpdate()
    expect(harness.handlers.has(MANDATORY_IPC.status)).toBe(enabled)
    expect(harness.windows[0]!.options).toMatchObject({ webPreferences: { additionalArguments: enabled ? ['${policyFlag}'] : [] } })
  })
`, 'policy startup tests'),
    }),
    why: '强更策略关闭时主进程没有 mandatory-status 接口。由主进程按实际配置通知 Windows 预加载层是否需要强更界面。',
    retireWhen: '产品有了自己的强更服务（市场「版本发布」接管）后改为配置真实服务源。',
  },
  {
    id: 'product.settings-version',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: {
      main: `${desktop}/src/main.ts`,
      ipc: `${desktop}/src/ipc.ts`,
      preload: `${desktop}/src/preload-app.ts`,
      row: 'packages/client/ui-settings-general/src/client/CurrentVersionRow.tsx',
      startup: `${desktop}/tests/main-startup.spec.ts`,
      preloadSpec: `${desktop}/tests/preload-app.spec.ts`,
      rowSpec: 'packages/client/ui-settings-general/tests/components.client.spec.tsx',
    },
    apply: ({ main, ipc, preload, row, startup, preloadSpec, rowSpec }, { product }) => ({
      // 与 policy-switch 共用窗口参数。版本只经受限的主页面桥传入，不修改 DSH 的兼容性版本。
      main: desktopVersionDisplay(main, product),
      ipc: insertAfter(ipc, '  readonly protocolVersion: 1\n', '  readonly appVersion: string | undefined\n', 'desktop version API'),
      preload: insertAfter(preload, '    protocolVersion: 1,\n',
        `    appVersion: process.argv.findLast(arg => arg.startsWith('${versionArg}'))?.slice('${versionArg}'.length),\n`, 'desktop version bridge'),
      row: replaceOnce(row, '  const version = process.env.DSH_CLIENT_VERSION',
        `  const desktop = (globalThis as typeof globalThis & { dshDesktop?: { protocolVersion: number; appVersion?: string } }).dshDesktop
  const version = (desktop?.protocolVersion === 1 && desktop.appVersion) || process.env.DSH_CLIENT_VERSION`, 'settings version'),
      startup: desktopVersionSpec(startup, product),
      preloadSpec: insertAfter(preloadSpec, "vi.mock('../src/preload-mandatory-overlay.ts', () => ({ installMandatoryUpdateOverlay: vi.fn() }))\n",
        `
it('exposes the installed app version including the build suffix', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  vi.stubGlobal('process', { ...process, isMainFrame: true, argv: ['${versionArg}0.8.3-test.20261217.4'] })
  await import('../src/preload-app.ts')
  expect(electron.contextBridge.exposeInMainWorld).toHaveBeenCalledWith('dshDesktop',
    expect.objectContaining({ appVersion: '0.8.3-test.20261217.4' }))
})
`, 'version preload test'),
      rowSpec: insertAfter(rowSpec, "describe('current version', () => {\n",
        `  it('prefers the installed Desktop version over the runtime version', () => {
    vi.stubEnv('DSH_CLIENT_VERSION', '0.4.0-rc.1')
    vi.stubGlobal('dshDesktop', { protocolVersion: 1, appVersion: '0.8.3-test.20261217.4' })
    try {
      render(<CurrentVersionRow {...kit} t={(_key, params) => String(params?.version)} useChannel={inactiveUseChannel} />)
      expect(screen.getByText('0.8.3-test.20261217.4')).toBeTruthy()
    } finally { vi.unstubAllGlobals() }
  })
`, 'settings version test'),
    }),
    why: '通用设置、关于窗口和侧栏统一显示产品版本。开发版读取 product.json，安装版读取 app.getVersion()，保留完整预发布后缀。网页继续显示客户端构建版本。',
    retireWhen: '上游通用设置支持独立的桌面产品版本后删除。复查正式版与演练版、网页回退及连续五次点击解锁更新渠道。',
  },
  {
    id: 'product.no-update-channel',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: {
      index: 'packages/client/ui-settings-general/src/client/index.ts',
      spec: 'packages/client/ui-settings-general/tests/apply.client.spec.ts',
    },
    apply: ({ index, spec }) => noUpdateChannel(index, spec),
    why: '谁收到哪个版本由市场「版本发布」页（范围、比例、先发与暂缓名单）决定，应用里的更新通道选择与之重复；用户 2026-12-22 定为去掉（「我觉得这个更新通道 我们这边tokenscowork需要吗」→「Remove the channel」）。',
    retireWhen: '不删除：产品不提供更新通道选择。',
  },
  {
    id: 'product.version-line',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: { version: `${desktop}/scripts/desktop-build-version.mjs` },
    apply: ({ version }, { product }) => ({ version: productVersionLine(version, product) }),
    why: '上游应用版本等于 dsh 版本（0.2.x），会低于现装的 0.7.x；产品版本线是 0.8.0 起，更新源按它比较。',
    retireWhen: '不删除：产品版本线。',
  },
  {
    id: 'product.update-origin',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: { updates: 'apps/desktop-publisher/src/desktop-auto-update-environment.mjs' },
    apply: ({ updates }, { product }) => ({ updates: updateOrigin(updates, product) }),
    why: '官方生产更新源写死 download.deepseek.com；产品用自己的下载源（product.json officialBase.updates.origin，服务端由市场提供更新清单）。',
    retireWhen: '不删除：产品更新源。',
  },
  {
    id: 'product.no-deepseek-welcome',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: { welcome: `${desktop}/src/welcome-api.ts`, startup: `${desktop}/tests/main-startup.spec.ts` },
    apply: ({ welcome, startup }) => {
      // 保留上游欢迎页分支的全部断言，同时单独验证产品在未登录时直接进入工作区。
      const scenario = "  it.each([\n    ['darwin', 'Command+,'],\n    ['win32', 'Control+,'],\n"
        + "  ] as const)('gates Settings menu availability across welcome, workspace, window restore, sign-out, and mandatory updates (%s)', async (platform, expectedAccelerator) => {\n"
      const quitScenario = "  it.each(['hidden', 'minimized', 'destroyed'])('restores only a destroyed welcome window after cancelling quit (%s)', async (state) => {\n"
      // 仅在依赖欢迎窗口的原生用例内恢复官方判断，afterEach 会清理 spy。
      const useWelcome = "    vi.spyOn(await import('../src/welcome-api.ts'), 'needsWelcome').mockImplementation(auth => !auth.loggedIn && !auth.hasApiKey)\n"
      const withQuitScenario = insertAfter(startup, quitScenario, useWelcome, 'upstream welcome quit scenario')
      return {
        welcome: noDeepSeekWelcome(welcome),
        startup: replaceOnce(withQuitScenario, scenario, `  it('enters the TokensCowork workspace without a DeepSeek account or key', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    await import('../src/main.ts')
    await harness.preparing.promise
    harness.prepared.resolve()
    await harness.hostStarted.promise
    const host = harness.hosts[0]!
    host.fetch.mockResolvedValueOnce(Response.json({ loggedIn: false, hasApiKey: false, writable: true, localePreference: null, themePreference: 'system' }))
    host.ready.resolve()
    await harness.navigated.promise
    await invoke(DESKTOP_IPC.shortcutsGet, 'app', [
      { id: 'settings.open', defaults: { 'desktop:windows': { code: 'Comma', modifiers: ['primary'] } } },
    ])
    await vi.waitFor(() => { expect(applicationMenuItems().find(item => item.id === 'dsh-settings-open')?.enabled).toBe(true) })
    expect(harness.windows).toHaveLength(1)
  })

${scenario}${useWelcome}`, 'upstream welcome scenario'),
      }
    },
    why: '首次启动不出现「登录 DeepSeek / 官方 Key」欢迎页，由内置的 TokensAPI 登录插件在工作区里接管。',
    retireWhen: '上游欢迎页可由产品配置关闭后改用配置。',
  },
  {
    id: 'product.version-to-host',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: { main: `${desktop}/src/main.ts` },
    apply: ({ main }) => ({ main: productVersionToHost(main) }),
    why: '侧栏品牌显示产品版本：宿主环境里只有 dsh 自己的 DSH_CLIENT_VERSION，产品版本（安装版取 app.getVersion()，开发版取 product.json）经 TOKENSCOWORK_VERSION 交给宿主，品牌插件的宿主半边转给页面。',
    retireWhen: '上游给插件提供应用版本（宿主服务或客户端接口）后改用它。',
  },
  {
    id: 'product.no-protocol-claim',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: { main: `${desktop}/src/main.ts` },
    apply: ({ main }) => ({ main: noProtocolClaim(main) }),
    why: 'dsh:// 归官方 DeepSeek Harness；本产品的功能不依赖它，不抢注，两个应用可并存。',
    retireWhen: '产品需要自己的协议（如 tokenscowork://）时改为注册该协议。',
  },
  {
    id: 'product.remote-connection',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: {
      client: 'packages/client/remote-connection/src/client/index.ts',
      spec: 'packages/client/remote-connection/tests/apply.client.spec.ts',
    },
    apply: ({ client, spec }) => ({
      client: replaceOnce(client, "  if ('dshDesktop' in globalThis) return\n", '', 'Desktop remote connection settings'),
      spec: replaceOnce(spec, `  it('keeps the Remote mounted without registering settings or polling in Desktop', async () => {
    vi.stubGlobal('dshDesktop', { protocolVersion: 1 })
    onTestFinished(() => { vi.unstubAllGlobals() })
    const call = vi.fn<ConnectionHandle['rpc']['call']>()
    const { ctx, slots } = await bench(call)
    expect(slots.entries('settings.section')).toHaveLength(0)
    expect(slots.entries('shell.overlay')).toHaveLength(0)
    expect(call).not.toHaveBeenCalled()`, `  it('shows Desktop settings without granting pairing access or creating an invitation', async () => {
    vi.stubGlobal('dshDesktop', { protocolVersion: 1 })
    onTestFinished(() => { vi.unstubAllGlobals() })
    const call = vi.fn<ConnectionHandle['rpc']['call']>(async () => ({
      ok: true, value: { url: 'http://127.0.0.1:5432/', availability: 'unreachable-host', loginUrlAllowed: true, ticket: 'none', pollIntervalMs: 60_000 },
    }))
    const { ctx, slots } = await bench(call, undefined, false)
    expect(slots.entries('settings.section').map(entry => entry.options.id)).toEqual(['remote-connection'])
    expect(slots.entries('shell.overlay').map(entry => entry.options.id)).toEqual(['remote-connection-copy'])
    await vi.waitFor(() => { expect(call.mock.calls.map(([, endpoint]) => endpoint)).toEqual(['remoteConnection/status']) })`, 'Desktop remote connection test'),
    }),
    why: '桌面端默认显示「远程连接」，沿用现有登录和配对权限。主机仍只监听本机地址。',
    retireWhen: '上游桌面端默认显示同一入口且保留配对鉴权时，移除覆盖并复测本机地址限制。',
  },
  {
    id: 'product.bundle',
    phase: 'prepare',
    upstream: ['product'],
    kind: 'customization',
    files: ({ product }) => ({
      auxiliarySpec: { path: 'packages/llm/auxiliary-model/tests/tokenscowork-auxiliary.spec.ts', optional: true },
      manifest: { path: `${bundleDir(product)}/package.json`, json: true, optional: true },
      patch: { path: `${bundleDir(product)}/cordis.patch.yml`, optional: true },
    }),
    apply: (_input, { product }) => ({
      auxiliarySpec: readFileSync(resolve(here, 'tokenscowork-auxiliary.spec.ts'), 'utf8'),
      manifest: productBundleManifest(product),
      patch: readFileSync(resolve(here, 'desktop-product.cordis.patch.yml'), 'utf8'),
    }),
    why: '用 patch 关掉官方 14 行 DeepSeek 服务（遥测、产品分析、会话遥测、会话日志上报、插件清单上报、远程配置、反馈上传、官方推荐、DeepSeek 账户与品牌），不改上游源码。',
    retireWhen: '每次跟上游复核新增的 DeepSeek 服务行；不删除。',
  },
  {
    id: 'product.host-dependencies',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: { manifest: { path: 'apps/desktop-host/package.json', json: true } },
    apply: ({ manifest }, { product }) => ({ manifest: hostDependencies(manifest, product) }),
    why: '内置插件与产品 bundle 经 Desktop Host 依赖进入签名的运行时树（app.asar/dsh/node_modules）。',
    retireWhen: '不删除：内置插件的随附方式。',
  },
  {
    id: 'product.workspace',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: { workspace: 'pnpm-workspace.yaml' },
    apply: ({ workspace }) => ({ workspace: workspacePackages(workspace) }),
    why: '产品包作为 pnpm 工作区包参与安装与打包。',
    retireWhen: '不删除。',
  },
  {
    id: 'product.package-set',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: { target: `${desktop}/scripts/package-target.ts` },
    apply: ({ target }, { product }) => ({ target: packageSet(target, product) }),
    why: 'Desktop 打包只打 Host 与官方包；产品包要与 Host 一起打成本地 tarball 才能进入安装包。',
    retireWhen: '不删除。',
  },
]
