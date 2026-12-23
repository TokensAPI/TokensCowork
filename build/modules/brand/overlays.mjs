/* ====================================================================
 * brand：用户可见处的产品名与图标
 * - 壳、菜单、关于、安装器 8 种语言、卸载报告、插件页与远程连接文案里的
 *   「DeepSeek Harness」→ 产品名；打包脚本里按产品名找可执行文件的地方同改
 * - 网页标题与本地构建标签
 * - 应用图标、托盘、安装器横幅：预先生成的资源（generate-artwork.mjs 重新生成），
 *   安装器图片尺寸必须与上游画布一致，否则报错要求重新生成
 * 上游新增的「DeepSeek Harness」文案由安装包核对（packaged-verify.mjs）拦截。
 * ==================================================================== */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AnchorError, replaceOnce, requireText } from '../../pipeline/anchors.mjs'

const UPSTREAM_NAME = 'DeepSeek Harness'
const desktop = 'apps/desktop'
const assets = resolve(import.meta.dirname, 'assets')

/** 全部替换；一处都没有说明上游改了文案位置，需要复查。 */
export function renameProduct(source, name, label) {
  requireText(source, UPSTREAM_NAME, label)
  return source.split(UPSTREAM_NAME).join(name)
}

const shellFiles = stage => [
  `${desktop}/src/locale.ts`,
  `${desktop}/src/main.ts`,
  `${desktop}/installer/extract-report.h`,
  `${desktop}/installer/restart-banner.h`,
  `${desktop}/installer/restart-status.h`,
  `${desktop}/installer/uninstall-report.h`,
  ...readdirSync(resolve(stage, desktop, 'installer/locales')).filter(name => name.endsWith('.json'))
    .map(name => `${desktop}/installer/locales/${name}`),
  'packages/client/remote-connection/src/client/locales.ts',
  'packages/client/ui-plugin-manager/src/client/locales.ts',
  'packages/computer-use/cua/src/client/locales.ts',
  'packages/computer-use/cua/src/first-use.ts',
  'packages/computer-use/cua/src/system-input-locales.ts',
  `${desktop}/tests/main-startup.spec.ts`,
  `${desktop}/tests/fixtures/command-path.ps1`,
  `${desktop}/tests/expected/about-panel.json`,
  `${desktop}/tests/expected/application-menu-en-US.json`,
  `${desktop}/tests/expected/application-menu-zh-CN.json`,
]

const packagingScripts = ['package-macos.ts', 'package-target.ts', 'desktop-build-paths.mjs', 'verify-retained-desktop.ts',
  'uninstall-registration.ps1', 'development-app.ts'].map(name => `${desktop}/scripts/${name}`)

const keyed = paths => Object.fromEntries(paths.map((path, index) => [`f${index}`, path]))
const renameAll = (input, { product }) => Object.fromEntries(Object.entries(input)
  .map(([key, text]) => [key, renameProduct(text, product.product.name, key)]))

export function clientTitle(source, name) {
  let text = replaceOnce(source, "  DSH_CLIENT_TITLE: 'DeepSeek Harness',", `  DSH_CLIENT_TITLE: '${name}',`, 'official title')
  text = replaceOnce(text, "        DSH_CLIENT_BUILD_PROFILE: 'local',\n",
    `        DSH_CLIENT_BUILD_PROFILE: 'local',\n        DSH_CLIENT_TITLE: '${name}',\n`, 'local title')
  return text
}

