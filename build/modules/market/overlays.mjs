/* ====================================================================
 * market：产品插件市场 @tokensapi/dsh-market 与官方插件页的衔接
 * - 市场源码是仓库里的独立包 packages/dsh-market（product.json officialBase.market.source），
 *   由 anywhere-labs dsh-community-market（MIT）+ 0.7.x 的 39 条市场覆盖收进源码而来，
 *   按 DSH 0.2.3 适配；这里只把它放进 staging 的产品工作区随安装包内置。
 *   包自己的构建与测试：node build/build.mjs market（CI：market-plugin.yml）。
 * - 只有一个「插件」（与 0.7 一致）：侧栏「插件」是市场自己的页面（市场源码注册主区域面板与侧栏行），
 *   每次打开都是「发现」；官方插件页不占侧栏、不出「添加插件」，从市场「内置插件设置」进入，
 *   内置插件与产品层在那里不能停用；侧栏「更多」菜单关闭。
 * - Desktop 重启服务：Host 提供 desktopActions.requestRestart，经 Host 已有 IPC 交给
 *   Electron 主进程，按常规退出确认（有任务在跑才询问）后重启。
 * ==================================================================== */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { insertAfter, replaceOnce } from '../../pipeline/anchors.mjs'
import { builtinPackages, PRODUCT_PACKAGES, root } from '../../pipeline/paths.mjs'
import { installPolicy } from './install-policy.mjs'

const assets = resolve(import.meta.dirname, 'assets')
const asset = name => readFileSync(resolve(assets, name), 'utf8')

/** 产品市场的侧栏行与主区域面板 id，与 packages/dsh-market/src/client/index.ts 的 MARKET_PANEL_ID 一致。 */
export const MARKET_PANEL_ID = 'tokenscowork-market'

/**
 * 插件页不列出的 bundle：市场自身（它是侧栏「插件」的独立页面）、官方实验性「自定义插件索引」市场、
 * 依赖 DeepSeek 服务的官方附加包，加「powered by dsh」徽章的 DSH 徽章技能。
 */
