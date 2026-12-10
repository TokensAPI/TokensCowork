/* ====================================================================
 * market：产品插件市场 @tokensapi/dsh-market 与官方插件页的衔接
 * - 市场源码是仓库里的独立包 packages/dsh-market（product.json officialBase.market.source），
 *   由 anywhere-labs dsh-community-market（MIT）+ 0.7.x 的 39 条市场覆盖收进源码而来，
 *   按 DSH 0.2.3 适配；这里只把它放进 staging 的产品工作区随安装包内置。
 *   包自己的构建与测试：node build/build.mjs market（CI：market-plugin.yml）。
 * - 只有一个「插件」：市场向官方插件页注册「发现」标签（plugins.tab，市场源码里），
 *   插件页隐藏市场自己的 bundle 与官方实验性「自定义插件索引」市场，
 *   「添加插件」改为打开「发现」，不再提供 npm / Git / 本地目录安装。
 * - Desktop 重启服务：Host 提供 desktopActions.requestRestart，经 Host 已有 IPC 交给
 *   Electron 主进程，按常规退出确认（有任务在跑才询问）后重启。
 * ==================================================================== */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { insertAfter, replaceOnce } from '../../pipeline/anchors.mjs'
import { builtinPackages, PRODUCT_PACKAGES, root } from '../../pipeline/paths.mjs'

const assets = resolve(import.meta.dirname, 'assets')
const asset = name => readFileSync(resolve(assets, name), 'utf8')

/** 市场在官方插件页注册的标签 id，与 packages/dsh-market/src/client/index.ts 的 DISCOVER_TAB_ID 一致。 */
export const DISCOVER_TAB_ID = 'tokenscowork-market'

/** 插件页不列出的 bundle：市场自身（插件页的一部分）、官方实验性「自定义插件索引」市场。 */
export function hiddenBundles(source, product) {
  return replaceOnce(source, "  '@deepseek-ai/dsh-client-ui-environment',\n])",
    "  '@deepseek-ai/dsh-client-ui-environment',\n"
    + '  // TokensCowork: the product market is the Plugins page\'s own Discover tab, and plugins come only from it, so the\n'
    + '  // market bundle and the experimental custom-index market have no page of their own.\n'
    + `  '${product.officialBase.market.package}',\n`
    + "  '@deepseek-ai/dsh-experimental-plugin-market-bundle',\n"
    + '  // TokensCowork: official extras that run on DeepSeek services (DeepSeek account / cloud speech, DeepSeek chat\n'
    + '  // import, the official connectors); the product reaches models through TokensAPI only, as in 0.7.x.\n'
    + "  '@deepseek-ai/dsh-experimental-voice-input-bundle',\n"
    + "  '@deepseek-ai/dsh-read-aloud-bundle',\n"
    + "  '@deepseek-ai/dsh-deepseek-chat-import',\n"
    + "  '@deepseek-ai/dsh-client-ui-connectors',\n])",
    'HIDDEN_BUNDLES')
}

/** 「添加插件」打开产品市场的「发现」标签；市场未加载时才退回官方的安装入口（恢复用）。 */
export function addOpensDiscover(source) {
  let text = insertAfter(source, "const INSTALLED_TAB = 'installed'\n",
    `/** TokensCowork: the product market's Discover tab; plugins are added from there only. */\nconst TOKENSCOWORK_DISCOVER_TAB = '${DISCOVER_TAB_ID}'\n`,
    'INSTALLED_TAB')
  return replaceOnce(text,
    '                  {state.install.requestId === undefined\n'
    + '                    ? <AddPluginMenu t={t} disabled={!loaded} openInstall={props.openInstall} renderSlot={renderSlot} />\n',
    '                  {state.install.requestId === undefined\n'
    + '                    ? tabs.some(item => item.id === TOKENSCOWORK_DISCOVER_TAB)\n'
    + '                      ? (\n'
    + '                        <Button variant="primary" size="sm" className={css.addButton} icon={<IconPlusOutlineRegular size={13} />}\n'
    + "                          aria-label={t('addPlugin')} onClick={() => { setTab(TOKENSCOWORK_DISCOVER_TAB) }}>\n"
    + "                          <span className={css.toolbarLabel}>{t('addPlugin')}</span>\n"
    + '                        </Button>\n'
    + '                      )\n'
    + '                      : <AddPluginMenu t={t} disabled={!loaded} openInstall={props.openInstall} renderSlot={renderSlot} />\n',
    'add plugin menu')
}

