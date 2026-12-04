# 市场覆盖（market）

负责桌面市场的固定来源、账户授权、私有 Registry、插件更新、发现首页，以及侧栏「插件」页上与市场相关的界面收敛。主题弹窗定位已由 UI 0.2.24 自身修复，不再在构建中改写。
来源配置读取 `market/server/source.config.json` 与生成的 `source.json`；覆盖只加工 staging，源码子模块保持只读。

Desktop v2.0.18 起所有包操作由官方插件管理器执行，市场不再自己调 pnpm。因此两件事改了落点：

- **私有 Registry 鉴权与下载预算**走 Profile 目录下一份**临时 `.npmrc`**：一次操作写一次、`finally` 删掉，被杀进程留下的残留在服务启动时按产品标记清掉；用户自己的 `.npmrc` 一律不覆盖（遇到就让这次操作失败并提示）。不是持久化改写 Profile 的包管理器配置。Windows 不强制 `0o600`，那里靠的是文件存在的时间窗而不是权限位。只有产品作用域被路由到私有 Registry，第三方依赖仍按官方管理器询问的 registry 解析。
- **插件更新**没有原地升级可用（`installBundle` 在 `hmr` 已挂载时拒绝覆盖已依赖的包），改为「先移除再安装」，与官方插件页的更新按钮同一语义。两步不是原子的：移除失败什么都没变，安装失败插件已被移除，文案分开说。
- **「即时生效」只对插件自己的模块成立**：插件依赖的共享模块（真机上是 undici）若已在进程里加载，宿主 HMR 以 `module-comparison` 为由沿用旧代码，插件实际跑在「新代码 + 旧依赖」上。官方管理器把这件事报成 `restart-required` + `restartReason`，产品把它记在 Profile 的安装服务里、经状态端点交给界面，面板顶部常驻横幅说明是哪个插件、为什么要重启，并用宿主的 `desktopActions.requestRestart()` 提供「立即重启」。

## 文件职责

| 文件 | 负责什么 |
| --- | --- |
| [overlays.mjs](overlays.mjs) | 登记表：47 条市场覆盖的目标文件、执行顺序、原因与删除条件 |
| [market-source-overlay.mjs](market-source-overlay.mjs) | 固定唯一来源、修复旧来源、Fake-IP 网络适配（含插件图标的拉取）、隐藏来源管理及统一品牌文案 |
| [market-auth-overlay.mjs](market-auth-overlay.mjs) | 当前 API Key 目录鉴权（目录、名册与插件更新说明 `/v1/plugins/<id>/notes`）、Key 切换缓存失效、不持久化授权目录、防止凭据向第三方透传 |
| [market-update-overlay.mjs](market-update-overlay.mjs) | npm 插件检查、确认和执行更新（按官方插件页同一语义先卸载再安装），保留配置与选中状态 |
| [market-restart-overlay.mjs](market-restart-overlay.mjs) | 把官方管理器的 `restart-required` / `restartReason` 记进安装服务、经状态端点交给界面，面板顶部的待重启横幅与「立即重启」端点 |
| [market-registry-overlay.mjs](market-registry-overlay.mjs) | 私有包身份、schema、版本验证，以及「一次操作写一次」的临时 `.npmrc` 安装路由；服务端凭据留在服务端 |
| [market-network-overlay.mjs](market-network-overlay.mjs) | 慢链路下的下载预算（写进同一份临时 `.npmrc`）与超时失败的用户文案 |
| [market-home-overlay.mjs](market-home-overlay.mjs) | 默认发现页、卡片右上角的安装状态标记（未装绿色描边「+」、已装灰色「✓」加略深底色、有新版蓝色描边刷新图标；点它同点卡片）与底部标签行的「可安装 / 已安装 / 可更新」状态标签（发现页挂载时做一次更新检查，本地清单先画；点 ↻ 重拉目录后再查一次）、详情自动检查更新和失败重试、目录更新时间按本地时区显示；复用原生布局与操作 |
| [market-desktop-overlay.mjs](market-desktop-overlay.mjs) | Desktop 正常启动固定市场提供者并修复旧偏好、固定关掉官方「自定义插件市场」bundle 并清掉它预置的索引源，保留 Safe Mode 例外 |
| [market-plugin-controls-overlay.mjs](market-plugin-controls-overlay.mjs) | 侧栏「插件」页：市场区只留产品市场一张卡（去掉 dsh-market、来源配置弹窗与启用开关），隐藏官方「自定义插件市场」bundle 与远程控制卡 |
| [market-plugin-page-overlay.mjs](market-plugin-page-overlay.mjs) | 官方插件页去掉「添加插件」入口（安装统一走插件市场），并去掉它在侧栏的那一行（插件页仍从设置页「前往插件页面」进入） |
| [market-docs-link-overlay.mjs](market-docs-link-overlay.mjs) | 右上角与卡片上的「来源」换成「教程」（「当前教程: TokensCowork」/「教程: TokensCowork」），点击在浏览器打开插件文档中心并已登录：宿主侧用当前 Key 换一次性登录码，地址里只带登录码；并调整相关上游用例 |
| [market-notes-overlay.mjs](market-notes-overlay.mjs) | 插件更新说明（T0114）：宿主本地路由 `/api/community-market/plugin-notes` 经同一个受限客户端与 Key 钩子读市场 `/v1/plugins/<id>/notes?from=&to=`，只交回版本、日期与中英文正文；详情在介绍下方显示「v<已装> → v<最新> 更新了什么」（折叠、可展开），「确认更新插件」在版本表下列出范围内每一版（区域滚动）；按界面语言取中文或英文、缺则显示另一种并注明，正文按段落 / 列表 / 加粗 / 行内代码渲染成文本节点，读不到不挡安装与更新；并补上 api.js 替身、路由个数与产品回归 |
| [market-sidebar-panel-overlay.mjs](market-sidebar-panel-overlay.mjs) | 侧栏上方的「插件」点开就是插件市场：去掉底部浮层启动器，注册主区域面板（原浮层标题 + 同一个市场面板）与侧栏行（图标沿用官方插件页），并相应调整上游两份注册用例 |
| [market-catalog-verify.mjs](market-catalog-verify.mjs) | 校验生成来源、产品组件清单和初始 SQLite 目录；产品输入检查自动调用 |
| `*-overlay.test.mjs` | 外层覆盖代码回归，直接对照固定上游输入 |
| [overlays.test.mjs](overlays.test.mjs) | 按登记表实际装配市场源码；重复应用与后期锚点失配均报出覆盖 id 且不写入 |
| [market-routing-integration.test.mjs](market-routing-integration.test.mjs) | 直接验证现有服务路由的 SQLite 授权、归档下载、撤权及包名歧义；不再加工服务源码 |
| `market-update.spec.ts`、`market-registry-candidates.spec.ts`、`market-home-ui-tests.inc` | 复制或拼接到 staging，由 Market 的 Vitest 执行功能和界面行为回归 |
| [review.json](review.json) | pin 基线与验证证据 |