export function hiddenBundles(source, product) {
  return insertAfter(source, 'export const HIDDEN_BUNDLES: ReadonlySet<string> = new Set([\n',
    '  // TokensCowork: the product market is the sidebar 「插件」 page, and plugins come only from it, so the market bundle\n'
    + '  // and the experimental custom-index market have no card of their own.\n'
    + `  '${product.officialBase.market.package}',\n`
    + "  '@deepseek-ai/dsh-experimental-plugin-market-bundle',\n"
    + '  // TokensCowork: official extras that run on DeepSeek services (DeepSeek account / cloud speech, the official connectors); the product reaches models through TokensAPI only, as in 0.7.x.\n'
    + "  '@deepseek-ai/dsh-experimental-voice-input-bundle',\n"
    + "  '@deepseek-ai/dsh-read-aloud-bundle',\n"
    + "  '@deepseek-ai/dsh-client-ui-connectors',\n"
    + '  // TokensCowork: the badge skill makes the agent stamp 「powered by dsh」 on documents and PRs (upstream branding).\n'
    + "  '@deepseek-ai/dsh-experimental-badge-skill-bundle',\n"
    + "  '@deepseek-ai/dsh-skill-badge',\n",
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
  // rc.3 删除了原来的设置跳转项，跟随官方插件导航的权限和生命周期注册。
  const text = insertAfter(source, "import { PluginsPanelIcon } from './PluginsPanelIcon.tsx'\n",
    "import { useEffect } from 'react'\n"
    + "import type {} from '@deepseek-ai/dsh-client-ui-settings/client'\n", 'settings imports')
  return insertAfter(text, '      yield () => { void disposeNavigation() }\n',
    `      yield ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: PANEL_ID,
        order: 15,
        label: () => t('settingsEntry'),
        inject: () => ({ openPlugins: () => { ctx.layout.selectPanel('tokenscowork-market' as MainPanelId) } }),
      }, function MarketSettingsLink({ close, openPlugins }: { close(): void; openPlugins(): void }) {
        useEffect(() => {
          close()
          openPlugins()
        }, [close, openPlugins])
        return null
      }))
`, 'settings entry')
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

// rc.3 已支持按名查询。只为现有市场包保留宿主方法，不改变 Remote 接口。
export function namedListing(source) {
  return insertAfter(source,
    '    return Promise.resolve().then(() => this.listing(options?.names === undefined ? undefined : new Set(options.names)))\n'
    + '  }\n',
    '\n  listNamedBundles(names: readonly string[]): Promise<BundleInfo[]> {\n'
    + '    return this.listBundles({ names })\n'
    + '  }\n', 'listBundles')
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
  installPolicy,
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
    id: 'market.runtime-compatibility',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'compatibility',
    files: ({ product }) => {
      const dir = `${PRODUCT_PACKAGES}/${product.officialBase.market.directory}`
      return { manifest: `${dir}/package.json`, contract: `${dir}/tests/contracts.spec.ts` }
    },
    apply: ({ manifest, contract }) => {
      // 只增加已验收的基座，后续升级仍须重新验证，不能按当前版本自动放行。
      const prior = '>=0.2.3-alpha.4 <0.3.0-0'
      const range = `${prior} || 0.3.0-rc.3`
      const pkg = JSON.parse(manifest)
      const peers = Object.keys(pkg.peerDependencies).filter(name => name.startsWith('@deepseek-ai/dsh-'))
      if (pkg.engines?.dsh !== prior || !peers.length || peers.some(name => pkg.peerDependencies[name] !== prior)) {
        throw new Error('市场包的 DSH 版本声明已变化，请复核并退役或更新兼容覆盖')
      }
      pkg.engines.dsh = range
      for (const name of peers) pkg.peerDependencies[name] = range
      return {
        manifest: JSON.stringify(pkg, null, 2) + '\n',
        contract: replaceOnce(contract, `toBe('${prior}')`, `toBe('${range}')`, 'market peer contract')
          .replace('one DSH 0.2.3 line', 'the supported DSH runtimes'),
      }
    },
    why: '市场包原有 engines.dsh 排除了 rc.3，宿主启动时会拒绝加载，导致侧栏插件入口消失。同步校验 DSH peer 范围。',
    retireWhen: '市场源码清单和契约测试支持该基座后删除。打包前和安装包内逐个检查兼容性，再验证侧栏与设置均能打开市场。',
  },
  {
    id: 'market.plugins-page-hidden-bundles',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: { lists: 'packages/util/official-bundles/src/plugin-manager.ts' },
    apply: ({ lists }, { product }) => ({ lists: hiddenBundles(lists, product) }),
    why: '只留一个「插件」：市场是侧栏「插件」自己的页面，不再在官方列表里单独成卡片（也就不能在那里被停用）；官方实验性「自定义插件索引」市场、依赖 DeepSeek 服务的官方附加包（语音输入、语音朗读、官方连接器）关闭且不可开启；rc.3 的 Computer Use 已移入 web-app，保留默认开启；会给产出加「powered by dsh」徽章的 DSH 徽章技能隐藏（2026-12-13 自测）。',
    retireWhen: '不删除：产品只从自己的市场装插件。',
  },
  {
    id: 'market.plugins-page-sidebar-entry',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: {
      index: 'packages/client/ui-plugin-manager/src/client/index.ts',
      locales: 'packages/client/ui-plugin-manager/src/client/locales.ts',
      settingsSpec: 'packages/client/ui-settings-general/tests/shell.client.spec.ts',
    },
    apply: ({ index, locales, settingsSpec }) => ({
      settingsSpec: replaceOnce(settingsSpec, "['general', 'models', 'agent-presets', 'remote-connection']",
        "['general', 'models', 'plugins', 'agent-presets', 'remote-connection']", 'product settings sections'),
      index: settingsEntryOpensMarket(noSidebarEntry(index)),
      locales: locales.replace(/^  '?panel'?: '([^']+)',$/gmu, (line, label) =>
        line + `\n  settingsEntry: '${({ 插件: '插件管理', プラグイン: 'プラグイン管理' })[label] ?? label}',`),
    }),
    why: '侧栏只有一行「插件」且点开就是产品市场（市场自己注册这一行和它的页面）；设置「插件管理」也打开产品市场（2026-12-15 用户：两个入口应是同一个页面；官方页冷启动首开要等十几秒到几十秒）。官方插件页（内置插件配置、实验性插件）从市场「已安装」的「内置插件设置」进入。',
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
    why: '产品层（@tokenscowork/desktop-product）与内置插件（登录、模型、市场等）在官方「已安装」里是可关的开关，关掉登录插件就没有登录、关掉产品层就回到官方行为；0.7 的内置插件页只读。按插件管理器自己的只读口径锁定开关与卸载，说明改为「TokensCowork 运行所需」。',
    retireWhen: '上游支持由产品声明受保护的 bundle 后改用官方配置。',
  },
  {
    id: 'market.sidebar-more-menu',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: { index: 'packages/client/ui-entry-customization/src/client/index.ts' },
    apply: ({ index }) => ({ index: entryMenus(index) }),
    why: '用户 2026-12-11 定关掉侧栏「更多」（浏览更多插件 / 创建你的插件）；会话视图与右侧栏的「更多」保留，其中「浏览其他插件」打开产品市场而不是官方插件页。',
    retireWhen: '产品决定恢复侧栏「更多」时删除前半；上游「浏览插件」可配置目标后改用配置。',
  },
  {
    id: 'market.plugins-page-market-updates',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: { manager: 'packages/boot/plugin-manager/src/index.ts' },
    apply: ({ manager }, { product }) => ({ manager: productPluginsUpdateInMarket(manager, product) }),
    why: '产品插件只在市场更新（私有 Registry + 灰度）；官方「已安装」对它们去 npm 公共源查版本，会给出走错源的「更新」（G16）。',
    retireWhen: '上游插件管理器支持按来源 Registry 查更新后改为配置。',
  },
  {
    id: 'market.plugin-manager-named-listing',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'workaround',
    files: { manager: 'packages/boot/plugin-manager/src/index.ts' },
    apply: ({ manager }) => ({ manager: namedListing(manager) }),
    why: '现有市场包通过 listNamedBundles 按名查询，缺少此方法会退回全量扫描。转交 rc.3 原生 listBundles({ names })。',
    retireWhen: '市场包直接调用 listBundles({ names }) 并通过 market-install.spec 后删除。',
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
