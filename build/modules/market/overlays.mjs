/* ====================================================================
 * market：产品插件市场 @tokensapi/dsh-market 与官方插件页的衔接
 * - 市场源码是仓库里的独立包 packages/dsh-market（product.json officialBase.market.source），
 *   由 anywhere-labs dsh-community-market（MIT）+ 0.7.x 的 39 条市场覆盖收进源码而来，
 *   按 DSH 0.2.3 适配；这里只把它放进 staging 的产品工作区随安装包内置。
 *   包自己的构建与测试：node build/build.mjs market（CI：market-plugin.yml）。
 * - 只有一个「插件」（与 0.7 一致）：侧栏「插件」是市场自己的页面（市场源码注册主区域面板与侧栏行），
 *   每次打开都是「发现」；官方插件页不占侧栏、不出「添加插件」，只从设置「插件管理」进入，
 *   内置插件与产品层在那里不能停用；侧栏「更多」菜单关闭。
 * - Desktop 重启服务：Host 提供 desktopActions.requestRestart，经 Host 已有 IPC 交给
 *   Electron 主进程，按常规退出确认（有任务在跑才询问）后重启。
 * ==================================================================== */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { insertAfter, replaceOnce } from '../../pipeline/anchors.mjs'
import { builtinPackages, PRODUCT_PACKAGES, root } from '../../pipeline/paths.mjs'

const assets = resolve(import.meta.dirname, 'assets')
const asset = name => readFileSync(resolve(assets, name), 'utf8')

/** 产品市场的侧栏行与主区域面板 id，与 packages/dsh-market/src/client/index.ts 的 MARKET_PANEL_ID 一致。 */
export const MARKET_PANEL_ID = 'tokenscowork-market'

/**
 * 插件页不列出的 bundle：市场自身（它是侧栏「插件」的独立页面）、官方实验性「自定义插件索引」市场、
 * 依赖 DeepSeek 服务的官方附加包，以及没有接入官方助手的 Computer Use（T0135 X6）、加「powered by dsh」徽章的 DSH 徽章技能。
 */
export function hiddenBundles(source, product) {
  return replaceOnce(source, "  '@deepseek-ai/dsh-client-ui-environment',\n])",
    "  '@deepseek-ai/dsh-client-ui-environment',\n"
    + '  // TokensCowork: the product market is the sidebar 「插件」 page, and plugins come only from it, so the market bundle\n'
    + '  // and the experimental custom-index market have no card of their own.\n'
    + `  '${product.officialBase.market.package}',\n`
    + "  '@deepseek-ai/dsh-experimental-plugin-market-bundle',\n"
    + '  // TokensCowork: official extras that run on DeepSeek services (DeepSeek account / cloud speech, DeepSeek chat\n'
    + '  // import, the official connectors); the product reaches models through TokensAPI only, as in 0.7.x.\n'
    + "  '@deepseek-ai/dsh-experimental-voice-input-bundle',\n"
    + "  '@deepseek-ai/dsh-read-aloud-bundle',\n"
    + "  '@deepseek-ai/dsh-deepseek-chat-import',\n"
    + "  '@deepseek-ai/dsh-client-ui-connectors',\n"
    + '  // TokensCowork: Computer Use needs the official helper app, which the product does not ship.\n'
    + "  '@deepseek-ai/dsh-cua-bundle',\n"
    + "  '@deepseek-ai/dsh-cua-mcp',\n"
    + '  // TokensCowork: the badge skill makes the agent stamp 「powered by dsh」 on documents and PRs (upstream branding).\n'
    + "  '@deepseek-ai/dsh-experimental-badge-skill-bundle',\n"
    + "  '@deepseek-ai/dsh-skill-badge',\n])",
    'HIDDEN_BUNDLES')
}

/** 官方插件页不提供「添加插件」（npm 包 / Git / 本地目录）：插件只从产品市场装（G15）。 */
export function noAddPlugin(source) {
  // The menu stays declared (recovery code may want it back); reference it so noUnusedLocals accepts the file.
  const text = insertAfter(source, "const INSTALLED_TAB = 'installed'\n",
    '// TokensCowork: the add-plugin menu is not offered (plugins come from the product market only).\nvoid AddPluginMenu\n',
    'INSTALLED_TAB')
  return replaceOnce(text,
    '                  {state.install.requestId === undefined\n'
    + '                    ? <AddPluginMenu t={t} disabled={!loaded} openInstall={props.openInstall} renderSlot={renderSlot} />\n',
    '                  {/* TokensCowork: plugins are added from the product market (the sidebar 「插件」 page) only. */}\n'
    + '                  {state.install.requestId === undefined\n'
    + '                    ? null\n',
    'add plugin menu')
}

/** 官方插件页不在侧栏占一行：侧栏「插件」是产品市场；官方页从市场「已安装」的「内置插件设置」进入。 */
/**
 * 设置「插件管理」与侧栏「插件」打开同一个页面（产品市场）：官方插件页冷启动时要整表列举，首次打开要等十几秒到几十秒，
 * 内容又与市场「已安装」重复。官方页（内置插件配置、实验性插件）从市场「已安装」的「内置插件设置」进入。
 */
