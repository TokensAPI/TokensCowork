# TokensCowork 插件市场（@tokensapi/dsh-market）

[English](README.md)

TokensCowork 0.8 起跑在官方 DeepSeek Harness 桌面端（DSH 0.2.3）上，插件市场是产品自己的内置插件：
与 0.7 一致，侧栏只有一个「插件」，点开就是市场自己的页面（`main` 面板 + `sidebar.panellist` 行）：发现 / 已安装 / 来源，每次打开都是「发现」。
官方插件页（内置插件配置、实验性插件）只从设置「插件管理」进入。

来源：由 anywhere-labs `dsh-community-market`（MIT，见 [LICENSE](LICENSE)）加上 TokensCowork 0.7.x 的 39 条市场覆盖收进源码而来，
按 DSH 0.2.3 适配。

## 行为

- **目录**：固定为 market.tokensapi.ai 的产品目录；带 TokensAPI Key 时可见受限插件。Key 只在 Host 内存里经凭据服务读取，不写入磁盘。
- **安装 / 更新**：从私有 Registry 安装，版本取市场当前对该账号的灰度答案；安装时临时写入的 `.npmrc` 用完即删。
  安装、更新都在市场里完成（官方插件页的安装对话框带不了 Key 和灰度答案）；卡片标出可安装 / 已安装 / 可更新，
  打开已安装插件可更新，并可「在『已安装』中管理」（官方插件页的启停与卸载）。刷新时重新检查更新。
- **更新说明**：详情与更新确认里显示中英文更新说明。
- **需要重启**：变更要重启才生效时显示横幅；桌面端提供 `desktopActions.requestRestart`，「立即重启」走官方退出确认（有任务在跑才询问）。
- **0.7 插件重装**：从 0.7.x 升级后首次打开「发现」，按桌面端迁移记录 `~/.tokenscowork/tokenscowork-migration.json`
  列出当前 profile 缺少、且目录里仍有的插件，一键按当前灰度答案依次重装；选择记在 `migration/0.7/market-reinstall.json`。

产品层的配套改动（官方插件页不占侧栏、不出「添加插件」、隐藏市场自身与官方实验性市场、内置插件不能停用；桌面端重启服务）在
`build/modules/market/overlays.mjs`。

## 开发与测试

源码在 TokensCowork 仓库 `packages/dsh-market`，构建时复制进 staging 的产品工作区（`tokenscowork/packages/dsh-market`），
依赖固定版本的 DSH 工作区包。

```bash
node build/build.mjs market   # staging + 安装 + 上游构建 + 本包类型检查、构建与用例
```

CI：`.github/workflows/market-plugin.yml`。
