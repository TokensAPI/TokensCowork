/* ====================================================================
 * updates：官方 electron-updater 接我们的更新源（市场 /dsh-desk/feeds，T0127）
 * - yml 请求（只有它）带 Authorization: Bearer <TokensAPI Key>（账号 / 组织灰度）与
 *   x-client-locale（更新说明语言）；安装包 / blockmap 下载不带——它们去 GitHub / CDN。
 *   Key 每次检查从 Harness 凭据（登录插件写的 refs.TOKENSAPI_API_KEY）现读，取不到就不带；
 *   只发往 https 或本机地址。绝不放进 autoUpdater.requestHeaders（会随下载发出去）。
 * - 差分下载用单段 Range：GitHub Release 存储对多段 Range 回 501，官方写死的多段模式
 *   在 GitHub 上必然退回全量。单段模式下更新器复用第一次 302 后的签名地址（约 1 小时有效），
 *   极慢网络超过时效时差分失败，electron-updater 自动退回全量下载（仍能更新，只是不省流量）。
 * - 更新对话框显示 yml 的 releaseNotes（纯文本）；有说明时，状态角标点进来也先给确认框。
 * - Windows 未签名构建也带更新源（app-update.yml + stable.yml）：证书（T0128）到位前 0.8.x 照样能
 *   自动更新；未签名时安装包不做发布者校验，签名后更新器自动按证书发布者校验。
 * ==================================================================== */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { insertAfter, replaceOnce } from '../../pipeline/anchors.mjs'

const assets = resolve(import.meta.dirname, 'assets')
const asset = name => readFileSync(resolve(assets, name), 'utf8')
const desktop = 'apps/desktop'
const updates = `${desktop}/src/updates/electron-updater`

export function providerIdentity(source) {
  let text = insertAfter(source, "import type { DesktopUpdateConfigVersion } from '../../update-settings.ts'\n",
    "import { tokensCoworkFeedHeaders } from './tokenscowork-feed.ts'\n", 'import')
  text = replaceOnce(text, '    return super.httpRequest(url, { ...headers, ...feedHeaders }, cancellationToken)\n',
    '    // TokensCowork: TokensAPI Key (account rollout) and UI language (release notes), on feed YAML requests only.\n'
    + '    return super.httpRequest(url, { ...headers, ...feedHeaders, ...tokensCoworkFeedHeaders(url) }, cancellationToken)\n',
    'feed request headers')
  return replaceOnce(text, '      owner.createProviderRuntimeOptions(),\n',
    '      // TokensCowork: GitHub release storage answers multi-range requests with 501; single ranges keep the\n'
    + '      // differential download working (each range re-requests the first redirect\'s signed URL).\n'
    + '      { ...owner.createProviderRuntimeOptions(), isUseMultipleRangeRequest: false },\n',
    'runtime options')
}

export function stateNotes(source) {
  return replaceOnce(source, '  readonly version?: string\n  readonly message?: string\n',
    '  readonly version?: string\n'
    + '  /** TokensCowork: plain-text release notes of an available version, from the feed (main process only). */\n'
    + '  readonly releaseNotes?: string\n'
    + '  readonly message?: string\n',
    'DesktopUpdateState')
}

export function coordinatorNotes(source) {
  let text = insertAfter(source, "import { discardDesktopUpdate } from './updates/electron-updater/discard.ts'\n",
    "import { releaseNotesText } from './updates/electron-updater/tokenscowork-feed.ts'\n", 'import')
  return replaceOnce(text,
    "      return this.setState(this.candidate === undefined ? { phase: 'idle' } : { phase: 'available', version })\n",
    '      // TokensCowork: the feed\'s release notes travel with the available state for the update dialog.\n'
    + '      const releaseNotes = releaseNotesText(result.updateInfo.releaseNotes)\n'
    + "      return this.setState(this.candidate === undefined ? { phase: 'idle' }\n"
    + "        : { phase: 'available', version, ...(releaseNotes === undefined ? {} : { releaseNotes }) })\n",
    'available state')
}