export function settingsEntryOpensMarket(source) {
  return replaceOnce(source,
    "        inject: (): PluginsSettingsLinkInjected => ({ openPlugins: openList }),\n",
    "        // TokensCowork: Settings 「插件管理」 opens the product market, the same page as the sidebar 「插件」 row.\n"
    + "        inject: (): PluginsSettingsLinkInjected => ({ openPlugins: () => { ctx.layout.selectPanel('tokenscowork-market' as MainPanelId) } }),\n",
    'settings entry')
}

export function noSidebarEntry(source) {
  return replaceOnce(source,
    '    yield ctx.slots.inject(\'sidebar.panellist\', () => ctx.slots.register({\n'
    + '      name: \'sidebar.panellist\',\n'
    + '      id: PANEL_ID,\n'
    + '      order: 0,\n'
    + '      label: () => t(\'panel\'),\n'
    + '      locale: NS,\n'
    + '    }, PluginsPanelIcon))\n',
    '    // TokensCowork: the sidebar 「插件」 row is the product market; this page is reached from its Installed view.\n'
    + '    void PluginsPanelIcon\n',
    'sidebar row')
}

/**
 * 内置插件与产品层在官方列表里不给停用 / 卸载：按插件管理器自己的只读口径（management-required）标出，
 * 开关与卸载按钮锁定并说明原因；更新仍由产品市场做（Host 侧不变）。
 */
export function lockBuiltins(store, locales, product) {
  const builtins = JSON.stringify([...builtinPackages(product)])
  let text = replaceOnce(store,
    '      ...live?.readOnlyReason === undefined ? {} : { readOnlyReason: live.readOnlyReason },\n',
    '      ...live?.readOnlyReason === undefined\n'
    + '        ? TOKENSCOWORK_BUILTINS.includes(bundle.name) ? { readOnlyReason: \'management-required\' as const } : {}\n'
    + '        : { readOnlyReason: live.readOnlyReason },\n',
    'row read-only')
  text = replaceOnce(text,
    '    ...bundle.readOnlyReason === undefined ? {} : { readOnlyReason: bundle.readOnlyReason },\n    ...bundle.error',
    '    // TokensCowork: the product layer and the built-in plugins stay on; the product market updates them.\n'
    + '    ...bundle.readOnlyReason === undefined\n'
    + '      ? TOKENSCOWORK_BUILTINS.includes(bundle.name) ? { readOnlyReason: \'management-required\' as const } : {}\n'
    + '      : { readOnlyReason: bundle.readOnlyReason },\n'
    + '    ...bundle.error',
    'bundle read-only')
  text = replaceOnce(text, '/**\n * The order the list shows packages in',
    `/** TokensCowork: the product layer and the built-in plugins, which the person cannot switch off or remove. */\nconst TOKENSCOWORK_BUILTINS: readonly string[] = ${builtins}\n\n/**\n * The order the list shows packages in`,
    'sortPackages')
  let copy = replaceOnce(locales, "  reasonManagementRequired: '插件管理所需，不能停用或卸载',\n",
    "  reasonManagementRequired: 'TokensCowork 运行所需，不能停用或卸载',\n", 'zh reason')
  copy = replaceOnce(copy, "  reasonManagementRequired: 'Plugin management needs it; it cannot be switched off or uninstalled.',\n",
    "  reasonManagementRequired: 'TokensCowork needs it; it cannot be switched off or uninstalled.',\n", 'en reason')
  return { store: text, locales: copy }
}

/**
 * 侧栏的「更多」菜单关闭（T0135 X1）；会话视图与右侧栏的「更多」保留，其中「浏览其他插件」打开产品市场。
 * 没有侧栏菜单时，侧栏照常列出全部入口（SidebarRoot 只在有菜单时折叠未固定的入口）。
 */