/**
 * pluginNavigation.selectTab：市场把插件页的默认标签设为「发现」（与 0.7 一致：侧栏「插件」每次打开都是市场）。
 * 面板关着时立即换；正开着时不动（免得把正在看「已安装」的人拉走），关闭后回到默认标签。
 */
export function navigationSelectTab(source) {
  let text = replaceOnce(source,
    '      /** Open the Plugins main list without opening a dialog or changing the current Session. */\n      openList(): void\n',
    '      /** Open the Plugins main list without opening a dialog or changing the current Session. */\n      openList(): void\n'
    + '      /**\n'
    + '       * TokensCowork: choose the tab the Plugins page opens on, without opening it. An open page stays where it is\n'
    + '       * and returns to this tab once closed. The market makes Discover the default, as in 0.7.x.\n'
    + '       * @param tab - `installed` or the id of a `plugins.tab` entry.\n'
    + '       */\n'
    + '      selectTab(tab: string): void\n',
    'pluginNavigation type')
  text = replaceOnce(text,
    '      yield ctx.layout.panelInfo.subscribe(() => {\n'
    + "        if (ctx.layout.panelInfo.getSnapshot().activePanelId !== PANEL_ID) instance.actions.setView({ kind: 'list' })\n"
    + '      })\n',
    "      // TokensCowork: the tab a closed Plugins page returns to (selectTab); 'installed' until a plugin chooses another.\n"
    + "      let defaultTab = 'installed'\n"
    + '      yield ctx.layout.panelInfo.subscribe(() => {\n'
    + '        if (ctx.layout.panelInfo.getSnapshot().activePanelId !== PANEL_ID) {\n'
    + "          instance.actions.setView({ kind: 'list' })\n"
    + '          instance.actions.setTab(defaultTab)\n'
    + '        }\n'
    + '      })\n',
    'panel close')
  return replaceOnce(text,
    '      const disposeNavigation = ctx.reflect.provide(\'pluginNavigation\', {\n        openList,\n',
    '      const disposeNavigation = ctx.reflect.provide(\'pluginNavigation\', {\n        openList,\n'
    + '        selectTab: (tab: string) => {\n'
    + '          defaultTab = tab\n'
    + '          if (ctx.layout.panelInfo.getSnapshot().activePanelId === PANEL_ID) return\n'
    + '          instance.actions.setTab(tab)\n'
    + "          instance.actions.setView({ kind: 'list' })\n"
    + '        },\n',
    'pluginNavigation provide')
}

/**
 * 官方「已安装」不对产品插件做更新：市场装的插件（@tokensapi/）与内置插件的更新只走产品市场（私有 Registry +
 * 灰度答案）；官方页会去 npm 公共源查版本、给出走错源的「更新」。listBundles 对这些包不报 update 方式，
 * 官方页就不检查、不显示更新（启停、卸载不变）。
 */
export function productPluginsUpdateInMarket(source, product) {
  const builtins = JSON.stringify([...builtinPackages(product)])
  return replaceOnce(source,
    '      const target = updateRefusal(bundle, bundle.name)\n'
    + '      return typeof target === \'string\' ? bundle : { ...bundle, update: target.kind }\n',
    '      // TokensCowork: the product market (private registry, rollout answers) updates its own and the built-in plugins.\n'
    + `      if (bundle.name.startsWith('@tokensapi/') || ${builtins}.includes(bundle.name)) return bundle\n`
    + '      const target = updateRefusal(bundle, bundle.name)\n'
    + '      return typeof target === \'string\' ? bundle : { ...bundle, update: target.kind }\n',
    'listing update kind')
}

export function hostDesktopActions(source) {
  const text = insertAfter(source, "import { installOperationDiagnostics } from './operation-diagnostics.ts'\n",
    "import { provideTokensCoworkDesktopActions } from './tokenscowork-desktop-actions.ts'\n", 'import')
  return insertAfter(text, '  control.quitInspection = installDesktopQuitInspection(ctx)\n',
    '  // TokensCowork: application actions for product plugins (the market\'s "Restart now").\n'
    + '  provideTokensCoworkDesktopActions(ctx, send)\n', 'quit inspection')
}

export function mainRestartChannel(source) {
  const text = insertAfter(source, "import { DesktopUpdateDialog, type UpdateDialogOptions } from './update-dialog.ts'\n",
    "import { createTokensCoworkRestartChannel } from './tokenscowork-restart.ts'\n", 'import')
  // Prefix anchor: runtime.open-external adds its own channel right after textures.channel the same way.
  return replaceOnce(text, '      channels: [textures.channel',
    '      channels: [textures.channel, createTokensCoworkRestartChannel({\n'
    + '        // TokensCowork: the market\'s "Restart now"; the ordinary quit confirmation asks only when tasks run.\n'
    + '        quitting: isQuitting,\n'
    // Annotated: an inferred return type would make main()'s inference circular (TS7022/7023).
    + '        confirm: (): Promise<boolean> => quitConfirmation.confirm(),\n'
    + '        relaunch: () => { app.relaunch(); quitWithoutConfirmation() },\n'
    + '      })',
    'host channels')
}