export function mainNotes(source) {
  let text = insertAfter(source, "import { DesktopUpdateDialog, type UpdateDialogOptions } from './update-dialog.ts'\n",
    "import { setTokensCoworkFeedLocale } from './updates/electron-updater/tokenscowork-feed.ts'\n", 'import')
  text = insertAfter(text,
    'function currentDesktopLocale(): ReturnType<typeof resolveDesktopLocale> {\n'
    + '  return resolveDesktopLocale(windowsLanguage ?? app.getLocale())\n'
    + '}\n',
    '// TokensCowork: feed requests name the current UI language, which selects the release-notes language.\n'
    + 'setTokensCoworkFeedLocale(() => currentDesktopLocale().id)\n',
    'locale for feed')
  return replaceOnce(text,
    '        if (manual) {\n'
    + '          const result = await ordinaryMessageBox({ title: locale.messages.updateCheckTitle,\n'
    + "            message: formatDesktopMessage(locale.messages.updateAvailable, { version: state.version ?? '' }),\n"
    + '            detail: locale.messages.updateDetail,\n',
    '        // TokensCowork: with release notes, the status indicator also confirms before downloading, so the notes are seen.\n'
    + "        const releaseNotes = state.phase === 'available' ? state.releaseNotes : undefined\n"
    + '        if (manual || releaseNotes !== undefined) {\n'
    + '          const result = await ordinaryMessageBox({ title: locale.messages.updateCheckTitle,\n'
    + "            message: formatDesktopMessage(locale.messages.updateAvailable, { version: state.version ?? '' }),\n"
    + '            detail: releaseNotes === undefined ? locale.messages.updateDetail : `${releaseNotes}\\n\\n${locale.messages.updateDetail}`,\n',
    'update available dialog')
}

export function unsignedWindowsFeed(source) {
  return replaceOnce(source,
    '  const update = unsigned ? undefined : resolveDesktopAutoUpdateConfig(env, resolvedPlatform, resolvedArch)\n',
    '  // TokensCowork: unsigned Windows builds (until the code-signing certificate, T0128) still ship the update feed,\n'
    + '  // so 0.8.x installs update themselves; without a publisher name the updater skips the signature check.\n'
    + '  const update = unsigned && !packagesWindows ? undefined : resolveDesktopAutoUpdateConfig(env, resolvedPlatform, resolvedArch)\n',
    'update config')
}

/**
 * 0.7.x 的更新提醒规则：后台检查发现大版本（第一或第二位变化）时每个版本弹一次确认框（「稍后」不再弹，重启后也不弹），
 * 其余只改状态角标；确认框多一个「查看完整说明」打开该版本的发布页。须在 updates.release-notes 之后执行。
 */
export function majorPrompt(source) {
  let text = insertAfter(source, "import { DesktopUpdateDialog, type UpdateDialogOptions } from './update-dialog.ts'\n",
    "import { releasePageUrl, TokensCoworkUpdatePrompts, viewNotesLabel } from './tokenscowork-update-prompt.ts'\n", 'import')
  text = replaceOnce(text, '  const publishUpdate = (state: DesktopUpdateState): DesktopUpdateState => {\n'
    + '    updateJournal?.state(state)\n    updateState = state\n',
    '  // TokensCowork: sees every update state; wired below once the update prompt exists (big-update reminder).\n'
    + '  let tokensCoworkUpdateObserver: ((state: DesktopUpdateState) => void) | undefined\n'
    + '  const publishUpdate = (state: DesktopUpdateState): DesktopUpdateState => {\n'
    + '    updateJournal?.state(state)\n    updateState = state\n'
    + '    tokensCoworkUpdateObserver?.(state)\n',
    'publishUpdate')
  text = replaceOnce(text, '  const openUpdatePrompt = (manual = false): Promise<void> => {\n',
    '  // TokensCowork: `confirm` asks before downloading even without release notes (the big-update reminder).\n'
    + '  const openUpdatePrompt = (manual = false, confirm = false): Promise<void> => {\n',
    'openUpdatePrompt signature')
  text = replaceOnce(text, '        if (manual || releaseNotes !== undefined) {\n',
    '        if (manual || confirm || releaseNotes !== undefined) {\n', 'confirm condition')
  text = replaceOnce(text, '            buttons: [locale.messages.updateDownload], cancelId: 1 })\n',
    '            // TokensCowork: "View full notes" opens this version\'s release page and keeps the confirmation open.\n'
    + '            buttons: [locale.messages.updateDownload, viewNotesLabel(currentDesktopLocale().id)], cancelId: 2,\n'
    + "            keepOpenAction: { index: 1, run: () => { void shell.openExternal(releasePageUrl(state.version ?? '')) } } })\n",
    'available dialog buttons')
  return replaceOnce(text, '  let authenticationOperation: Promise<DesktopPolicyState | undefined> | undefined\n',
    '  // TokensCowork: a background check that finds a big update (0.8.x → 0.9.0) confirms once for that version;\n'
    + '  // other versions stay on the status indicator, as with the 0.7.x update plugin.\n'
    + "  const tokensCoworkPrompts = new TokensCoworkUpdatePrompts(join(app.getPath('userData'), 'tokenscowork-update-prompts.json'))\n"
    + '  tokensCoworkUpdateObserver = (state) => {\n'
    + "    if (state.phase !== 'available' || state.version === undefined || isMandatory()) return\n"
    + '    if (!tokensCoworkPrompts.shouldPrompt(app.getVersion(), state.version)) return\n'
    + '    tokensCoworkPrompts.remember(state.version)\n'
    + '    setImmediate(() => { void openUpdatePrompt(false, true) })\n'
    + '  }\n'
    + '  let authenticationOperation: Promise<DesktopPolicyState | undefined> | undefined\n',
    'authenticationOperation')
}