/** PNG 画布尺寸（IHDR），不依赖图像库。 */
export function pngSize(buffer) {
  if (buffer.toString('latin1', 1, 4) !== 'PNG') throw new AnchorError('不是 PNG')
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

const installerArtwork = ['brand', 'brand-2x', 'brand-dark', 'brand-dark-2x', 'uninstaller-sidebar']

/**
 * 自动化任务「推荐」里的「插件兼容检查」写的是「DSH 出新版本时」：产品界面不出现 DSH / DeepSeek（T0135 X3），
 * 去掉这一条（其余 7 条保留）；上游列出全部推荐的用例同步去掉它。
 */
export function scheduleRecommendations(list, spec) {
  let text = replaceOnce(list, "  { id: 'pluginCompat', Glyph: PluginCheckGlyph },\n", '', 'pluginCompat recommendation')
  text = replaceOnce(text, 'IssueGlyph, NewspaperGlyph, PluginCheckGlyph,', 'IssueGlyph, NewspaperGlyph,', 'PluginCheckGlyph import')
  const tests = replaceOnce(spec, "'issueScan', 'pluginCompat', 'topicTracking',", "'issueScan', 'topicTracking',", 'recommendation ids')
  return { list: text, spec: tests }
}

/** 一轮执行中的状态「深度求索中 / Deep diving」是 DeepSeek 的品牌说法（中英两种语言；其他语言是普通措辞）。 */
const TURN_STATUS_COPY = [
  ["'chat.deepDiving': '深度求索中'", "'chat.deepDiving': '正在思考中'"],
  ["'chat.deepDivingFor': '深度求索中，用时 {duration} ···'", "'chat.deepDivingFor': '正在思考中，用时 {duration} ···'"],
  ["'chat.deepDiving': 'Deep diving'", "'chat.deepDiving': 'Thinking'"],
  ["'chat.deepDivingFor': 'Deep diving for {duration} ···'", "'chat.deepDivingFor': 'Thinking for {duration} ···'"],
]

/** The Agent preset persona that opens every Session's prompt in DSH 0.2.3 (it replaces the system-prompt persona). */
export const PRESET_PERSONA = 'You are a coding agent powered by the {{model}} model.'
export const PRODUCT_PERSONA = 'You are the AI agent inside TokensCowork, powered by the {{model}} model.'

/**
 * Agent presets carry their own persona line, which is what a Session actually opens with; without the product name
 * the model guesses from the「DSH file policy / DSH sandbox」context and introduces itself as DeepSeek Harness
 * (2026-12-14 self-test). The customizing preset also names the upstream product.
 */
export function presetPersona(source, name) {
  const upstream = name === 'chat' ? '该助手为DeepSeek，由深度求索公司创造。'
    : name === 'minimal' ? 'You are a helpful software engineer assistant.' : PRESET_PERSONA
  // Chat and minimal own complete prompts. Keep their language and original role.
  const identity = name === 'chat' ? '你是 TokensCowork 中的 AI 助手。'
    : name === 'minimal' ? 'You are a helpful software engineer assistant inside TokensCowork.' : PRODUCT_PERSONA
  let text = replaceOnce(source, upstream, identity, `${name} persona`)
  if (text.includes('You help the user customize DeepSeek Harness itself.')) {
    text = replaceOnce(text, 'You help the user customize DeepSeek Harness itself.', 'You help the user customize TokensCowork itself.', `${name} customize line`)
  }
  return text
}

export function turnStatusCopy(source) {
  return TURN_STATUS_COPY.reduce((text, [from, to]) => replaceOnce(text, from, to, 'turn status copy'), source)
}

/** 启动加载页：上游字标「HARNESS」换成产品名；页面在语言插件之前渲染，文案按系统语言选中文或英文。 */
const BOOT_ZH = "(globalThis.navigator?.language ?? '').toLowerCase().startsWith('zh')"
export function bootPageCopy(source) {
  let text = replaceOnce(source, "div(css.wordmark, 'HARNESS')", "div(css.wordmark, 'TokensCowork')", 'boot wordmark')
  text = replaceOnce(text, "div(css.hint, 'Loading plugins…')", `div(css.hint, ${BOOT_ZH} ? '正在加载插件…' : 'Loading plugins…')`, 'boot hint')
  return replaceOnce(text, "div(css.failedTitle, 'Failed to load plugins')", `div(css.failedTitle, ${BOOT_ZH} ? '插件加载失败' : 'Failed to load plugins')`, 'boot failed title')
}

export default [
  {
    id: 'brand.shell-text',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: ({ stage }) => keyed(shellFiles(stage)),
    apply: renameAll,
    why: '壳、菜单、关于、安装器与卸载器（8 种语言）、插件页安全提示、远程连接、自动电脑操作的预览、授权与首次使用说明里的产品名。同步启动测试和菜单快照。',
    retireWhen: '不删除：产品品牌。',
  },
  {
    id: 'brand.packaging-scripts',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: keyed(packagingScripts),
    apply: renameAll,
    why: '打包、冒烟、卸载登记脚本按「<产品名>.exe / .app」找产物，产品名变了这些路径要一起变。',
    retireWhen: '上游改为从 electron-builder 配置读取产品名后删除。',
  },
  {
    id: 'brand.client-title',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: ({ stage }) => ({
      environment: 'scripts/client-build-environment.ts',
      vite: 'apps/web/vite.config.ts',
      ...keyed(readdirSync(resolve(stage, 'packages/client/locale/src/locales')).filter(name => /^[a-z]{2}\.ts$/u.test(name))
        .map(name => `packages/client/locale/src/locales/${name}`)),
    }),
    apply: ({ environment, vite, ...locales }, { product }) => {
      const name = product.product.name
      const output = {
        environment: clientTitle(environment, name),
        vite: replaceOnce(vite, "const DEFAULT_CLIENT_TITLE = 'DSH Local Build'", `const DEFAULT_CLIENT_TITLE = '${name}'`, 'vite title'),
      }
      for (const [key, text] of Object.entries(locales)) {
        if (!/'brand\.localBuild': '[^']*'/u.test(text)) throw new AnchorError(`${key}: brand.localBuild 文案缺失`)
        output[key] = text.replace(/('brand\.localBuild': )'[^']*'/u, `$1'${name}'`)
      }
      return output
    },
    why: '网页标题（正式与本地构建）与侧栏本地构建标签。',
    retireWhen: '不删除：产品品牌。',
  },
  {
    id: 'brand.boot-page',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: { page: 'packages/client/web/src/boot-page.ts' },
    apply: ({ page }) => ({ page: bootPageCopy(page) }),
    why: '每次启动加载插件时的启动页写着上游字标「HARNESS」和英文「Loading plugins…」（2026-12-14 新底座开发版自测）。字标换成产品名；这一页在语言插件之前渲染，提示与失败标题按系统语言给中文或英文。',
    retireWhen: '不删除：产品品牌。上游改启动页文案时锚点失配，按新文案改写。',
  },
  {
    id: 'brand.turn-status-copy',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: { locale: 'packages/client/ui-chat/src/client/locale.ts' },
    apply: ({ locale }) => ({ locale: turnStatusCopy(locale) }),
    why: '运行状态「深度求索中 / Deep diving」是 DeepSeek 品牌说法（0.7.x 用户真机反馈过）；语言表按键注册，插件无法覆盖同一命名空间。',
    retireWhen: '不删除：产品措辞。',
  },
  {
    id: 'brand.preset-persona',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: {
      standard: 'packages/bundle/web-app/presets/standard.patch.yml',
      chat: 'packages/bundle/web-app/presets/chat.patch.yml',
      minimal: 'packages/bundle/web-app/presets/minimal.patch.yml',
      ptc: 'packages/bundle/web-app/presets/ptc.patch.yml',
      cordis: 'packages/bundle/web-app/presets/cordis.patch.yml',
    },
    apply: sources => Object.fromEntries(Object.entries(sources).map(([name, source]) => [name, presetPersona(source, name)])),
    why: '内置预设各自声明身份，聊天和极简模式还会使用独立的完整提示词。五种预设统一写明 TokensCowork，保留各自语言、职责与工具范围。',
    retireWhen: '不删除：产品身份。上游改动预设身份句时锚点失配，按新文案改写。',
  },
  {
    id: 'brand.schedule-recommendations',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: {
      list: 'packages/client/ui-schedule/src/client/ScheduleRecommendations.tsx',
      spec: 'packages/client/ui-schedule/tests/task-manager-page.client.spec.tsx',
    },
    apply: ({ list, spec }) => scheduleRecommendations(list, spec),
    why: '自动化任务的推荐模板保留（用户 2026-12-11 定），但「插件兼容检查」一条写「DSH 出新版本时 / 检查 DSH 有没有新版本」，是上游自己的产品；产品界面不出现 DSH / DeepSeek，去掉这一条。',
    retireWhen: '上游推荐改为可配置或这条不再提 DSH 时删除。',
  },
  {
    id: 'brand.icons',
    phase: 'prepare',
    upstream: ['product'],
    kind: 'customization',
    copy: [
      ...['icon', 'icon-windows', 'icon-macos'].flatMap(name => [
        [resolve(assets, 'resources/icon.png'), `${desktop}/resources/${name}.png`],
        [resolve(assets, 'resources/icon.svg'), `${desktop}/resources/${name}.svg`],
      ]),
      [resolve(assets, 'resources/tray-windows.ico'), `${desktop}/resources/tray-windows.ico`],
    ],
    why: '应用、Dock、任务栏与托盘图标。',
    retireWhen: '不删除：产品品牌。',
  },
  {
    id: 'brand.installer-artwork',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: Object.fromEntries(installerArtwork.map(name => [name, {
      path: `${desktop}/installer/assets/${name}.png`, read: () => '',
    }])),
    // 二进制资源：只核对上游画布尺寸，复制在下面的 copy 覆盖中完成。
    apply: (_input, { stage }) => {
      for (const name of installerArtwork) {
        const upstream = pngSize(readFileSync(resolve(stage, desktop, 'installer/assets', `${name}.png`)))
        const ours = pngSize(readFileSync(resolve(assets, 'installer', `${name}.png`)))
        if (upstream.width !== ours.width || upstream.height !== ours.height) {
          throw new AnchorError(`${name}.png 上游画布 ${upstream.width}x${upstream.height}，产品图 ${ours.width}x${ours.height}；运行 build/modules/brand/generate-artwork.mjs 重新生成`)
        }
      }
      return {}
    },
    why: '安装器横幅与卸载器侧栏按上游画布尺寸生成；上游换尺寸时必须重新生成。',
    retireWhen: '不删除：产品品牌。',
  },
  {
    id: 'brand.installer-artwork-copy',
    phase: 'prepare',
    upstream: ['product'],
    kind: 'customization',
    copy: installerArtwork.map(name => [resolve(assets, 'installer', `${name}.png`), `${desktop}/installer/assets/${name}.png`]),
    why: '安装器横幅（浅色 / 深色，1x / 2x）与卸载器侧栏：TokensCowork 标志与名称。',
    retireWhen: '不删除：产品品牌。',
  },
]