export function entryMenus(source) {
  const text = replaceOnce(source,
    "  ctx.slots.inject('sidebar.panellist.actions', () => ctx.slots.register({\n"
    + "    name: 'sidebar.panellist.actions', id: 'entry-customization', locale: 'entryCustomization',\n"
    + "    inject: () => injected('sidebar'),\n"
    + '  }, EntryMenuContent))\n',
    '  // TokensCowork: no More menu under the sidebar entries; every entry stays in the sidebar.\n',
    'sidebar menu')
  return replaceOnce(text, "      ctx.get('pluginNavigation')?.openList()\n",
    '      // TokensCowork: browsing plugins opens the product market.\n'
    + `      ;(ctx.get as (name: string) => { selectPanel(id: string): void } | undefined)('layout')?.selectPanel('${MARKET_PANEL_ID}')\n`,
    'browse plugins')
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

/**
 * 插件管理器服务加一个只在宿主内部用的 listNamedBundles(names)（T0138）：只读这些包（内部已有的 listing(only)，插件
 * 引用那条通道早就这样用）。市场冷启动时整表要对 dsh-base / dsh-web-app 的几百行逐个算行与元数据，第一次约 40 秒且
 * 同步占住宿主；市场只需要它管的那几个包。@Remote 的 listBundles() 不动：网关按声明的参数个数严格校验，给它加可选参数
 * 会让设置里官方「插件」页的无参调用报 `expected 1 argument(s), got 0`，页面一直停在骨架屏。
 */
export function namedListing(source) {
  return insertAfter(source,
    '  @Remote\n'
    + '  listBundles(): Promise<BundleInfo[]> {\n'
    + '    // The profile reads throw synchronously; starting from a resolved promise reports that as a rejection.\n'
    + '    return Promise.resolve().then(() => this.listing())\n'
    + '  }\n',
    '\n'
    + '  // TokensCowork: host-side only (not @Remote, so the gateway contract of listBundles() is untouched). Lists just the\n'
    + '  // named packages, each record equal to its full-listing record, so the product market does not compute the rows of\n'
    + '  // every official bundle on a cold Host.\n'
    + '  listNamedBundles(names: readonly string[]): Promise<BundleInfo[]> {\n'
    + '    return Promise.resolve().then(() => this.listing(new Set(names)))\n'
    + '  }\n',
    'listBundles')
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
    why: '只留一个「插件」：市场是侧栏「插件」自己的页面，不再在官方列表里单独成卡片（也就不能在那里被停用）；官方实验性「自定义插件索引」市场、依赖 DeepSeek 服务的官方附加包（语音输入、语音朗读、DeepSeek 对话导入、官方连接器）关闭且不可开启（T0132）；没有接入官方助手的 Computer Use 隐藏（T0135 X6）；会给产出加「powered by dsh」徽章的 DSH 徽章技能隐藏（2026-12-13 自测）。',
    retireWhen: '不删除：产品只从自己的市场装插件。',
  },
  {
    id: 'market.plugins-page-sidebar-entry',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: { index: 'packages/client/ui-plugin-manager/src/client/index.ts' },
    apply: ({ index }) => ({ index: settingsEntryOpensMarket(noSidebarEntry(index)) }),
    why: '与 0.7 一致，侧栏只有一行「插件」且点开就是产品市场（市场自己注册这一行和它的页面）；设置「插件管理」也打开产品市场（2026-12-15 用户：两个入口应是同一个页面；官方页冷启动首开要等十几秒到几十秒）。官方插件页（内置插件配置、实验性插件）从市场「已安装」的「内置插件设置」进入（T0135 P2）。',
    retireWhen: '上游侧栏支持由产品替换「插件」一行的目标后改用官方接口。',
  },
  {
    id: 'market.plugins-page-no-add',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: { page: 'packages/client/ui-plugin-manager/src/client/PluginManagerPage.tsx' },
    apply: ({ page }) => ({ page: noAddPlugin(page) }),
    why: '与 0.7 一致只从产品市场装插件（G15）：官方插件页不出现「添加插件」（npm 包 / Git 仓库 / 本地目录安装）。',
    retireWhen: '上游插件页支持由产品配置隐藏安装入口后改用配置。',
  },
  {
    id: 'market.plugins-page-builtins-locked',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: {
      store: 'packages/client/ui-plugin-manager/src/client/manager-store.ts',
      locales: 'packages/client/ui-plugin-manager/src/client/locales.ts',
    },
    apply: ({ store, locales }, { product }) => lockBuiltins(store, locales, product),
    why: '产品层（@tokenscowork/desktop-product）与内置插件（登录、模型、市场等）在官方「已安装」里是可关的开关，关掉登录插件就没有登录、关掉产品层就回到官方行为；0.7 的内置插件页只读。按插件管理器自己的只读口径锁定开关与卸载，说明改为「TokensCowork 运行所需」（T0135 X7）。',
    retireWhen: '上游支持由产品声明受保护的 bundle 后改用官方配置。',
  },
  {
    id: 'market.sidebar-more-menu',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: { index: 'packages/client/ui-entry-customization/src/client/index.ts' },
    apply: ({ index }) => ({ index: entryMenus(index) }),
    why: '用户 2026-12-11 定关掉侧栏「更多」（浏览更多插件 / 创建你的插件，T0135 X1）；会话视图与右侧栏的「更多」保留，其中「浏览其他插件」打开产品市场而不是官方插件页。',
    retireWhen: '产品决定恢复侧栏「更多」时删除前半；上游「浏览插件」可配置目标后改用配置。',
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
    id: 'market.plugin-manager-named-listing',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'workaround',
    files: { manager: 'packages/boot/plugin-manager/src/index.ts' },
    apply: ({ manager }) => ({ manager: namedListing(manager) }),
    why: '应用启动后第一次打开插件市场要等约 40 秒（T0138，主控实测 migration 接口冷启动 43.5 s）：官方插件管理器的 listBundles() 不收参数，每次对全部 bundle（dsh-base、dsh-web-app 各几百行）同步算行与元数据并占住宿主，市场的其他请求一起排队。加一个只在宿主内部用的 listNamedBundles(names)，市场只列它管的包；@Remote 的 listBundles() 签名不动（网关按参数个数严格校验，改它会让设置里官方「插件」页报错转圈）。',
    retireWhen: '上游 listBundles 接受名单，或整表列举不再按行同步计算时删除。',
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
