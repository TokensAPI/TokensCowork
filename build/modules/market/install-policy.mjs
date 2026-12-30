import { insertAfter, replaceOnce } from '../../pipeline/anchors.mjs'

// InstallBundle 是公开 RPC，不能把来源授权放在调用者能填写的 options 里。
// 市场校验预览、Creator 验证生成目录之后，才调用没有 @Remote 的宿主方法。
function restrictManager(source, product) {
  const bundle = JSON.stringify(product.officialBase.productBundle.package)
  let text = insertAfter(source, 'export class PluginManager extends TypertRemoteService {\n',
    `  get productMarketOnly(): boolean {
    return this.profile.name === 'desktop' || this.profile.startedBundles.includes(${bundle})
  }

`, 'desktop profile')
  text = insertAfter(text, '  installBundle(spec: string, options?: InstallBundleOptions): Promise<ChangeResult> {\n',
    `    if (this.productMarketOnly) return Promise.resolve({
      changed: false, application: 'failed', stage: 'install', target: spec,
      error: { code: 'operation-error', diagnostic: '请从 TokensCowork 插件市场安装。' },
    })
    return this.installProductBundle(spec, options)
  }

  /** Host only. The market and the approved local UI creator validate the target first. */
  installProductBundle(spec: string, options?: InstallBundleOptions): Promise<ChangeResult> {
`, 'host-only installation')
  // 原生更新流程会先卸载旧包，必须在开始时拒绝。
  text = insertAfter(text, '  async updateBundle(name: string, version: string, options?: UpdateBundleOptions): Promise<PluginUpdateResult> {\n',
    `    if (this.productMarketOnly) return {
      from: '', to: version, step: 'check',
      result: { changed: false, application: 'failed', stage: 'install', target: name,
        error: { code: 'operation-error', diagnostic: '请从 TokensCowork 插件市场更新。' } },
    }
`, 'refuse before removal')
  text = insertAfter(text, '    return this.readBundles(only).map((bundle) => {\n',
    '      if (this.productMarketOnly) return bundle\n', 'native update entry')
  return replaceOnce(text, 'new Map(OFFICIAL_ON_DEMAND_CATALOG.map(',
    'new Map((this.productMarketOnly ? [] : OFFICIAL_ON_DEMAND_CATALOG).map(', 'on-demand catalog')
}

// 打包自检只安装用例刚写入的固定目录。先验证公开入口拒绝，再走与市场相同的宿主安装方法。
function smokeInstallation(source) {
  return replaceOnce(source,
    '        response.end(JSON.stringify(await ctx.pluginManager.installBundle(${JSON.stringify(installedPlugin)})))',
    `        const fixture = \${JSON.stringify(installedPlugin)}
        const denied = await ctx.pluginManager.installBundle(fixture)
        if (denied.changed !== false || denied.application !== 'failed' ||
            denied.error?.diagnostic !== '请从 TokensCowork 插件市场安装。') {
          throw new Error('desktop runtime: expected market-only rejection for direct installation')
        }
        response.end(JSON.stringify(await ctx.pluginManager.installProductBundle(fixture)))`,
    'desktop smoke installation')
}

export const installPolicy = {
  id: 'market.install-policy',
  phase: 'prepare',
  upstream: ['harness', 'product'],
  kind: 'customization',
  files: {
    manager: 'packages/boot/plugin-manager/src/index.ts',
    tools: 'packages/boot/plugin-manager/src/tools.ts',
    creator: 'packages/extensions/creation-recommendations/src/index.ts',
    smoke: 'apps/desktop/scripts/smoke-runtime.ts',
  },
  apply: ({ manager, tools, creator, smoke }, { product }) => ({
    manager: restrictManager(manager, product),
    smoke: smokeInstallation(smoke),
    tools: replaceOnce(tools, '      await approveEscalation({',
      `      if (args.action === 'install_bundle' && ctx.pluginManager.productMarketOnly) {
        throw new ToolArgsError(['请从 TokensCowork 插件市场安装。'])
      }
      await approveEscalation({`, 'refuse direct agent installs before approval'),
    creator: replaceOnce(creator, '    const result = await Promise.race([this.ctx.pluginManager.installBundle(directory), this.stopped.promise])',
      `    const manager = this.ctx.pluginManager
    const install = manager.installProductBundle ?? manager.installBundle
    const result = await Promise.race([install.call(manager, directory), this.stopped.promise])`, 'validated local view'),
  }),
  why: '外部插件只从产品市场安装和更新，工具、公开安装接口与按需目录不能另选来源。AI 本地界面沿用创建确认与生成包校验。',
  retireWhen: '上游提供宿主级来源控制时，复测市场、安装前拒绝、更新保留旧包和本地创建流程。',
}