## 执行顺序

`prepare` 阶段按登记顺序执行：

1. 产品来源和网络适配 → 当前 Key 鉴权。
2. 插件更新 → 私有 Registry → 客户端 API。
3. 发现首页和样式 → 市场改为侧栏上方「插件」打开的主区域面板 → 本地时间 → 插件文档入口 → 发现页首屏延迟 → 待重启横幅 → 插件更新说明 → 最终品牌文案。
4. 适配上游测试、载入产品回归模板。
5. Desktop 侧：固定市场提供者 → 固定关掉官方自定义市场 bundle（及其用例）→ 插件页市场区收敛 → 隐藏远程控制卡 → 隐藏官方自定义插件市场。

覆盖函数只转换内容，后一步读取前一步结果；执行器在整个阶段成功后才写盘，锚点失配时市场文件不会部分改写。不支持对已加工源码重复应用。

Desktop 提供者策略和主题弹窗修复也由 prepare 单独调用。编译后 `check` / Windows 构建运行完整 Market 检查；macOS 构建编译同一产品市场。跨模块顺序见[模块总览](../README.md)。

市场服务源码已原生支持共享 Registry 路由，旧部署覆盖及副本入口已移除。服务部署走[部署 · 插件市场](../../../.github/workflows/deploy-plugin-market.yml)，不由 Desktop 装配触发。

## 验证与诊断

在仓库根目录运行：

| 命令 | 检查什么 |
| --- | --- |
| `yarn test:build market` | 外层覆盖、真实入口装配和本地 SQLite 权限回归；不联网、不安装包、不启动 Electron |
| `yarn market:check` | 产品目录与生成清单一致性 |
| `yarn test:market` | 外层市场服务及部署脚本；不部署 |
| `yarn product:overlays market --check` | 覆盖记录与关联源码 pin；变化待复查时返回失败，不自动更新基线 |

完整 staging 中执行 `yarn workspace dsh-community-market check`，才会运行复制进去的 TypeScript / TSX 功能用例。测试文件不承担局部覆盖装配；更新后的覆盖应从新上游副本通过 prepare 应用。

三个诊断脚本仅手动执行，需要已编译 staging 和联网，可用 `PRODUCT_STAGE_NAME=desktop-<名称>` 指定隔离目录：

| 脚本 | 检查什么 |
| --- | --- |
| [market-live-regression.mjs](market-live-regression.mjs) | 公开目录、兼容域名、元数据和归档摘要，以及临时 Profile 的真实安装、更新检查和卸载 |
| [market-private-install-regression.mjs](market-private-install-regression.mjs) | 从公开测试包获取归档，在 localhost / SQLite 夹具中验证真实 pnpm 安装、Key 传递和撤权 |
| [market-agent-cli-regression.mjs](market-agent-cli-regression.mjs) | 新建 DSH_HOME，验证原生 CLI 的私有包路由限制及显式指定共享路由后的安装、移除 |

诊断不发布包、不修改生产权限，也不使用用户 Profile。自动化通过仍需另做真实宿主视觉、账户权限及安装验收；具体缺口保留在 review.json。