export function packagedUpdaterLogger(source) {
  return insertAfter(source, '    if (updater === autoUpdater) {\n',
    '      // A launcher can close its stdout/stderr while background polling continues.\n'
    + '      // Use electron-updater’s no-op logger without changing update events or custom loggers.\n'
    + '      if (app.isPackaged && updater.logger === console) updater.logger = null\n',
    'packaged updater logger')
}

export default [
  {
    id: 'updates.packaged-logger',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'workaround',
    files: { coordinator: `${desktop}/src/update-coordinator.ts` },
    apply: ({ coordinator }) => ({ coordinator: packagedUpdaterLogger(coordinator) }),
    why: '启动器退出后，默认更新日志写入已关闭的管道会触发 EPIPE 并反复弹窗。打包版只关闭更新器的默认控制台日志，保留更新事件和自定义日志。',
    retireWhen: '上游或 electron-updater 不再默认向控制台写日志时移除。复查时关闭启动器的输出管道，确认连续两次轮询和手动检查均无异常弹窗。',
  },
  {
    id: 'updates.feed-identity',
    phase: 'prepare',
    upstream: ['harness', 'market-server'],
    kind: 'customization',
    files: {
      source: { path: `${updates}/tokenscowork-feed.ts`, optional: true },
      spec: { path: `${desktop}/tests/tokenscowork-update-feed.spec.ts`, optional: true },
      provider: `${updates}/provider.ts`,
    },
    apply: ({ provider }) => ({
      source: asset('tokenscowork-feed.ts'),
      spec: asset('tokenscowork-update-feed.spec.ts'),
      provider: providerIdentity(provider),
    }),
    why: '市场更新源按账号 / 组织灰度要 Key、按语言给更新说明要 locale，两者只随 yml 请求发出；GitHub 不支持多段 Range（501），单段才有差分（T0127 端到端：多段退回全量，单段下载 3.5%）。',
    retireWhen: '不删除：产品更新源的身份约定。安装包改放支持多段 Range 的存储（COS + CDN）后可去掉单段设置。',
  },
  {
    id: 'updates.release-notes',
    phase: 'prepare',
    upstream: ['harness', 'market-server'],
    kind: 'customization',
    files: {
      ipc: `${desktop}/src/ipc.ts`,
      coordinator: `${desktop}/src/update-coordinator.ts`,
      main: `${desktop}/src/main.ts`,
    },
    apply: ({ ipc, coordinator, main }) => ({ ipc: stateNotes(ipc), coordinator: coordinatorNotes(coordinator), main: mainNotes(main) }),
    why: '官方更新对话框不显示 releaseNotes；0.7.x 的更新插件下载前显示更新说明（updates.manual-check-notes），0.8 保持。',
    retireWhen: '上游更新对话框显示 releaseNotes 后删除。',
  },
  {
    id: 'updates.unsigned-windows-feed',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'workaround',
    files: { config: `${desktop}/scripts/electron-builder-config.mjs` },
    apply: ({ config }) => ({ config: unsignedWindowsFeed(config) }),
    why: '上游未签名构建不带更新源（无 app-update.yml，更新检查直接报「没有更新源」）；Windows 证书（T0128）未到，0.8.x Windows 用户仍要能自动更新。',
    retireWhen: 'Windows 代码签名接入（T0128）后删除。',
  },
  {
    id: 'updates.major-prompt',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: {
      source: { path: `${desktop}/src/tokenscowork-update-prompt.ts`, optional: true },
      spec: { path: `${desktop}/tests/tokenscowork-update-prompt.spec.ts`, optional: true },
      main: `${desktop}/src/main.ts`,
    },
    apply: ({ main }, { product }) => ({
      source: asset('tokenscowork-update-prompt.ts').replace('__TOKENSCOWORK_REPOSITORY__', product.product.repository),
      spec: asset('tokenscowork-update-prompt.spec.ts'),
      main: majorPrompt(main),
    }),
    why: '与 0.7.x 更新插件一致：大版本（第二位数字变化）后台检查弹一次、「稍后」不再弹，其余只在状态角标；官方更新器任何版本都只改角标。确认框加「查看完整说明」打开该版本发布页（H3 / H4，T0132）。',
    retireWhen: '不删除：产品的更新提醒规则。上游提供同类策略配置后改用配置。',
  },
]