export default [
  {
    id: 'market.package',
    phase: 'prepare',
    upstream: ['product', 'market-server'],
    kind: 'customization',
    copy: ({ product }) => [[resolve(root, product.officialBase.market.source),
      `${PRODUCT_PACKAGES}/${product.officialBase.market.directory}`]],
    why: '产品市场（市场服务目录、带 Key 授权、私有 Registry 安装 / 更新、灰度答案、发现页、更新说明、0.7.x 插件重装）作为内置插件随安装包提供。',
    retireWhen: '市场改为独立仓库并发布到私有 Registry 后，改为按版本取发布产物。',
  },
  {
    id: 'market.plugins-page-hidden-bundles',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: { lists: 'packages/util/official-bundles/src/plugin-manager.ts' },
    apply: ({ lists }, { product }) => ({ lists: hiddenBundles(lists, product) }),
    why: '只留一个「插件」：市场是插件页的「发现」标签，不再单独成卡片（也就不能在插件页被停用）；官方实验性「自定义插件索引」市场、依赖 DeepSeek 服务的官方附加包（语音输入、语音朗读、DeepSeek 对话导入、官方连接器）关闭且不可开启（T0132）。',
    retireWhen: '不删除：产品只从自己的市场装插件。',
  },
  {
    id: 'market.plugins-page-add-opens-discover',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: { page: 'packages/client/ui-plugin-manager/src/client/PluginManagerPage.tsx' },
    apply: ({ page }) => ({ page: addOpensDiscover(page) }),
    why: '与 0.7.x 一致只从产品市场装插件：插件页「添加插件」打开「发现」，去掉 npm 包 / Git 仓库 / 本地目录安装入口。',
    retireWhen: '上游插件页支持由产品配置隐藏安装方式后改用配置。',
  },
  {
    id: 'market.plugins-page-select-tab',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: { index: 'packages/client/ui-plugin-manager/src/client/index.ts' },
    apply: ({ index }) => ({ index: navigationSelectTab(index) }),
    why: '与 0.7 一致，侧栏「插件」每次打开都是市场「发现」（T0132）；正在看「已安装」时不打断，关闭后回到「发现」。0.7.x 升级用户的重装提示也在这里（T0125 遗留 3）。',
    retireWhen: '上游插件页支持由其他插件指定默认标签后改用官方接口。',
  },
  {
    id: 'market.plugins-page-market-updates',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: { manager: 'packages/boot/plugin-manager/src/index.ts' },
    apply: ({ manager }, { product }) => ({ manager: productPluginsUpdateInMarket(manager, product) }),
    why: '与 0.7 一致，产品插件只在市场更新（私有 Registry + 灰度）；官方「已安装」对它们去 npm 公共源查版本，会给出走错源的「更新」（G16，T0132）。',
    retireWhen: '上游插件管理器支持按来源 Registry 查更新后改为配置。',
  },
  {
    id: 'market.desktop-actions-host',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: {
      source: { path: 'apps/desktop-host/src/tokenscowork-desktop-actions.ts', optional: true },
      index: 'apps/desktop-host/src/index.ts',
    },
    apply: ({ index }) => ({ source: asset('tokenscowork-desktop-actions.ts'), index: hostDesktopActions(index) }),
    why: '官方底座没有 desktopActions；市场「待重启」横幅的「立即重启」需要它。Host 只把请求经已有 IPC 发给主进程。',
    retireWhen: '上游提供插件可用的重启服务后改用官方服务。',
  },
  {
    id: 'market.desktop-restart-main',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: {
      source: { path: 'apps/desktop/src/tokenscowork-restart.ts', optional: true },
      spec: { path: 'apps/desktop/tests/tokenscowork-restart.spec.ts', optional: true },
      main: 'apps/desktop/src/main.ts',
    },
    apply: ({ main }) => ({
      source: asset('tokenscowork-restart.ts'),
      spec: asset('tokenscowork-restart.spec.ts'),
      main: mainRestartChannel(main),
    }),
    why: '主进程认领 Host 的重启请求：走官方退出确认（有任务在跑才询问），再 relaunch。',
    retireWhen: '随 market.desktop-actions-host 一起删除。',
  },
]
