# 上游覆盖说明

> 由 `node build/pipeline/overlay-docs.mjs` 从 `build/modules/*/overlays.mjs`、各模块 `review.json`、模块测试与 `build/modules/requirements.json` 生成，**不要手改**；登记变了而本文没重新生成时，`yarn test:build` 与 `yarn product:overlays --check` 失败。

TokensCowork 不改上游子模块，而是在装配目录 `.build/desktop` 里按登记的覆盖（overlay）改写上游 Desktop / DSH / 内置插件。本文逐条说明每个覆盖改了上游什么、为了哪条用户需求、什么时候可以删、上游升级后怎么复查。当前上游基线：Desktop `6a63b9730b`，DSH `687f282e86`（运行时 0.2.1-rc.2）。

## 概览

共 113 条覆盖。删除条件按文字归类为「上游接管即可删」「随其他覆盖删除」「只由产品决定」；「无构建测试」指本模块没有 `.test.mjs` 直接调用该条的转换函数、引用它复制的文件或按模块阶段整体执行它，也没有改写或加入 staging 用例。

| 模块 | 覆盖 | prepare | assemble | installed | plugins | configure | 产品定制 | 版本适配 | 临时修复 | 无删除条件 | 只由产品决定 | 无构建测试 | 无验证证据 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| platform | 21 | 9 | 0 | 1 | 0 | 11 | 4 | 12 | 5 | 0 | 2 | 3 | 4 |
| market | 47 | 45 | 0 | 2 | 0 | 0 | 45 | 2 | 0 | 0 | 4 | 0 | 1 |
| runtime | 19 | 12 | 1 | 5 | 1 | 0 | 5 | 5 | 9 | 0 | 1 | 3 | 0 |
| updates | 6 | 3 | 0 | 0 | 2 | 1 | 3 | 1 | 2 | 0 | 0 | 0 | 0 |
| branding | 13 | 1 | 1 | 3 | 0 | 8 | 12 | 0 | 1 | 0 | 6 | 3 | 0 |
| guard | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 1 | 0 |
| sessionlog | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| session | 5 | 3 | 0 | 2 | 0 | 0 | 4 | 0 | 1 | 0 | 0 | 0 | 0 |
| **合计** | 113 | 75 | 2 | 13 | 3 | 20 | 75 | 20 | 18 | 0 | 13 | 10 | 5 |

**没有删除条件的覆盖（0）**：无

**只由产品决定删除的覆盖（上游升级不会让它们过时，但仍要看 ⚠ 片段）（13）**

- [`platform.windows-store-package`](#platform-windows-store-package)：产品不再上架 Microsoft Store 时删除。
- [`platform.mac-notarization-hook`](#platform-mac-notarization-hook)：始终保留；签名凭据隔离与可恢复公证是产品发布要求。
- [`market.pin-source`](#market-pin-source)：只有产品改回多来源策略才移除。
- [`market.sidebar-panel`](#market-sidebar-panel)：产品重新把市场放回侧栏底部浮层，或恢复官方插件页的侧栏入口时移除。
- [`market.brand-copy`](#market-brand-copy)：产品使用独立品牌期间保留。
- [`market.plugin-page-hide-remote-control`](#market-plugin-page-hide-remote-control)：产品决定正式提供远程控制功能时移除。
- [`runtime.plugin-dependencies`](#runtime-plugin-dependencies)：插件发布版本与产品运行时固定一致时，仍保留作为装配约束；不单独删除。
- [`branding.desktop-patch`](#branding-desktop-patch)：产品使用独立品牌期间保留。
- [`branding.desktop-source`](#branding-desktop-source)：产品使用独立品牌期间保留；旧数据迁移只能在停止支持旧用户后另行决定。
- [`branding.mac-release-identity`](#branding-mac-release-identity)：随产品品牌保留。
- [`branding.icon-configuration`](#branding-icon-configuration)：随产品品牌保留。
- [`branding.product-logo`](#branding-product-logo)：随产品品牌保留。
- [`branding.product-icons`](#branding-product-icons)：随产品品牌保留。

**没有构建测试的覆盖（10）**

- [`platform.mac-adhoc-sign`](#platform-mac-adhoc-sign)：没有正式签名凭据时，用产品的 ad-hoc 签名脚本替换上游 mac 未签名打包的 afterPack 回调。
- [`platform.harness-primary-runtime-lock`](#platform-harness-primary-runtime-lock)：把解释器载荷准备脚本要读的 primary-runtime/lock.json 与 smoke.py 放到 staging 的同一路径。
- [`platform.nsis-resources`](#platform-nsis-resources)：NSIS 解压改用验证过的 Unicode 资源，替换捆绑包里错放的 ANSI nsisunz.dll。
- [`runtime.dsh-version`](#runtime-dsh-version)：Desktop 各 workspace 的 DSH 依赖与 peers 统一为产品固定的运行时版本，冷却期只豁免该版本。
- [`runtime.gui-stderr`](#runtime-gui-stderr)：Windows GUI 启动时写入已断开 stderr 的 EPIPE 不再抛出。
- [`runtime.cli-smoke-platform`](#runtime-cli-smoke-platform)：上游 CLI smoke 的 Node 路径比对适配 Windows 批处理 shim。
- [`branding.desktop-source`](#branding-desktop-source)：Desktop 源码里的产品身份、窗口标题、本地证书名、标题栏与设置文案、安装器提示改为产品，并加入 TokensHarness 旧数据迁移。
- [`branding.mac-release-identity`](#branding-mac-release-identity)：macOS 发布校验按产品名查找应用。
- [`branding.product-icons`](#branding-product-icons)：用上游图标渲染器生成产品的 ICO、ICNS 与各 DPI 托盘位图。
- [`guard.disable-repeat-reminder`](#guard-disable-repeat-reminder)：内置 tokens-loop-guard 时在 cordis.patch.yml 中停用上游 repeat-tool-reminder。

**review.json 没有验证证据的覆盖（5）**

- [`platform.windows-store-app-id`](#platform-windows-store-app-id)：商店包里跳过上游设置 AppUserModelID 的调用，EXE 版不变。
- [`platform.windows-store-package`](#platform-windows-store-package)：electron-builder 配置增加 appx（MSIX）目标与商店包标识。
- [`platform.windows-store-assets`](#platform-windows-store-assets)：向 build/appx 放入产品的开始菜单、任务栏与商店图标。
- [`platform.windows-store-manifest`](#platform-windows-store-manifest)：appx 清单模板声明关闭文件与注册表写入重定向。
- [`market.test-upstream-install-specs`](#market-test-upstream-install-specs)：上游安装用例改用真实临时 Profile 目录，并接受产品固定的 npm registry 选项。

## 上游升级检查清单（必做）

升级 Desktop 子模块（`product.json` 的 `desktop.commit`）、DSH（`deepseekHarnessCommit` / `runtimeVersion`）或内置插件 pin 时，按顺序做完，不跳步。目的有两个：找出**上游已经实现、可以删掉**的覆盖，以及找出**会把上游新功能盖住**的覆盖。

1. **改 pin 之前先预检**：`git -C desktop fetch origin` 后运行 `yarn product:overlays --upstream-diff desktop=<候选提交> [dsh=<候选提交>] [plugin:<id>=<候选提交>]`。它不改 pin、不装配，把被覆盖文件的当前版与候选版取进临时目录逐条试跑源码覆盖：
   - `✖` 锚点失配：上游改了这段代码，覆盖要改写；
   - `○` 无变化：上游可能已经实现了同一行为——对照该条的「删除条件」，成立就删除覆盖（连同转换函数、测试与 review.json 里的引用）；
   - `⚠` 片段：上游改动落在覆盖改动处附近（`≈` 表示该条依赖前一条，范围按整条链估计），逐个判断上游是否新增了功能而我们的覆盖会盖住或绕开它（同类开关、更新入口、文案、菜单项、路由）；`--all-hunks` 显示其余片段全文；
   - 「整文件替换」：上游对该文件的任何改动都会被产品版本盖住，逐条看；
   - 已安装 npm 包：DSH 包列出包源码目录的改动统计，第三方包（pi-ai、app-builder-lib 等）用 `npm diff` 比较新旧版本里被覆盖的文件。
2. **改 pin 后跑体检**：`yarn product:overlays --doctor` 真实装配一次（含 installed / plugins / configure 阶段与已编译 npm 包），处理全部 ✖ 与 ○；`◌` / `·` 需 `yarn product:check-desktop` 完整装配后再判。
3. **逐条评估删除条件**：对下文每一条覆盖读「删除条件」，按新上游判断是否已成立——不只看 ○。产品定制要看上游是否提供了可替代的公开配置；临时修复在临时 staging 停用该条，用同一失败案例验证上游已修复后才删。「只由产品决定」的条目不因上游升级删除，但仍要看 ⚠ 片段。
4. **记录决定**：每条「保留 / 改写 / 删除」的结论与证据写进对应模块 `review.json` 的 `evidence`，`baseline` 更新为新 pin；然后运行 `node build/pipeline/overlay-docs.mjs` 重新生成本文。
5. **回归**：`yarn test:build`、`yarn product:overlays --check`（含本文是否过期）、`yarn product:check`，以及[上游升级检查指南](upstream-upgrade.md)第 4 节的平台验收。

新增覆盖时，登记必须带 `changes`（改了上游什么，一句话）、`requirements`（需求编号，见 `build/modules/requirements.json`）、`why` 与 `retireWhen`，缺任一项或本文未重新生成，`yarn test:build` 与 `yarn product:overlays --check` 都会失败。

## 按需求分类的覆盖

每条覆盖写在它的第一个需求下；其余需求下列「另见」。

### A. 品牌与产品身份

<a id="req-a1"></a>

#### A1 应用名、窗口标题、菜单、关于、托盘、原生对话框、安装/卸载器都显示 TokensCowork，看不到 DeepSeek 字样。

##### `branding.desktop-source`

<a id="branding-desktop-source"></a>

- **模块 · 阶段 · 类型**：branding · configure · 产品定制（customization）
- **上游输入**：`desktop`、`product`
- **修改目标**：`desktop/dsh-plugin-desktop/src/product-identity.ts`、`desktop/dsh-plugin-desktop/src/main.ts`、`desktop/dsh-plugin-desktop/src/index.ts`、`desktop/dsh-plugin-desktop/src/lan-https-certificate.ts`、`desktop/dsh-plugin-desktop/src/client/DesktopFrameTitlebarView.tsx`、`desktop/dsh-plugin-desktop/src/client/desktop-settings-locales.ts`、`desktop/dsh-plugin-desktop/build/assistedMessages.yml`
- **改动**：Desktop 源码里的产品身份、窗口标题、本地证书名、标题栏与设置文案、安装器提示改为产品，并加入 TokensHarness 旧数据迁移。
- **需求**：A1 应用名、窗口标题、菜单、关于、托盘、原生对话框、安装/卸载器都显示 TokensCowork，看不到 DeepSeek 字样。；C4 更老的 0.5 / TokensHarness 用户也能升级，旧设置（含联网搜索 free-search）不丢。
- **原因**：产品身份唯一来源、窗口标题、本地证书名、标题栏与设置文案、安装器提示，以及 TokensHarness 旧用户数据迁移。
- **删除条件**：产品使用独立品牌期间保留；旧数据迁移只能在停止支持旧用户后另行决定。（只由产品决定）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
- **测试**：**无构建测试**
- **验证证据**（review.json）：
  - 2026-10-10：25 项品牌行为回归、外层 107 项构建测试、独立 staging 完整编译及只读品牌门禁通过
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `branding.native-copy`

<a id="branding-native-copy"></a>

- **模块 · 阶段 · 类型**：branding · configure · 产品定制（customization）
- **上游输入**：`desktop`、`product`
- **修改目标**：`desktop/dsh-plugin-desktop/src/native-dialog-copy.ts`、`desktop/dsh-plugin-desktop/src/tray-locale.ts`、`desktop/dsh-plugin-desktop/src/recovery-copy.ts`、`desktop/dsh-plugin-desktop/src/notifications.ts`、`desktop/dsh-plugin-desktop/src/client/directory-picker.ts`、`desktop/dsh-plugin-desktop/src/native-ui/desktop-dialog.html`、`desktop/dsh-plugin-desktop/src/native-ui/recovery.html`、`desktop/dsh-plugin-desktop/src/native-ui/setup-wizard.html`、`desktop/dsh-plugin-desktop/src/native-ui/compatibility-chrome.html`、`desktop/dsh-plugin-desktop/src/native-ui/compatibility-chrome/main.tsx`、`desktop/dsh-plugin-desktop/src/setup-wizard-copy.ts`、`desktop/dsh-plugin-desktop/src/remote-control-offer.ts`、`desktop/dsh-plugin-desktop/src/desktop-terminal.ts`、`desktop/dsh-plugin-desktop/src/desktop-plugins.ts`、`desktop/dsh-plugin-desktop/src/desktop-boot-recovery.ts`、`desktop/dsh-plugin-desktop/src/desktop-data-directory.ts`、`desktop/dsh-plugin-desktop/src/windows-volume-diagnostics.ts`、`desktop/dsh-plugin-desktop/src/workspace-admission.ts`、`desktop/dsh-plugin-desktop/src/update-lifecycle.ts`、`desktop/dsh-plugin-desktop/src/bin.ts`
- **改动**：原生对话框、托盘、恢复窗口、通知、终端与原生页面标题里的上游品牌替换为产品名。
- **需求**：A1 应用名、窗口标题、菜单、关于、托盘、原生对话框、安装/卸载器都显示 TokensCowork，看不到 DeepSeek 字样。
- **原因**：原生对话框、托盘、恢复窗口、通知、终端与原生页面标题只含显示文案，整体替换上游品牌。
- **删除条件**：产品使用独立品牌期间保留；上游不再带品牌的文件从列表中移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/branding/branding-overlay.test.mjs`。
- **测试**：`build/modules/branding/branding-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：25 项品牌行为回归、外层 107 项构建测试、独立 staging 完整编译及只读品牌门禁通过
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `branding.mac-release-identity`

<a id="branding-mac-release-identity"></a>

- **模块 · 阶段 · 类型**：branding · configure · 产品定制（customization）
- **上游输入**：`desktop`、`product`
- **修改目标**：`desktop/dsh-plugin-desktop/scripts/verify-mac-release.ts`
- **改动**：macOS 发布校验按产品名查找应用。
- **需求**：A1 应用名、窗口标题、菜单、关于、托盘、原生对话框、安装/卸载器都显示 TokensCowork，看不到 DeepSeek 字样。
- **原因**：macOS 发布校验按产品名查找应用；架构与签名逻辑仍由 platform 负责。
- **删除条件**：随产品品牌保留。（只由产品决定）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
- **测试**：**无构建测试**
- **验证证据**（review.json）：
  - 2026-10-10：25 项品牌行为回归、外层 107 项构建测试、独立 staging 完整编译及只读品牌门禁通过
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `branding.installed-runtime`

<a id="branding-installed-runtime"></a>

- **模块 · 阶段 · 类型**：branding · configure · 产品定制（customization）
- **上游输入**：`dsh`、`desktop`、`product`
- **修改目标**：`npm @agents-anywhere/dsh-bridge-next · lib/client.js`、`npm @deepseek-ai/{dsh-client-ui-directory-picker-browse,dsh-client-ui-layout,dsh-app-boot,dsh-web-app}`、`npm @deepseek-ai/dsh-web-frontend · dist/index.html`
- **改动**：已编译 npm 运行时里的标题、提示词、预设与错误文案改为产品名，并隐藏手机连接侧栏入口。
- **需求**：A1 应用名、窗口标题、菜单、关于、托盘、原生对话框、安装/卸载器都显示 TokensCowork，看不到 DeepSeek 字样。；A9 不露出远程控制入口（产品不提供手机/远程控制）。
- **原因**：已编译 npm 运行时的标题、提示词、声明式预设与错误文案改为产品名；隐藏上游手机连接（Agents Anywhere）侧栏入口。
- **删除条件**：随产品品牌保留；上游提供可配置的导航开关时评估移除云入口隐藏。（上游接管即可删）
- **升级复查**：
  - 生成型步骤，`--doctor` 不执行（显示 ·）：`yarn product:check-desktop` 完整装配后核对产物。
  - 改 pin 前：`--upstream-diff dsh=<候选提交>` 列出目标 DSH 包源码目录的改动统计；锚点以安装后的 `--doctor` 为准。
  - 第三方 npm 包：对比新旧锁文件里的版本，用 `npm diff --diff=<包>@<旧> --diff=<包>@<新>` 看目标文件。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/branding/branding-overlay.test.mjs`。
- **测试**：`build/modules/branding/branding-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：固定依赖 locale/t 侧栏注册的行为回归、独立 staging 只读门禁通过
  - 2026-10-10：25 项品牌行为回归、外层 107 项构建测试、独立 staging 完整编译及只读品牌门禁通过
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

<a id="req-a2"></a>

#### A2 应用、程序坞/任务栏、托盘和安装包使用 TokensCowork 图标。

##### `branding.icon-configuration`

<a id="branding-icon-configuration"></a>

- **模块 · 阶段 · 类型**：branding · configure · 产品定制（customization）
- **上游输入**：`desktop`、`product`
- **修改目标**：`desktop/dsh-plugin-desktop/package.json`
- **改动**：electron-builder 的 macOS、DMG、Windows 图标指向产品图标，麦克风权限提示用产品名。
- **需求**：A2 应用、程序坞/任务栏、托盘和安装包使用 TokensCowork 图标。
- **原因**：macOS / DMG / Windows 图标使用生成的产品图标，麦克风权限提示使用产品名。
- **删除条件**：随产品品牌保留。（只由产品决定）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/branding/branding-overlay.test.mjs`。
- **测试**：`build/modules/branding/branding-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：25 项品牌行为回归、外层 107 项构建测试、独立 staging 完整编译及只读品牌门禁通过
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `branding.product-logo`

<a id="branding-product-logo"></a>

- **模块 · 阶段 · 类型**：branding · configure · 产品定制（customization）
- **上游输入**：`desktop`、`dsh`、`product`
- **修改目标**：`desktop/dsh-plugin-desktop/build/{app-icon.png,logo-mark.png,tray-icon.svg}`、`desktop/dsh-plugin-desktop/scripts/generate-product-icons.mjs`、`npm @deepseek-ai/dsh-web-frontend · dist/{favicon.svg,favicon-dark.svg,tokenscowork-logo.png,manifest.webmanifest}`、`npm @deepseek-ai/dsh-client-ui-primitives · lib/index.js`
- **改动**：前端 Logo、favicon、托盘 SVG 与 Web 清单替换为产品资产。
- **需求**：A2 应用、程序坞/任务栏、托盘和安装包使用 TokensCowork 图标。
- **原因**：前端 Logo、favicon、托盘 SVG 与 Web 清单使用产品资产，并清除旧的派生图标以便重新生成。
- **删除条件**：随产品品牌保留。（只由产品决定）
- **升级复查**：
  - 生成型步骤，`--doctor` 不执行（显示 ·）：`yarn product:check-desktop` 完整装配后核对产物。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 改 pin 前：`--upstream-diff dsh=<候选提交>` 列出目标 DSH 包源码目录的改动统计；锚点以安装后的 `--doctor` 为准。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/branding/branding-overlay.test.mjs`。
- **测试**：`build/modules/branding/branding-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：25 项品牌行为回归、外层 107 项构建测试、独立 staging 完整编译及只读品牌门禁通过
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查
  - 2026-11-10：采用设计包的新图形，产品名仍为 TokensCowork
  - 2026-11-10：按用户要求同步下载页、市场后台及 API 文档的 Logo、favicon 与本地 Quicksand 字体，宿主回退 Logo 同步新图形，UI 插件保持只读

##### `branding.product-icons`

<a id="branding-product-icons"></a>

- **模块 · 阶段 · 类型**：branding · configure · 产品定制（customization）
- **上游输入**：`desktop`、`product`
- **修改目标**：`desktop/dsh-plugin-desktop/build/{app-icon.ico,app-icon.icns,app-icon-mac.png,tray-icon*.png}`
- **改动**：用上游图标渲染器生成产品的 ICO、ICNS 与各 DPI 托盘位图。
- **需求**：A2 应用、程序坞/任务栏、托盘和安装包使用 TokensCowork 图标。
- **原因**：用固定上游的应用图标渲染器生成 ICO、ICNS 与各 DPI 托盘位图。
- **删除条件**：随产品品牌保留。（只由产品决定）
- **升级复查**：
  - 生成型步骤，`--doctor` 不执行（显示 ·）：`yarn product:check-desktop` 完整装配后核对产物。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
- **测试**：**无构建测试**
- **验证证据**（review.json）：
  - 2026-10-10：25 项品牌行为回归、外层 107 项构建测试、独立 staging 完整编译及只读品牌门禁通过
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查
  - 2026-11-10：采用设计包的新图形，产品名仍为 TokensCowork

<a id="req-a3"></a>

#### A3 侧栏品牌和首页标志是 TokensCowork（带产品版本号），没有鲸鱼和「探索未至之境 · 预览版」。

##### `branding.desktop-patch`

<a id="branding-desktop-patch"></a>

- **模块 · 阶段 · 类型**：branding · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`product`
- **修改目标**：`desktop/dsh-plugin-desktop/cordis.patch.yml`
- **改动**：cordis.patch.yml 中停用上游官方 UI 品牌插件，系统提示词的身份行改为产品名。
- **需求**：A3 侧栏品牌和首页标志是 TokensCowork（带产品版本号），没有鲸鱼和「探索未至之境 · 预览版」。；A5 模型自我介绍只说运行在 TokensCowork 里，不提 DeepSeek Harness。
- **原因**：停用上游官方 UI 品牌插件，系统提示词身份行改为产品名。
- **删除条件**：产品使用独立品牌期间保留。（只由产品决定）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/branding/branding-overlay.test.mjs`。
- **测试**：`build/modules/branding/branding-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：25 项品牌行为回归、外层 107 项构建测试、独立 staging 完整编译及只读品牌门禁通过
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查
  - 2026-10-27：用户实测模型自称「运行在 TokensCowork（DeepSeek Harness Web GUI…）里，由 DeepSeek Harness 插件桌面环境承载」

<a id="req-a4"></a>

#### A4 回答进行中的状态行写「正在思考中 / Thinking」，不是「深度求索中 / Deep diving」。

##### `branding.turn-status-copy`

<a id="branding-turn-status-copy"></a>

- **模块 · 阶段 · 类型**：branding · installed · 产品定制（customization）
- **上游输入**：`dsh`
- **修改目标**：`npm @deepseek-ai/dsh-client-ui-chat · lib/client.js`
- **改动**：对话状态行的「深度求索中 / Deep diving」改为产品措辞。
- **需求**：A4 回答进行中的状态行写「正在思考中 / Thinking」，不是「深度求索中 / Deep diving」。
- **原因**：一轮执行中的状态行是上游品牌说法「深度求索中」/「Deep diving」；改语言表的四条值，不依赖渲染后匹配（UI 插件原来的按文字替换在 DSH 0.2.1 改文案后已失效）。
- **删除条件**：上游改为可配置的产品措辞，或该状态行改由插槽提供时移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。
  - 改 pin 前：`--upstream-diff dsh=<候选提交>` 列出目标 DSH 包源码目录的改动统计；锚点以安装后的 `--doctor` 为准。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/branding/turn-status-copy-overlay.test.mjs`。
- **测试**：`build/modules/branding/turn-status-copy-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-26：用户反馈运行状态又变回上游品牌「深度求索中，用时 1分59秒」

<a id="req-a5"></a>

#### A5 模型自我介绍只说运行在 TokensCowork 里，不提 DeepSeek Harness。

另见：[`branding.desktop-patch`](#branding-desktop-patch)（cordis.patch.yml 中停用上游官方 UI 品牌插件，系统提示词的身份行改为产品名。）

<a id="req-a6"></a>

#### A6 不出现上游「意见反馈」、DeepSeek 官方账户页和官方插件推荐。

##### `branding.hide-feedback`

<a id="branding-hide-feedback"></a>

- **模块 · 阶段 · 类型**：branding · installed · 产品定制（customization）
- **上游输入**：`dsh`
- **修改目标**：`npm @deepseek-ai/dsh-client-ui-settings-account · lib/client.js`
- **改动**：侧栏「更多」菜单不再注册「意见反馈」。
- **需求**：A6 不出现上游「意见反馈」、DeepSeek 官方账户页和官方插件推荐。
- **原因**：侧栏“更多”菜单中的“意见反馈”指向上游官方渠道，产品不提供；只移除该菜单项，设置与账号项保留。
- **删除条件**：上游提供隐藏该入口的配置，或产品接入自己的反馈渠道后移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。
  - 改 pin 前：`--upstream-diff dsh=<候选提交>` 列出目标 DSH 包源码目录的改动统计；锚点以安装后的 `--doctor` 为准。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/branding/branding-overlay.test.mjs`。
- **测试**：`build/modules/branding/branding-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `branding.hide-deepseek-account`

<a id="branding-hide-deepseek-account"></a>

- **模块 · 阶段 · 类型**：branding · installed · 产品定制（customization）
- **上游输入**：`dsh`
- **修改目标**：`npm @deepseek-ai/dsh-client-ui-settings-account · lib/client.js`
- **改动**：设置中不再注册 DeepSeek 官方账号页。
- **需求**：A6 不出现上游「意见反馈」、DeepSeek 官方账户页和官方插件推荐。
- **原因**：设置中不显示上游 DeepSeek 官方账号页；产品账号由 tokens-login 的“TokensAPI 账户”页管理。只停止注册该页，账号插件其余逻辑不变。
- **删除条件**：产品改为支持 DeepSeek 官方账号，或上游提供关闭该页的配置时移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。
  - 改 pin 前：`--upstream-diff dsh=<候选提交>` 列出目标 DSH 包源码目录的改动统计；锚点以安装后的 `--doctor` 为准。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/branding/branding-overlay.test.mjs`。
- **测试**：`build/modules/branding/branding-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-12：对 npm 原版 @deepseek-ai/dsh-client-ui-settings-account 0.2.0-rc.2 应用后，DeepSeek 账号页注册条件恒为假，整文…
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

<a id="req-a7"></a>

#### A7 首次启动不出现 DeepSeek 登录/欢迎向导，直接进入 TokensAPI 登录。

##### `runtime.skip-setup-wizard`

<a id="runtime-skip-setup-wizard"></a>

- **模块 · 阶段 · 类型**：runtime · prepare · 产品定制（customization）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/main.ts`
- **改动**：Desktop 启动跳过页面级首次向导并写入 skip 标记（Safe Mode 除外）。
- **需求**：A7 首次启动不出现 DeepSeek 登录/欢迎向导，直接进入 TokensAPI 登录。
- **原因**：使用产品已装配的默认 Profile，跳过页面级首次向导并写入 skip 标记；Safe Mode 不写入。
- **删除条件**：产品恢复向导，或上游提供显式配置时移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/runtime/desktop-runtime-overlay.test.mjs`。
- **测试**：`build/modules/runtime/desktop-runtime-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：页面 onboarding 写入 skip/账户提示关闭，Safe Mode 不写入
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

<a id="req-a8"></a>

#### A8 不向 DeepSeek 发送遥测、会话日志、插件清单，不拉远程配置，不受 DeepSeek 强制更新。

另见：[`updates.disable-official`](#updates-disable-official)（cordis.patch.yml 中停用上游 desktop-updates（官方 DSH Desktop 更新源）。）；[`sessionlog.disable-upstream-setting`](#sessionlog-disable-upstream-setting)（内置 tokens-session-log 时停用上游 Session Log 设置开关。）

<a id="req-a9"></a>

#### A9 不露出远程控制入口（产品不提供手机/远程控制）。

另见：[`branding.installed-runtime`](#branding-installed-runtime)（已编译 npm 运行时里的标题、提示词、预设与错误文案改为产品名，并隐藏手机连接侧栏入口。）

##### `market.plugin-page-hide-remote-control`

<a id="market-plugin-page-hide-remote-control"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/client/plugin-controls.tsx`
- **改动**：Desktop 插件页隐藏 Agents Anywhere 远程控制卡，bundle 启停不变。
- **需求**：A9 不露出远程控制入口（产品不提供手机/远程控制）。
- **原因**：Agents Anywhere 随包分发但产品不露出入口（侧栏入口早已藏掉），2.0.18 又在插件页给它一张带启用开关和「打开面板」的卡。只藏界面，不改 bundle 的启停状态与运行时行为，与产品既有口径一致。
- **删除条件**：产品决定正式提供远程控制功能时移除。（只由产品决定）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/market-plugin-controls-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/market-plugin-controls-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-21（T0037）：新增

### B. 安装、打包与平台

<a id="req-b1"></a>

#### B1 Windows 新安装包直接覆盖 0.7（同一安装标识原地替换、只有一个登记项），应用在运行时会提示先退出。

##### `platform.package-identity`

<a id="platform-package-identity"></a>

- **模块 · 阶段 · 类型**：platform · configure · 产品定制（customization）
- **上游输入**：`desktop`、`product`
- **修改目标**：`desktop/dsh-plugin-desktop/package.json`
- **改动**：改写 Desktop package.json 的产品版本、appId、安装器名称与 GUID、afterSign 回调，并按打包目标剔除异架构原生依赖。
- **需求**：B1 Windows 新安装包直接覆盖 0.7（同一安装标识原地替换、只有一个登记项），应用在运行时会提示先退出。；B6 安装包和安装目录尽量小（0.7.16 起剔除其他架构的原生依赖，体积减约四分之一）。
- **原因**：产品版本、appId、安装器名称与 GUID、afterSign 公证回调；按打包目标剔除异架构原生依赖（Windows 剔 arm64/ia32，单架构 macOS 按上游 x64ArchFiles 清单剔另一个架构），否则安装包翻倍、签名公证时间翻倍。
- **删除条件**：产品身份始终保留；上游支持配置化架构裁剪后缩减对应部分。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/desktop-packaging-overlay.test.mjs`。
- **测试**：`build/modules/platform/desktop-packaging-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：适配新版 macOS 发布准备与 nativeEntries
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `platform.nsis-resources`

<a id="platform-nsis-resources"></a>

- **模块 · 阶段 · 类型**：platform · configure · 临时修复（workaround）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/package.json`
- **改动**：NSIS 解压改用验证过的 Unicode 资源，替换捆绑包里错放的 ANSI nsisunz.dll。
- **需求**：B1 Windows 新安装包直接覆盖 0.7（同一安装标识原地替换、只有一个登记项），应用在运行时会提示先退出。
- **原因**：NSIS 3.12 捆绑包把 ANSI 版 nsisunz.dll 放进 Unicode 目录；保留新编译器，解压改用验证过的资源。
- **删除条件**：electron-builder 资源修复后，覆盖安装与卸载 smoke 通过再删除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
- **测试**：**无构建测试**
- **验证证据**（review.json）：
  - test:build platform 覆盖保护脚本写入及拒绝上游删除用户数据（2026-10-12 从 branding staging 校验迁入配置阶段）
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `platform.windows-installer-guard`

<a id="platform-windows-installer-guard"></a>

- **模块 · 阶段 · 类型**：platform · configure · 临时修复（workaround）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/package.json`、`desktop/dsh-plugin-desktop/build/tokenscowork-upgrade-guard.nsh`
- **改动**：安装器增加升级时的文件占用检查，并让卸载保留用户数据（不采用上游的卸载删数据）。
- **需求**：B1 Windows 新安装包直接覆盖 0.7（同一安装标识原地替换、只有一个登记项），应用在运行时会提示先退出。；B2 卸载应用时保留用户数据。
- **原因**：升级时检查占用、卸载时保留用户数据；拒绝上游改为卸载删除用户数据。
- **删除条件**：上游安装器等效处理占用与卸载，覆盖安装与卸载 smoke 通过后逐项移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/windows-installer-overlay.test.mjs`。
- **测试**：`build/modules/platform/windows-installer-overlay.test.mjs`
- **验证证据**（review.json）：
  - test:build platform 覆盖保护脚本写入及拒绝上游删除用户数据（2026-10-12 从 branding staging 校验迁入配置阶段）
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

<a id="req-b2"></a>

#### B2 卸载应用时保留用户数据。

另见：[`platform.windows-installer-guard`](#platform-windows-installer-guard)（安装器增加升级时的文件占用检查，并让卸载保留用户数据（不采用上游的卸载删数据）。）

<a id="req-b3"></a>

#### B3 macOS 安装包签名并经 Apple 公证，拖入替换旧版即可。

##### `platform.mac-release-verification`

<a id="platform-mac-release-verification"></a>

- **模块 · 阶段 · 类型**：platform · configure · 版本适配（compatibility）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/scripts/verify-mac-release.ts`
- **改动**：上游 macOS 发布校验只校验所选原生架构。
- **需求**：B3 macOS 安装包签名并经 Apple 公证，拖入替换旧版即可。
- **原因**：只校验所选原生架构，保留全部签名与公证门禁。
- **删除条件**：随 platform.mac-single-arch-release 一起移除。（随其他覆盖删除；关联 [`platform.mac-single-arch-release`](#platform-mac-single-arch-release)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/desktop-packaging-overlay.test.mjs`。
- **测试**：`build/modules/platform/desktop-packaging-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：适配新版 macOS 发布准备与 nativeEntries
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `platform.mac-entitlement-arch`

<a id="platform-mac-entitlement-arch"></a>

- **模块 · 阶段 · 类型**：platform · configure · 版本适配（compatibility）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/scripts/verify-mac-entitlements.ts`
- **改动**：上游 entitlements 校验按所选原生架构核对主程序与全部 Helper。
- **需求**：B3 macOS 安装包签名并经 Apple 公证，拖入替换旧版即可。
- **原因**：按所选原生架构核对主程序与全部 Helper 的实际签名。
- **删除条件**：随 platform.mac-single-arch-release 一起移除。（随其他覆盖删除；关联 [`platform.mac-single-arch-release`](#platform-mac-single-arch-release)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/desktop-packaging-overlay.test.mjs`。
- **测试**：`build/modules/platform/desktop-packaging-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：适配新版 macOS 发布准备与 nativeEntries
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

<a id="req-b4"></a>

#### B4 macOS 公证超时后能续接原提交，不用整次重新打包。

##### `platform.mac-notarization-hook`

<a id="platform-mac-notarization-hook"></a>

- **模块 · 阶段 · 类型**：platform · configure · 产品定制（customization）
- **上游输入**：`product`
- **修改目标**：`desktop/dsh-plugin-desktop/scripts/product-notarize.mjs`
- **改动**：加入产品 afterSign 公证脚本：先保存已签名应用与 Apple 提交编号再等待公证，超时可续接。
- **需求**：B4 macOS 公证超时后能续接原提交，不用整次重新打包。
- **原因**：afterSign 先保存已签名应用、摘要和 Apple 提交编号，再等待公证；超时后可由恢复工作流续接原提交。
- **删除条件**：始终保留；签名凭据隔离与可恢复公证是产品发布要求。（只由产品决定）
- **升级复查**：
  - 复制产品文件（doctor 恒为 ✔）：看上游是否在同一路径新增 / 改写了文件，或不再引用它；`--upstream-diff` 把这类文件标为「整文件替换」。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/mac-notarization.test.mjs`。
- **测试**：`build/modules/platform/mac-notarization.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-09：platform 回归覆盖模式选择、原生架构、公证状态/超时、恢复来源与摘要校验、无重提交流程

<a id="req-b5"></a>

#### B5 提供 Microsoft Store 商店版（与 EXE 版数据互通、任务栏图标正确）。

##### `platform.windows-store-app-id`

<a id="platform-windows-store-app-id"></a>

- **模块 · 阶段 · 类型**：platform · prepare · 版本适配（compatibility）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/main.ts`
- **改动**：商店包里跳过上游设置 AppUserModelID 的调用，EXE 版不变。
- **需求**：B5 提供 Microsoft Store 商店版（与 EXE 版数据互通、任务栏图标正确）。
- **原因**：商店包已有包标识分配的应用 ID；程序再设 com.tokensapi.tokenscowork 会让任务栏图标分成两个、通知不显示。商店包里跳过，EXE 版不变。
- **删除条件**：上游按 process.windowsStore 自行跳过，或产品不再上架 Microsoft Store 时删除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/windows-store-overlay.test.mjs`。
- **测试**：`build/modules/platform/windows-store-overlay.test.mjs`
- **验证证据**：**review.json 没有记录**

##### `platform.windows-store-package`

<a id="platform-windows-store-package"></a>

- **模块 · 阶段 · 类型**：platform · configure · 产品定制（customization）
- **上游输入**：`desktop`、`product`
- **修改目标**：`desktop/dsh-plugin-desktop/package.json`
- **改动**：electron-builder 配置增加 appx（MSIX）目标与商店包标识。
- **需求**：B5 提供 Microsoft Store 商店版（与 EXE 版数据互通、任务栏图标正确）。
- **原因**：Microsoft Store 商店包（MSIX）：和 EXE 同一份程序目录多打一个 appx 目标；包标识按 Partner Center 精确填写，不签名（商店收包后签）。
- **删除条件**：产品不再上架 Microsoft Store 时删除。（只由产品决定）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/windows-store-overlay.test.mjs`。
- **测试**：`build/modules/platform/windows-store-overlay.test.mjs`
- **验证证据**：**review.json 没有记录**

##### `platform.windows-store-assets`

<a id="platform-windows-store-assets"></a>

- **模块 · 阶段 · 类型**：platform · configure · 产品定制（customization）
- **上游输入**：`product`
- **修改目标**：`desktop/dsh-plugin-desktop/build/appx/LargeTile.png`、`desktop/dsh-plugin-desktop/build/appx/SmallTile.png`、`desktop/dsh-plugin-desktop/build/appx/Square150x150Logo.png`、`desktop/dsh-plugin-desktop/build/appx/Square150x150Logo.scale-200.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.scale-200.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-16_altform-lightunplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-16_altform-unplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-20_altform-lightunplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-20_altform-unplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-24_altform-lightunplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-24_altform-unplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-256_altform-lightunplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-256_altform-unplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-30_altform-lightunplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-30_altform-unplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-32_altform-lightunplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-32_altform-unplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-36_altform-lightunplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-36_altform-unplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-40_altform-lightunplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-40_altform-unplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-48_altform-lightunplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-48_altform-unplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-64_altform-lightunplated.png`、`desktop/dsh-plugin-desktop/build/appx/Square44x44Logo.targetsize-64_altform-unplated.png`、`desktop/dsh-plugin-desktop/build/appx/StoreLogo.png`、`desktop/dsh-plugin-desktop/build/appx/StoreLogo.scale-200.png`、`desktop/dsh-plugin-desktop/build/appx/Wide310x150Logo.png`、`desktop/dsh-plugin-desktop/build/appx/Wide310x150Logo.scale-200.png`
- **改动**：向 build/appx 放入产品的开始菜单、任务栏与商店图标。
- **需求**：B5 提供 Microsoft Store 商店版（与 EXE 版数据互通、任务栏图标正确）。
- **原因**：electron-builder 的 appx 目标从 build/appx 读开始菜单、任务栏、商店图标；不给就用 Electron 默认图标。浅色任务栏要 lightunplated 变体，否则显示带底板的图标。
- **删除条件**：随 platform.windows-store-package 一起删除。（随其他覆盖删除；关联 [`platform.windows-store-package`](#platform-windows-store-package)）
- **升级复查**：
  - 复制产品文件（doctor 恒为 ✔）：看上游是否在同一路径新增 / 改写了文件，或不再引用它；`--upstream-diff` 把这类文件标为「整文件替换」。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/windows-store-overlay.test.mjs`。
- **测试**：`build/modules/platform/windows-store-overlay.test.mjs`
- **验证证据**：**review.json 没有记录**

##### `platform.windows-store-manifest`

<a id="platform-windows-store-manifest"></a>

- **模块 · 阶段 · 类型**：platform · configure · 版本适配（compatibility）
- **上游输入**：`desktop`
- **修改目标**：`npm app-builder-lib · templates/appx/appxmanifest.xml`、`desktop/dsh-plugin-desktop/build/appxmanifest.xml`
- **改动**：appx 清单模板声明关闭文件与注册表写入重定向。
- **需求**：B5 提供 Microsoft Store 商店版（与 EXE 版数据互通、任务栏图标正确）。
- **原因**：MSIX 默认把 %APPDATA% 下新建的文件夹转到商店私有目录（本机实测）：没装过 EXE 版的电脑上数据外部看不到、和 EXE 版不互通。在 electron-builder 的清单模板上声明关闭文件与注册表写入重定向。
- **删除条件**：electron-builder 的 appx 选项能直接声明关闭写入重定向，或产品不再上架 Microsoft Store 时删除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 第三方 npm 包：对比新旧锁文件里的版本，用 `npm diff --diff=<包>@<旧> --diff=<包>@<新>` 看目标文件。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/windows-store-overlay.test.mjs`。
- **测试**：`build/modules/platform/windows-store-overlay.test.mjs`
- **验证证据**：**review.json 没有记录**

<a id="req-b6"></a>

#### B6 安装包和安装目录尽量小（0.7.16 起剔除其他架构的原生依赖，体积减约四分之一）。

另见：[`platform.package-identity`](#platform-package-identity)（改写 Desktop package.json 的产品版本、appId、安装器名称与 GUID、afterSign 回调，并按打包目标剔除异架构原生依赖。）

<a id="req-b8"></a>

#### B8 Windows 上沙箱命令不闪黑窗、不报 0xC0000142。

##### `platform.windows-acl-assets`

<a id="platform-windows-acl-assets"></a>

- **模块 · 阶段 · 类型**：platform · prepare · 临时修复（workaround）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/windows-acl-host-console.ts`、`desktop/dsh-plugin-desktop/src/windows-acl-infrastructure-fuse.ts`、`desktop/dsh-plugin-desktop/tests/windows-acl-product.spec.ts`
- **改动**：向 Desktop 源码加入产品的无窗口宿主控制台、基础设施熔断实现及其 staging 用例。
- **需求**：B8 Windows 上沙箱命令不闪黑窗、不报 0xC0000142。
- **原因**：宿主控制台、基础设施熔断的实现与其 staging 回归，供下面两条 ACL 覆盖引用。
- **删除条件**：随 platform.windows-acl-console 与 platform.windows-acl-fuse 一起移除。（随其他覆盖删除；关联 [`platform.windows-acl-console`](#platform-windows-acl-console)、[`platform.windows-acl-fuse`](#platform-windows-acl-fuse)）
- **升级复查**：
  - 复制产品文件（doctor 恒为 ✔）：看上游是否在同一路径新增 / 改写了文件，或不再引用它；`--upstream-diff` 把这类文件标为「整文件替换」。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/windows-acl-overlay.test.mjs`。
- **测试**：`build/modules/platform/windows-acl-overlay.test.mjs`、`desktop/dsh-plugin-desktop/tests/windows-acl-product.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-10-10：统一 executeArgv seam 与 onStarted 前熔断安装回归通过
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `platform.windows-acl-console`

<a id="platform-windows-acl-console"></a>

- **模块 · 阶段 · 类型**：platform · prepare · 临时修复（workaround）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/windows-acl-runner.ts`、`desktop/dsh-plugin-desktop/tests/windows-pwsh-sandbox.spec.ts`
- **改动**：上游 ACL 运行器的 AllocConsole 换成产品无窗口控制台。
- **需求**：B8 Windows 上沙箱命令不闪黑窗、不报 0xC0000142。
- **原因**：以产品无窗口控制台替换上游 AllocConsole，修复 0xC0000142 与连续闪窗。
- **删除条件**：上游覆盖等效启动与后台窗口行为，并通过相同 Windows 真机回归后删除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/windows-acl-overlay.test.mjs`。
- **测试**：`build/modules/platform/windows-acl-overlay.test.mjs`、`desktop/dsh-plugin-desktop/tests/windows-pwsh-sandbox.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-10-10：统一 executeArgv seam 与 onStarted 前熔断安装回归通过
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `platform.windows-acl-fuse`

<a id="platform-windows-acl-fuse"></a>

- **模块 · 阶段 · 类型**：platform · prepare · 临时修复（workaround）
- **上游输入**：`desktop`、`dsh`
- **修改目标**：`desktop/dsh-plugin-desktop/src/windows-pwsh-sandbox.ts`
- **改动**：上游 pwsh 沙箱遇到空输出的 0xC0000142 时按会话与模式熔断，不再反复启动。
- **需求**：B8 Windows 上沙箱命令不闪黑窗、不报 0xC0000142。
- **原因**：空输出的 0xC0000142 归类为沙箱基础设施失败，按会话与模式熔断，避免重复启动。
- **删除条件**：上游提供等效 ACL 失败恢复，并通过相同 Windows 真机回归后删除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/windows-acl-overlay.test.mjs`。
- **测试**：`build/modules/platform/windows-acl-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：统一 executeArgv seam 与 onStarted 前熔断安装回归通过
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

<a id="req-b9"></a>

#### B9 （构建工艺）macOS 单架构打包、entitlements、uv/fs-ext 架构、ad-hoc 签名、CLI/解析器用例平台适配、GUI stderr、Profile 启动验收。

##### `platform.mac-adhoc-sign`

<a id="platform-mac-adhoc-sign"></a>

- **模块 · 阶段 · 类型**：platform · prepare · 版本适配（compatibility）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/scripts/mac-unsigned-after-pack.ts`
- **改动**：没有正式签名凭据时，用产品的 ad-hoc 签名脚本替换上游 mac 未签名打包的 afterPack 回调。
- **需求**：B9 （构建工艺）macOS 单架构打包、entitlements、uv/fs-ext 架构、ad-hoc 签名、CLI/解析器用例平台适配、GUI stderr、Profile 启动验收。
- **原因**：无正式签名凭据时，替换上游 afterPack 回调为 ad-hoc 签名。
- **删除条件**：上游提供等效的未签名打包接口后复用。（上游接管即可删）
- **升级复查**：
  - 复制产品文件（doctor 恒为 ✔）：看上游是否在同一路径新增 / 改写了文件，或不再引用它；`--upstream-diff` 把这类文件标为「整文件替换」。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
- **测试**：**无构建测试**
- **验证证据**（review.json）：
  - 2026-10-09：platform 回归覆盖模式选择、原生架构、公证状态/超时、恢复来源与摘要校验、无重提交流程
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `platform.mac-entitlements-plist`

<a id="platform-mac-entitlements-plist"></a>

- **模块 · 阶段 · 类型**：platform · prepare · 版本适配（compatibility）
- **上游输入**：`dsh`
- **修改目标**：`desktop/deepseek-harness/apps/desktop/scripts/macos-entitlements.plist`、`desktop/deepseek-harness/apps/desktop/scripts/jit-entitlements.plist`、`desktop/deepseek-harness/apps/desktop/scripts/node-x64-entitlements.plist`
- **改动**：把上游打包配置引用的 Harness 仓库 entitlements 清单放到 staging 的同一路径。
- **需求**：B9 （构建工艺）macOS 单架构打包、entitlements、uv/fs-ext 架构、ad-hoc 签名、CLI/解析器用例平台适配、GUI stderr、Profile 启动验收。
- **原因**：上游 mac 打包配置与解释器载荷签名都把 entitlements 指向同级 Harness 仓库，而 staging 不复制 Harness；按原路径放入清单，codesign 才能读到。
- **删除条件**：上游把 entitlements 清单移回 dsh-plugin-desktop 内部后移除。（上游接管即可删）
- **升级复查**：
  - 复制产品文件（doctor 恒为 ✔）：看上游是否在同一路径新增 / 改写了文件，或不再引用它；`--upstream-diff` 把这类文件标为「整文件替换」。
  - 改 pin 前：`yarn product:overlays --upstream-diff dsh=<候选提交>` 列出 DSH 仓库中目标文件的上游改动。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/desktop-packaging-overlay.test.mjs`。
- **测试**：`build/modules/platform/desktop-packaging-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `platform.fs-ext-architecture`

<a id="platform-fs-ext-architecture"></a>

- **模块 · 阶段 · 类型**：platform · prepare · 版本适配（compatibility）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/scripts/prepare-fs-ext.ts`
- **改动**：上游 fs-ext 原生绑定准备脚本改为按外层指定的架构编译，不再只按本机架构。
- **需求**：B9 （构建工艺）macOS 单架构打包、entitlements、uv/fs-ext 架构、ad-hoc 签名、CLI/解析器用例平台适配、GUI stderr、Profile 启动验收。
- **原因**：fs-ext 原生绑定按外层显式指定的架构编译，macOS 两个架构分别构建。
- **删除条件**：上游 CLI 接受架构参数后移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/desktop-packaging-overlay.test.mjs`。
- **测试**：`build/modules/platform/desktop-packaging-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：适配新版 macOS 发布准备与 nativeEntries
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `platform.mac-packaged-uv-check`

<a id="platform-mac-packaged-uv-check"></a>

- **模块 · 阶段 · 类型**：platform · configure · 版本适配（compatibility）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/scripts/verify-packaged-runtime.ts`
- **改动**：上游 afterPack 的 uv 检查只检查 DSH_MAC_ARCH 本架构那一个。
- **需求**：B9 （构建工艺）macOS 单架构打包、entitlements、uv/fs-ext 架构、ad-hoc 签名、CLI/解析器用例平台适配、GUI stderr、Profile 启动验收。
- **原因**：上游 afterPack 要求两个架构的 uv 都在包里；剔除异架构后只按 DSH_MAC_ARCH 检查本架构那一个。
- **删除条件**：随 platform.mac-single-arch-release 一起移除。（随其他覆盖删除；关联 [`platform.mac-single-arch-release`](#platform-mac-single-arch-release)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/desktop-packaging-overlay.test.mjs`。
- **测试**：`build/modules/platform/desktop-packaging-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `platform.mac-single-arch-release`

<a id="platform-mac-single-arch-release"></a>

- **模块 · 阶段 · 类型**：platform · configure · 版本适配（compatibility）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/scripts/release-mac.ts`
- **改动**：上游 release-mac 改为只构建 runner 原生架构，公证交给产品回调，DMG 用 ULFO 且不生成 blockmap。
- **需求**：B9 （构建工艺）macOS 单架构打包、entitlements、uv/fs-ext 架构、ad-hoc 签名、CLI/解析器用例平台适配、GUI stderr、Profile 启动验收。
- **原因**：macOS 只构建 runner 原生架构，不重复 Universal；共享质量检查由 Windows 任务承担，公证交给产品回调；DMG 用 ULFO 压缩并不生成 blockmap（产品更新整包下载，不走 electron-updater 差分），缩短打包时间。
- **删除条件**：上游支持配置化架构与质量门禁后缩减；上游自己配置 dmg.format / writeUpdateInfo 时删掉对应两项。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/desktop-packaging-overlay.test.mjs`。
- **测试**：`build/modules/platform/desktop-packaging-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：适配新版 macOS 发布准备与 nativeEntries
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查
  - 2026-10-21：macOS 打包命令加 dmg.format=ULFO 与 dmg.writeUpdateInfo=false（5cedc81）

##### `runtime.gui-stderr`

<a id="runtime-gui-stderr"></a>

- **模块 · 阶段 · 类型**：runtime · prepare · 临时修复（workaround）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/main.ts`、`desktop/dsh-plugin-desktop/src/desktop-logger.ts`
- **改动**：Windows GUI 启动时写入已断开 stderr 的 EPIPE 不再抛出。
- **需求**：B9 （构建工艺）macOS 单架构打包、entitlements、uv/fs-ext 架构、ad-hoc 签名、CLI/解析器用例平台适配、GUI stderr、Profile 启动验收。
- **原因**：避免 Windows GUI 启动时已断开的 stderr 管道再次抛 EPIPE，掩盖启动根因。
- **删除条件**：上游包含等效防护，且断管写入回归通过后删除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
- **测试**：**无构建测试**
- **验证证据**（review.json）：
  - 装配锚点
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `runtime.cli-smoke-platform`

<a id="runtime-cli-smoke-platform"></a>

- **模块 · 阶段 · 类型**：runtime · prepare · 版本适配（compatibility）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/scripts/verify-cli-runtime.mjs`
- **改动**：上游 CLI smoke 的 Node 路径比对适配 Windows 批处理 shim。
- **需求**：B9 （构建工艺）macOS 单架构打包、entitlements、uv/fs-ext 架构、ad-hoc 签名、CLI/解析器用例平台适配、GUI stderr、Profile 启动验收。
- **原因**：上游 CLI smoke 按字符串直比 Node 路径；Windows 批处理 shim 需保留 Electron Node 模式并规范化路径。
- **删除条件**：上游 smoke 支持 Windows shim 路径与 Node 模式后移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
- **测试**：**无构建测试**
- **验证证据**（review.json）：
  - test:build runtime 含 URL 转换
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `runtime.resolver-test-urls`

<a id="runtime-resolver-test-urls"></a>

- **模块 · 阶段 · 类型**：runtime · prepare · 版本适配（compatibility）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/tests/module-resolution.spec.ts`
- **改动**：上游模块解析测试夹具的 file URL 在 Windows 上补盘符。
- **需求**：B9 （构建工艺）macOS 单架构打包、entitlements、uv/fs-ext 架构、ad-hoc 签名、CLI/解析器用例平台适配、GUI stderr、Profile 启动验收。
- **原因**：上游解析测试夹具使用无盘符的 POSIX file URL，Windows 上补盘符；不改生产模块解析。
- **删除条件**：上游夹具支持 Windows 路径后移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
  - 回归：`node --test --test-concurrency=1 build/modules/runtime/runtime-version-overlay.test.mjs`。
- **测试**：`build/modules/runtime/runtime-version-overlay.test.mjs`、`desktop/dsh-plugin-desktop/tests/module-resolution.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - test:build runtime 含 URL 转换
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `updates.profile-menu-check`

<a id="updates-profile-menu-check"></a>

- **模块 · 阶段 · 类型**：updates · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`plugin:tokens-version-updates`
- **修改目标**：`desktop/dsh-plugin-desktop/scripts/verify-profile-boot.mjs`
- **改动**：Profile 启动验收的更新菜单断言改为按产品更新插件是否启用来判定。
- **需求**：B9 （构建工艺）macOS 单架构打包、entitlements、uv/fs-ext 架构、ad-hoc 签名、CLI/解析器用例平台适配、GUI stderr、Profile 启动验收。
- **原因**：停用官方更新后，Profile 启动验收改为：有更新插件时必须出现产品菜单，没有时更新菜单必须全部隐藏。
- **删除条件**：随 updates.disable-official 一起移除。（随其他覆盖删除；关联 [`updates.disable-official`](#updates-disable-official)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/updates/updates-overlay.test.mjs`。
- **测试**：`build/modules/updates/updates-overlay.test.mjs`
- **验证证据**（review.json）：
  - test:build updates 含纯净/产品菜单谓词行为及 Release 配置
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查
  - 2026-10-21：更新插件 pin 换到 0.1.2（0304f85，去掉停发的 dsh-invariants、修复 DSH 0.2 上侧栏下载按钮渲染即崩）

##### `branding.profile-terminal-check`

<a id="branding-profile-terminal-check"></a>

- **模块 · 阶段 · 类型**：branding · configure · 产品定制（customization）
- **上游输入**：`desktop`、`product`
- **修改目标**：`desktop/dsh-plugin-desktop/scripts/verify-profile-boot.mjs`
- **改动**：Profile 启动验收按产品文案查找托盘终端入口。
- **需求**：B9 （构建工艺）macOS 单架构打包、entitlements、uv/fs-ext 架构、ad-hoc 签名、CLI/解析器用例平台适配、GUI stderr、Profile 启动验收。
- **原因**：branding.native-copy 把托盘“Open DSH Terminal”改为产品名；Profile 启动验收同步按产品文案查找终端入口，仍要求该入口存在。
- **删除条件**：随 branding.native-copy 的托盘文案替换一起移除。（随其他覆盖删除；关联 [`branding.native-copy`](#branding-native-copy)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/branding/branding-overlay.test.mjs`。
- **测试**：`build/modules/branding/branding-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

<a id="req-b10"></a>

#### B10 随包提供 Python / Node 运行时与 Office 技能，处理文档、表格、演示文稿不依赖本机环境。

##### `platform.harness-primary-runtime-lock`

<a id="platform-harness-primary-runtime-lock"></a>

- **模块 · 阶段 · 类型**：platform · prepare · 版本适配（compatibility）
- **上游输入**：`dsh`
- **修改目标**：`desktop/deepseek-harness/scripts/primary-runtime/lock.json`、`desktop/deepseek-harness/scripts/primary-runtime/smoke.py`
- **改动**：把解释器载荷准备脚本要读的 primary-runtime/lock.json 与 smoke.py 放到 staging 的同一路径。
- **需求**：B10 随包提供 Python / Node 运行时与 Office 技能，处理文档、表格、演示文稿不依赖本机环境。
- **原因**：2.0.18 起随包分发 Python/Node 解释器载荷，准备脚本从同级 Harness 读 primary-runtime/lock.json 与 smoke.py，而 staging 不复制 Harness；按原路径放入这两个文件。
- **删除条件**：上游把解释器锁文件移进 dsh-plugin-desktop 后移除。（上游接管即可删）
- **升级复查**：
  - 复制产品文件（doctor 恒为 ✔）：看上游是否在同一路径新增 / 改写了文件，或不再引用它；`--upstream-diff` 把这类文件标为「整文件替换」。
  - 改 pin 前：`yarn product:overlays --upstream-diff dsh=<候选提交>` 列出 DSH 仓库中目标文件的上游改动。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
- **测试**：**无构建测试**
- **验证证据**（review.json）：
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

### C. 数据与升级迁移

<a id="req-c4"></a>

#### C4 更老的 0.5 / TokensHarness 用户也能升级，旧设置（含联网搜索 free-search）不丢。

另见：[`branding.desktop-source`](#branding-desktop-source)（Desktop 源码里的产品身份、窗口标题、本地证书名、标题栏与设置文案、安装器提示改为产品，并加入 TokensHarness 旧数据迁移。）

##### `runtime.web-search-settings`

<a id="runtime-web-search-settings"></a>

- **模块 · 阶段 · 类型**：runtime · plugins · 版本适配（compatibility） · 条件启用
- **上游输入**：`dsh`、`plugin:tokens-dsh-web-search`
- **修改目标**：`npm @deepseek-ai/dsh-settings · lib/index.js`
- **改动**：dsh-settings 的旧设置导入把 free-search 命名空间映射到联网搜索插件的 Profile 条目。
- **需求**：C4 更老的 0.5 / TokensHarness 用户也能升级，旧设置（含联网搜索 free-search）不丢。
- **原因**：插件自 0.2.1 起自带 DSH 0.2 设置契约，但从 0.1 一次性导入设置时，宿主只认识自己的分区；旧 free-search 命名空间需映射到联网搜索的 Profile 条目，否则老用户的搜索配置会导入到错误条目。
- **删除条件**：宿主的旧设置导入能识别插件分区，或产品不再支持从 0.5 升级时，通过旧配置导入回归后删除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。
  - 改 pin 前：`--upstream-diff dsh=<候选提交>` 列出目标 DSH 包源码目录的改动统计；锚点以安装后的 `--doctor` 为准。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
  - 回归：`node --test --test-concurrency=1 build/modules/runtime/runtime-version-overlay.test.mjs`。
- **测试**：`build/modules/runtime/runtime-version-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：补充 DSH 0.2 volatile Config、旧 free-search 导入及设置桥 entry id 适配
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

<a id="req-c5"></a>

#### C5 与官方 DeepSeek Harness / DSH 同机安装互不干扰。

##### `runtime.profile-runtime-series`

<a id="runtime-profile-runtime-series"></a>

- **模块 · 阶段 · 类型**：runtime · prepare · 临时修复（workaround）
- **上游输入**：`desktop`、`dsh`
- **修改目标**：`desktop/dsh-plugin-desktop/src/package-overlay.ts`
- **改动**：Profile 装包时，跨 DSH 运行时系列的更高版本包不再替换内置运行时。
- **需求**：C5 与官方 DeepSeek Harness / DSH 同机安装互不干扰。
- **原因**：与官方 DSH 共用 ~/.dsh/profiles/desktop 时，官方程序装入的下一版本系列 DSH 运行时包版本更高，会替换内置运行时并启动失败；跨系列时保留安装包，市场插件等其他包仍按新版本覆盖。
- **删除条件**：产品改用独立的 DSH 数据目录或 Profile，或上游选包时自行拒绝不兼容的运行时系列后删除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
  - 回归：`node --test --test-concurrency=1 build/modules/runtime/profile-package-overlay.test.mjs`。
- **测试**：`build/modules/runtime/profile-package-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-12：自 v0.5.25 合入
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

### D. 登录与账户

<a id="req-d2"></a>

#### D2 点「登录」用自己的默认浏览器登录 TokensAPI（支持密码、Google、钱包等），回来自动配置 API Key。

##### `runtime.open-external`

<a id="runtime-open-external"></a>

- **模块 · 阶段 · 类型**：runtime · prepare · 产品定制（customization）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/host-runtime-bridge.ts`、`desktop/dsh-plugin-desktop/src/runtime.ts`
- **改动**：desktopRuntime 桥新增 openExternal，只放行 HTTPS 与回环 HTTP。
- **需求**：D2 点「登录」用自己的默认浏览器登录 TokensAPI（支持密码、Google、钱包等），回来自动配置 API Key。
- **原因**：tokens-login 在隔离 Host 中没有 shell 能力；在 desktopRuntime 桥上只加 openExternal，仅放行 HTTPS 与回环 HTTP，由默认浏览器完成登录。
- **删除条件**：上游提供可用的外部打开能力，或产品改用服务端设备授权流程后移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/runtime/open-external-overlay.test.mjs`。
- **测试**：`build/modules/runtime/open-external-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-09-22：装配锚点与 CRLF 回归（open-external-overlay.test.mjs 7 项，均以钉住的上游源码为输入，含双侧接线与“只新增这一个能力”）
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

<a id="req-d3"></a>

#### D3 登录后侧栏左下显示账号名，且与上方各行对齐。

##### `branding.sidebar-account-row`

<a id="branding-sidebar-account-row"></a>

- **模块 · 阶段 · 类型**：branding · assemble · 临时修复（workaround） · 条件启用
- **上游输入**：`plugin:tokens-login`
- **修改目标**：`插件 tokens-login · dsh/client.js`
- **改动**：tokens-login 侧栏账号行在已登录且展开时改为 20px 头像、4px 左边距，与上方各行对齐。
- **需求**：D3 登录后侧栏左下显示账号名，且与上方各行对齐。
- **原因**：登录插件照搬上游账号菜单的 24px 头像与 6px 左边距，已登录时头像和名字比上方“插件市场”行偏右；只对已登录且侧栏展开的账号行改为 20px 头像、4px 左边距、6px 间距，与市场行对齐。
- **删除条件**：登录插件或上游账号菜单自行与侧栏其他行对齐后移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 插件 pin 变化时：`yarn product:overlays --upstream-diff plugin:tokens-login=<候选提交>`。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
  - 回归：`node --test --test-concurrency=1 build/modules/branding/branding-overlay.test.mjs`。
- **测试**：`build/modules/branding/branding-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-12：以固定 tokens-login 0.1.10 的 dsh/client.js 为输入，只新增两条已登录且展开状态的规则，原有触发器、收起与未登录样式不变
  - 2026-10-12：tokens-login 升至 0.1.11（3d95c34），dsh/client.js 只改错误提示本地化并在样式表末尾追加 Toast 规则

### E. 模型与对话运行时

<a id="req-e5"></a>

#### E5 长会话里回答不会被压到几百甚至 1 个 token；上下文长度以 TokensAPI 为准。

##### `runtime.output-limit`

<a id="runtime-output-limit"></a>

- **模块 · 阶段 · 类型**：runtime · installed · 临时修复（workaround）
- **上游输入**：`dsh`
- **修改目标**：`npm @earendil-works/pi-ai · dist/api/simple-options.js`
- **改动**：pi-ai 在没有上报用量时发送配置的输出上限，不再按字符估算压低 max_tokens。
- **需求**：E5 长会话里回答不会被压到几百甚至 1 个 token；上下文长度以 TokensAPI 为准。
- **原因**：pi-ai 把每次请求的 max_tokens 压到「窗口 − 估算 − 4096」；DSH 交给它的历史用量恒为空，估算退化成整段对话按 3.5 字符/token 粗估并计入历史思考（回放为 reasoning 字段，TokensAPI 不计入输入），长会话里实际用量 69% 时估算已超窗口，输出上限被压到 907 再到 1，「继续」永远截断（T0095，会话 14d7fdc4）。没有上报用量时改为发送配置的输出上限：压缩阈值 = min(窗口×0.8, 窗口 − 路由声明的 maxTokens（未声明为 0）− headroom 65536)，输入至少比窗口低 65536，容得下本产品发送的 32768；单步越界时 TokensAPI 返回 maximum context length 报错，pi-ai 识别为溢出并由 DSH 压缩恢复。未声明的输出上限若超过 headroom（DSH 0.2.2 默认 128K）须重新评估。
- **删除条件**：DSH 的 pi-ai 适配器向 pi-ai 传入真实用量，或 pi-ai 不再用纯字符估算压低输出上限，并以同一会话数字（估算 257141 / 258116、窗口 262144）回归得到配置上限后删除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。
  - 第三方 npm 包：对比新旧锁文件里的版本，用 `npm diff --diff=<包>@<旧> --diff=<包>@<新>` 看目标文件。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
  - 回归：`node --test --test-concurrency=1 build/modules/runtime/output-limit-overlay.test.mjs`。
- **测试**：`build/modules/runtime/output-limit-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-11-21（T0095）：用户会话 14d7fdc4（deepseek-v4.1-flash、窗口 262144、151 步、37 张图）第 18 轮输出 907 个 t…

<a id="req-e6"></a>

#### E6 每次模型请求都带 X-Session-Id，便于服务端按会话排查。

##### `runtime.session-id-header`

<a id="runtime-session-id-header"></a>

- **模块 · 阶段 · 类型**：runtime · installed · 产品定制（customization）
- **上游输入**：`dsh`
- **修改目标**：`npm @deepseek-ai/dsh-llm-pi-ai · lib/index.js`
- **改动**：dsh-llm-pi-ai 在有会话 id 时给每次模型请求加 X-Session-Id 头。
- **需求**：E6 每次模型请求都带 X-Session-Id，便于服务端按会话排查。
- **原因**：模型服务按会话归集请求需要会话 id：应用发出的每次模型请求在有会话 id 时带 X-Session-Id（T0117），不分服务商、不看域名。会话循环、摘要压缩、标题生成都把 sessionId 交给 dsh-llm-pi-ai，它再作为 options.sessionId 传给 pi-ai；pi-ai 只在 compat.sendSessionAffinityHeaders 打开时才发会话头，而 dsh-llm-pi-ai 把该字段列为不可配置，所以现在请求里没有 X-Session-Id（只有 Responses 协议 pi-ai 自带 session_id / x-client-request-id）。pi-ai 三种协议（OpenAI 兼容、Responses、Anthropic Messages）都把 options.headers 最后合并，只改 streamSimple 这一处调用即全部覆盖。路由自己配置的同名头（不分大小写）优先、不覆盖；值去掉首尾空白后须为可见 ASCII 且不超过 256 字符，否则不加，不改写也不让请求失败。列模型（discoverModels）没有会话，不涉及。
- **删除条件**：上游 dsh-llm-pi-ai 自己发送会话头，或开放 compat.sendSessionAffinityHeaders / sessionAffinityFormat 让路由配置出 X-Session-Id 后删除（锚点消失时 doctor 报失败，核对后删除）。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。
  - 改 pin 前：`--upstream-diff dsh=<候选提交>` 列出目标 DSH 包源码目录的改动统计；锚点以安装后的 `--doctor` 为准。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/runtime/session-header-overlay.test.mjs`。
- **测试**：`build/modules/runtime/session-header-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-12-01（T0117）：用户要求应用发出的每次模型请求带 X-Session-Id（不分服务商、不看域名）

<a id="req-e7"></a>

#### E7 上下文压缩时，模型回的「好的 / 无法完成」之类短文本不会被当成摘要替换掉历史。

##### `runtime.compaction-summary`

<a id="runtime-compaction-summary"></a>

- **模块 · 阶段 · 类型**：runtime · installed · 临时修复（workaround）
- **上游输入**：`dsh`
- **修改目标**：`npm @deepseek-ai/dsh-compaction-basic · lib/index.js`
- **改动**：dsh-compaction-basic 的摘要改为独立系统任务并校验八段 checkpoint，无效摘要保留历史。
- **需求**：E7 上下文压缩时，模型回的「好的 / 无法完成」之类短文本不会被当成摘要替换掉历史。
- **原因**：真实压缩曾返回 ACK / 拒绝式文本并替换历史；摘要改为独立系统任务、历史作为引用数据，并校验八段 checkpoint，无效摘要保留历史。
- **删除条件**：上游提供等效隔离与无效输出保护，并通过 ACK、拒绝、截断、失败保留历史及真实压缩回归后删除；不能只按版本号删除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。
  - 改 pin 前：`--upstream-diff dsh=<候选提交>` 列出目标 DSH 包源码目录的改动统计；锚点以安装后的 `--doctor` 为准。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
  - 回归：`node --test --test-concurrency=1 build/modules/runtime/compaction-overlay.test.mjs`。
- **测试**：`build/modules/runtime/compaction-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：固定 0.2.0-rc.2 安装包的手动/压力/溢出压缩与 replay smoke 通过
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

<a id="req-e9"></a>

#### E9 模型一次工具调用写很长内容（大 HTML、报告）时不会越写越慢。

##### `runtime.streaming-tool-arguments`

<a id="runtime-streaming-tool-arguments"></a>

- **模块 · 阶段 · 类型**：runtime · installed · 临时修复（workaround）
- **上游输入**：`dsh`
- **修改目标**：`npm @earendil-works/pi-ai · dist/api/anthropic-messages.js`、`npm @earendil-works/pi-ai · dist/api/bedrock-converse-stream.js`、`npm @earendil-works/pi-ai · dist/api/mistral-conversations.js`、`npm @earendil-works/pi-ai · dist/api/openai-completions.js`、`npm @earendil-works/pi-ai · dist/api/openai-responses-shared.js`、`npm @earendil-works/pi-ai · dist/api/pi-messages.js`
- **改动**：pi-ai 各协议不再在每段流式工具参数到达时重新解析整段 JSON。
- **需求**：E9 模型一次工具调用写很长内容（大 HTML、报告）时不会越写越慢。
- **原因**：pi-ai 1.3.0 每收到一段流式工具参数就把已收到的全部参数用 parseStreamingJson 重新解析一遍（解析失败还会再试两次），一次工具调用的总耗时随参数长度平方增长并同步占住宿主进程：用真实 1.3.0 openai-completions 流、12 字符一段，100 KB 参数补丁前 21.4 秒、补丁后 0.19 秒（T0111）。照搬上游 DeepSeek 对 pi-ai 1.1.0 的补丁（desktop/deepseek-harness/patches/@earendil-works__pi-ai@1.1.0.patch，同样 6 个文件）删除每段之后的解析；调用结束时各协议仍用 parseToolCallArguments 完整解析，DSH 适配器只转发原始 delta 和 toolcall_end 的参数，不读流式过程中的 block.arguments。
- **删除条件**：上游 pi-ai 自己去掉每分片解析，或固定的 Desktop 为所用 pi-ai 版本带上同样的补丁（两种情况 doctor 都会因锚点消失报失败，核对确是上游已删后删除本覆盖），或产品改走不经过 pi-ai 的线路后删除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。
  - 第三方 npm 包：对比新旧锁文件里的版本，用 `npm diff --diff=<包>@<旧> --diff=<包>@<新>` 看目标文件。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
  - 回归：`node --test --test-concurrency=1 build/modules/runtime/streaming-args-overlay.test.mjs`。
- **测试**：`build/modules/runtime/streaming-args-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-11-25（T0111）：产品发出的 pi-ai 1.3.0 在 anthropic-messages、bedrock-converse-stream、mistral-c…

<a id="req-e10"></a>

#### E10 开着系统代理 / PAC（如 Clash「系统代理」）时模型、联网搜索、插件市场都能连网，中途开关即时生效。

##### `platform.system-proxy-bridge`

<a id="platform-system-proxy-bridge"></a>

- **模块 · 阶段 · 类型**：platform · prepare · 版本适配（compatibility）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/main.ts`、`desktop/dsh-plugin-desktop/src/host-process.ts`、`desktop/dsh-plugin-desktop/src/host-process-entry.ts`
- **改动**：在主进程、supervisor 与隔离 Host 之间新增按 URL 查询 Electron 系统代理的通道（上游没有）。
- **需求**：E10 开着系统代理 / PAC（如 Clash「系统代理」）时模型、联网搜索、插件市场都能连网，中途开关即时生效。
- **原因**：主进程、supervisor 与隔离 Host 之间建立按 URL 查询 Electron 系统代理的通道，供 web-fetch 回退使用。
- **删除条件**：随 platform.web-fetch-proxy-fallback 一起移除。（随其他覆盖删除；关联 [`platform.web-fetch-proxy-fallback`](#platform-web-fetch-proxy-fallback)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/system-proxy-overlay.test.mjs`。
- **测试**：`build/modules/platform/system-proxy-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-09-18：Windows Electron 使用本机系统 HTTP 代理，原版抓取 GitHub/Hugging Face 均 WEB_BLOCKED_URL，修复后均 HTTP 200
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `platform.web-fetch-proxy-fallback`

<a id="platform-web-fetch-proxy-fallback"></a>

- **模块 · 阶段 · 类型**：platform · installed · 版本适配（compatibility）
- **上游输入**：`dsh`
- **修改目标**：`npm @deepseek-ai/dsh-web-fetch-http · lib/index.js`
- **改动**：已安装的 dsh-web-fetch-http 在没有现有路由和显式代理变量时按请求 URL 回退到系统代理。
- **需求**：E10 开着系统代理 / PAC（如 Clash「系统代理」）时模型、联网搜索、插件市场都能连网，中途开关即时生效。
- **原因**：上游已有统一出站代理；仅在没有现有路由和显式代理变量时按请求 URL 查询系统代理，NO_PROXY 与内网限制优先。
- **删除条件**：上游网页抓取原生支持按 URL 的系统代理回退，且无代理、PAC、取消和内网拒绝回归通过后删除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。
  - 改 pin 前：`--upstream-diff dsh=<候选提交>` 列出目标 DSH 包源码目录的改动统计；锚点以安装后的 `--doctor` 为准。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
  - 回归：`node --test --test-concurrency=1 build/modules/platform/system-proxy-overlay.test.mjs`。
- **测试**：`build/modules/platform/system-proxy-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-09-18：Windows Electron 使用本机系统 HTTP 代理，原版抓取 GitHub/Hugging Face 均 WEB_BLOCKED_URL，修复后均 HTTP 200
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

<a id="req-e11"></a>

#### E11 工具被重复调用时先提醒、再硬阻断，且同一次重复只提醒一次。

##### `guard.disable-repeat-reminder`

<a id="guard-disable-repeat-reminder"></a>

- **模块 · 阶段 · 类型**：guard · prepare · 产品定制（customization） · 条件启用
- **上游输入**：`desktop`、`plugin:tokens-loop-guard`
- **修改目标**：`desktop/dsh-plugin-desktop/cordis.patch.yml`
- **改动**：内置 tokens-loop-guard 时在 cordis.patch.yml 中停用上游 repeat-tool-reminder。
- **需求**：E11 工具被重复调用时先提醒、再硬阻断，且同一次重复只提醒一次。
- **原因**：上游 repeat-tool-reminder 只做精确匹配且只提醒；tokens-loop-guard 同时覆盖精确与近似重复并在高阈值硬阻断。两者同开会重复提醒，插件未启用时上游保持兜底。
- **删除条件**：上游 repeat-tool-reminder 原生支持近似匹配与可配置硬阻断时，移除覆盖并回退到上游护栏。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
- **测试**：**无构建测试**
- **验证证据**（review.json）：
  - 2026-10-19：随 v0.6.0(Desktop 2.0.17 / DSH 0.2.0-rc.2)复查
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查
  - 2026-11-05：循环护栏 0.1.0 → 0.1.1（fb98cf5，TokensAPI/tokens_DshLoopGuard_code#1）随 v0.7.11 复查

<a id="req-e13"></a>

#### E13 日志里能看到错误码（不被当成密钥打码）。

##### `runtime.log-error-codes`

<a id="runtime-log-error-codes"></a>

- **模块 · 阶段 · 类型**：runtime · prepare · 产品定制（customization）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/mask-secrets.ts`
- **改动**：日志脱敏不再按字段名把 code 当凭据打码。
- **需求**：E13 日志里能看到错误码（不被当成密钥打码）。
- **原因**：上游把字段名 code 当凭据一律脱敏，宿主/插件日志里的错误码全成 ****；用户决定 code 一律不按字段名脱敏（按值猜形状的规则会漂），auth_code/authorization_code、URL 查询串与长 token 通用规则照旧。
- **删除条件**：上游不再把 code 列为密钥字段名时移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/runtime/mask-secrets-overlay.test.mjs`。
- **测试**：`build/modules/runtime/mask-secrets-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-22：排查微信 INTERNAL_UNKNOWN 时发现宿主日志把所有 code 字段脱敏成 ****（上游 SECRET_FIELD_NAME 含 code）

##### `runtime.test-log-error-codes`

<a id="runtime-test-log-error-codes"></a>

- **模块 · 阶段 · 类型**：runtime · prepare · 产品定制（customization）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/tests/diagnostics.spec.ts`
- **改动**：上游 diagnostics.spec 的脱敏样例改为产品口径（code 保留、auth_code 仍脱敏）。
- **需求**：E13 日志里能看到错误码（不被当成密钥打码）。
- **原因**：上游 diagnostics.spec 把 code 当必须脱敏的样例；改成产品口径（code 保留、auth_code 仍脱敏），staging 的 Desktop vitest 保持可跑。
- **删除条件**：随 runtime.log-error-codes 一起移除。（随其他覆盖删除；关联 [`runtime.log-error-codes`](#runtime-log-error-codes)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/runtime/mask-secrets-overlay.test.mjs`。
- **测试**：`build/modules/runtime/mask-secrets-overlay.test.mjs`、`desktop/dsh-plugin-desktop/tests/diagnostics.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-10-22：排查微信 INTERNAL_UNKNOWN 时发现宿主日志把所有 code 字段脱敏成 ****（上游 SECRET_FIELD_NAME 含 code）

<a id="req-e14"></a>

#### E14 插件注册的 RPC / 路由能正常拿到网页服务（插件功能可用）。

##### `runtime.rpc-scope`

<a id="runtime-rpc-scope"></a>

- **模块 · 阶段 · 类型**：runtime · installed · 临时修复（workaround）
- **上游输入**：`dsh`
- **修改目标**：`npm @deepseek-ai/dsh-client-connection · lib/index.js`
- **改动**：dsh-client-connection 注册 RPC 时显式注入 webServer。
- **需求**：E14 插件注册的 RPC / 路由能正常拿到网页服务（插件功能可用）。
- **原因**：Cordis getter shadow 导致 RPC 注册拿不到 webServer；显式注入 webServer，生命周期仍归调用方。
- **删除条件**：未加工的上游 Connection 通过相同注册、鉴权、显式注销和插件卸载回归后删除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。
  - 改 pin 前：`--upstream-diff dsh=<候选提交>` 列出目标 DSH 包源码目录的改动统计；锚点以安装后的 `--doctor` 为准。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
  - 回归：`node --test --test-concurrency=1 build/modules/runtime/runtime-version-overlay.test.mjs`。
- **测试**：`build/modules/runtime/runtime-version-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-09-12：真实 Cordis 注册、Host/鉴权边界、显式注销与卸载清理通过
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

### F. 会话

<a id="req-f1"></a>

#### F1 会话行可以右键打开菜单。

##### `session.row-context-menu`

<a id="session-row-context-menu"></a>

- **模块 · 阶段 · 类型**：session · installed · 产品定制（customization）
- **上游输入**：`dsh`
- **修改目标**：`npm @deepseek-ai/dsh-client-ui-workspace · lib/client.js`
- **改动**：会话行右键在光标处打开同一个「…」菜单。
- **需求**：F1 会话行可以右键打开菜单。
- **原因**：固定的 DSH 0.2.1-rc.2 会话行只有行尾「…」菜单，没有右键菜单（上游 10-26 才加）；用户要求右键删除（仿 Codex）。右键在光标处打开同一个「…」菜单，菜单项仍全由插槽提供，空白新会话行保持浏览器默认。
- **删除条件**：上游会话行自带右键菜单、且同样渲染 sidebar.workspaces.session.menu.item 插槽时删除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。
  - 改 pin 前：`--upstream-diff dsh=<候选提交>` 列出目标 DSH 包源码目录的改动统计；锚点以安装后的 `--doctor` 为准。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/session/session-delete-overlay.test.mjs`。
- **测试**：`build/modules/session/session-delete-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-11-10：转换函数对固定 Desktop 源码与已安装 ui-workspace / dsh-agent 产物各应用一次，锚点恰好命中

<a id="req-f2"></a>

#### F2 会话右键「删除」：确认框写明不可恢复，连同子会话、附件一起永久删除，重启后不回来。

##### `session.delete-sources`

<a id="session-delete-sources"></a>

- **模块 · 阶段 · 类型**：session · prepare · 产品定制（customization）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/tokens-session-delete-core.ts`、`desktop/dsh-plugin-desktop/src/tokens-session-delete.ts`、`desktop/dsh-plugin-desktop/src/client/tokens-session-delete.tsx`
- **改动**：向 Desktop 源码加入删除会话的核心流程、私有路由与菜单项和确认框（上游没有删除会话）。
- **需求**：F2 会话右键「删除」：确认框写明不可恢复，连同子会话、附件一起永久删除，重启后不回来。
- **原因**：删除步骤（先归档并停止 → 等停下 → 释放 Agent 与 lease → 确认没有写者 → 删目录 → 最后清注册表）、私有删除路由，以及菜单项与确认框（中英文案），供下面两条接入覆盖引用。上游没有任何删除会话的能力，归档只改注册表、不动文件。
- **删除条件**：上游提供删除会话的 RPC 与界面，且会删掉磁盘上的会话目录时，随 session 模块整体移除。（上游接管即可删）
- **升级复查**：
  - 复制产品文件（doctor 恒为 ✔）：看上游是否在同一路径新增 / 改写了文件，或不再引用它；`--upstream-diff` 把这类文件标为「整文件替换」。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/session/session-delete-core.test.mjs`。
- **测试**：`build/modules/session/session-delete-core.test.mjs`
- **验证证据**（review.json）：
  - 2026-11-10：真实宿主冒烟（staging 宿主 DSH 0.2.1-rc.2、临时 DSH_HOME、假模型服务，Windows 11）全部通过

##### `session.delete-host`

<a id="session-delete-host"></a>

- **模块 · 阶段 · 类型**：session · prepare · 产品定制（customization）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/index.ts`、`desktop/dsh-plugin-desktop/src/desktop-settings-route.ts`
- **改动**：Desktop 宿主注册只接受本机窗口请求的删除会话路由。
- **需求**：F2 会话右键「删除」：确认框写明不可恢复，连同子会话、附件一起永久删除，重启后不回来。
- **原因**：删除路由只接受本机 Desktop 窗口的请求：先过宿主连接自己的拒绝判定，再走与「删除 Profile」相同的回环 + 精确 Origin 校验，局域网 HTTPS、远程控制和普通浏览器都被拒绝。不走 typert：新开命名空间要跑上游生成器并改生成产物。
- **删除条件**：随 session.delete-sources 一起移除。（随其他覆盖删除；关联 [`session.delete-sources`](#session-delete-sources)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/session/session-delete-overlay.test.mjs`。
- **测试**：`build/modules/session/session-delete-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-11-10：转换函数对固定 Desktop 源码与已安装 ui-workspace / dsh-agent 产物各应用一次，锚点恰好命中

##### `session.delete-client`

<a id="session-delete-client"></a>

- **模块 · 阶段 · 类型**：session · prepare · 产品定制（customization）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/client/index.ts`
- **改动**：Desktop 客户端在会话菜单插槽注册「删除」项。
- **需求**：F2 会话右键「删除」：确认框写明不可恢复，连同子会话、附件一起永久删除，重启后不回来。
- **原因**：会话菜单插槽 sidebar.workspaces.session.menu.item 是公开扩展点；在 Desktop 客户端入口注册「删除」（order 500，危险色，排在复制 Session ID 之后），确认框挂 shell.overlay。只有 Desktop 窗口执行这个 apply，与只认本机窗口的删除路由一致。
- **删除条件**：随 session.delete-sources 一起移除。（随其他覆盖删除；关联 [`session.delete-sources`](#session-delete-sources)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/session/session-delete-overlay.test.mjs`。
- **测试**：`build/modules/session/session-delete-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-11-10：转换函数对固定 Desktop 源码与已安装 ui-workspace / dsh-agent 产物各应用一次，锚点恰好命中

##### `session.agent-handles`

<a id="session-agent-handles"></a>

- **模块 · 阶段 · 类型**：session · installed · 临时修复（workaround）
- **上游输入**：`dsh`
- **修改目标**：`npm @deepseek-ai/dsh-agent · lib/index.js`
- **改动**：dsh-agent 的会话控制器保留 AgentHandle，并新增 tokensReleaseAgent(id) 释放接口。
- **需求**：F2 会话右键「删除」：确认框写明不可恢复，连同子会话、附件一起永久删除，重启后不回来。
- **原因**：session-controller 调 agents.resume/create 后只留 .agent、把 AgentHandle 丢了，会话一旦打开，Agent、写句柄和 lease 就一直留到进程退出，外部没有公开途径释放；不释放就删目录，进程里会剩一个还在写的会话。注册表记下 handle，并加 tokensReleaseAgent(id) 用 handle.dispose() 按上游自己的顺序拆掉（取消、等空闲、关写句柄、退出注册表）。
- **删除条件**：上游提供按会话卸载 Agent 的公开接口（或自带删除会话）时，改用该接口后删除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。
  - 改 pin 前：`--upstream-diff dsh=<候选提交>` 列出目标 DSH 包源码目录的改动统计；锚点以安装后的 `--doctor` 为准。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
  - 回归：`node --test --test-concurrency=1 build/modules/session/session-delete-overlay.test.mjs`。
- **测试**：`build/modules/session/session-delete-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-11-10：真实宿主冒烟（staging 宿主 DSH 0.2.1-rc.2、临时 DSH_HOME、假模型服务，Windows 11）全部通过

<a id="req-f3"></a>

#### F3 组织成员使用 TokensAPI 时会话日志在后台上传，非组织用户不上传；设置里不出现容易误解的官方开关。

##### `sessionlog.disable-upstream-setting`

<a id="sessionlog-disable-upstream-setting"></a>

- **模块 · 阶段 · 类型**：sessionlog · prepare · 产品定制（customization） · 条件启用
- **上游输入**：`desktop`、`plugin:tokens-session-log`
- **修改目标**：`desktop/dsh-plugin-desktop/cordis.patch.yml`
- **改动**：内置 tokens-session-log 时停用上游 Session Log 设置开关。
- **需求**：F3 组织成员使用 TokensAPI 时会话日志在后台上传，非组织用户不上传；设置里不出现容易误解的官方开关。；A8 不向 DeepSeek 发送遥测、会话日志、插件清单，不拉远程配置，不受 DeepSeek 强制更新。
- **原因**：上游 Session Log 开关只控制夹带在 DeepSeek 官方模型请求里的上传，产品走 TokensAPI 时不起作用；tokens-session-log 0.1.4 起不再提供界面开关（组织成员默认上传），上游这一行留着会让用户以为上传受它控制。插件未启用时上游开关保持原样。
- **删除条件**：产品不再内置 tokens-session-log，或上游 Session Log 改为可配置上传地址、不依赖模型适配器时。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/sessionlog/session-log-overlay.test.mjs`。
- **测试**：`build/modules/sessionlog/session-log-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-11-16：随插件 0.1.3 → 0.1.4（16cd303，T0080 去掉设置里的上传开关）复查
  - 2026-11-11：随插件 0.1.2 → 0.1.3（ddd61e1，T0074 开关说明注明仅对组织用户有效）复查
  - 2026-11-10：随插件 0.1.1 → 0.1.2（e2c72b5，T0070 只上传组织成员）复查
  - 2026-10-30 至 11-02：随插件 0.1.0 → 0.1.1 复查

### G. 插件市场

<a id="req-g1"></a>

#### G1 只有 TokensCowork 一个插件来源（不能切到其他市场或自定义索引）；带 Key 能看到授权插件，Key 不写盘。

##### `market.pin-source`

<a id="market-pin-source"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/src/index.ts`、`desktop/dsh-community-market/src/host/routes.ts`、`desktop/dsh-community-market/src/client/MarketSettingsTab.tsx`、`desktop/dsh-community-market/src/client/locales.ts`、`desktop/dsh-community-market/src/catalog/source-store.ts`、`desktop/dsh-community-market/src/catalog/service.ts`
- **改动**：市场来源固定为唯一的产品来源并自动修复旧来源，隐藏来源增删与来源说明。
- **需求**：G1 只有 TokensCowork 一个插件来源（不能切到其他市场或自定义索引）；带 Key 能看到授权插件，Key 不写盘。
- **原因**：固定唯一产品来源，内存启动与持久化接管后都修复旧来源，隐藏来源增删与说明。
- **删除条件**：只有产品改回多来源策略才移除。（只由产品决定）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/market-update-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/market-update-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：内存启动、持久接管、旧源修复与重复写入回归通过
  - 2026-10-20（T0018）：Desktop v2.0.18 把 registerMarketRoutes 的 desktop-plugins provider 删掉，ind…

##### `market.auth`

<a id="market-auth"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`、`plugin:tokens-login`、`plugin:tokens-model-manager`
- **修改目标**：`desktop/dsh-community-market/src/index.ts`、`desktop/dsh-community-market/src/network/restricted-http.ts`、`desktop/dsh-community-market/src/host/routes.ts`
- **改动**：市场目录请求带当前 API Key，换 Key 时缓存失效、授权目录不落盘、跨域重定向不带凭据。
- **需求**：G1 只有 TokensCowork 一个插件来源（不能切到其他市场或自定义索引）；带 Key 能看到授权插件，Key 不写盘。
- **原因**：按当前 API Key 请求产品目录，切换 Key 时缓存失效、授权目录不落盘，重定向到第三方不携带凭据。
- **删除条件**：上游提供等效的按用户授权与缓存隔离扩展点后改走配置，并保留重定向泄漏回归。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-auth-overlay.test.mjs build/modules/market/market-discover-latency-overlay.test.mjs build/modules/market/market-notes-overlay.test.mjs build/modules/market/market-update-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-auth-overlay.test.mjs`、`build/modules/market/market-discover-latency-overlay.test.mjs`、`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/market-update-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-12-03：模型管理插件 0.2.31（476b8a5）→ 0.2.32（b3cfe6a，T0116：不重启刷新模型列表，按需拉取、无定时器，向已下线模型发消息失败后刷新一次并换默认
  - 2026-10-10：源码复查账户与模型插件仍共用 credentials.resolve(TOKENSAPI_API_KEY) 契约
  - 2026-10-12：tokens-login 升至 0.1.10，宿主端 dsh/index.js 与 0.1.8 相同，credentials.resolve(TOKENSAPI_API_KEY) …
  - 2026-10-12：tokens-login 升至 0.1.11（3d95c34），宿主端 dsh/index.js 仅为 API Key 配置失败补传 apiKeyErrorCode，credent…
  - 2026-10-14：tokens-model-manager 升至 0.2.23（0aefb5d，TokensCowork 0cec243）
  - 2026-10-15：tokens-model-manager 升至 0.2.24（25807d3）
  - 2026-11-03：tokens-model-manager 升至 0.2.29（258b5d2）
  - 2026-11-10：tokens-model-manager 升至 0.2.30（0a388e2）
  - 2026-11-26（T0114）：新增 market.plugin-notes 与 market.test-plugin-notes，market.auth 的授权钩子把 /v1…

##### `market.desktop-provider`

<a id="market-desktop-provider"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/main.ts`
- **改动**：Desktop 正常启动时固定启用 community-market，并修复被崩溃恢复写成 disabled 的记录。
- **需求**：G1 只有 TokensCowork 一个插件来源（不能切到其他市场或自定义索引）；带 Key 能看到授权插件，Key 不写盘。
- **原因**：正常启动固定 community-market 并修复误关的持久记录（崩溃恢复会把 disabled 写盘）；Safe Mode 例外。
- **删除条件**：产品不再固定市场，或上游提供等效策略配置时移除；不能丢失其他偏好字段。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-desktop-overlay.test.mjs build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-desktop-overlay.test.mjs`、`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 装配锚点

##### `market.desktop-official-market-off`

<a id="market-desktop-official-market-off"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/main.ts`、`desktop/dsh-plugin-desktop/src/profile.ts`
- **改动**：Desktop 正常启动时关闭官方「自定义插件市场」bundle，并清掉它预置的索引源。
- **需求**：G1 只有 TokensCowork 一个插件来源（不能切到其他市场或自定义索引）；带 Key 能看到授权插件，Key 不写盘。
- **原因**：官方「自定义插件市场」bundle 在 0.7.0 可以从插件页的「更多」清单点开，T0037 把那个入口藏掉之后，已经开过它的 Profile 界面上再没有地方关掉，于是永久卡在上游那个要用户自己「添加索引源」的「发现」空壳上。正常启动一律调上游 configureDesktopOfficialPluginMarket(dir, false) 关掉，并清掉它预置到 cordis.patch.yml 的索引源；Safe Mode 诊断会话不改 Profile。
- **删除条件**：产品决定支持用户自定义插件市场索引，或上游给这个 bundle 提供产品级禁用配置时移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-desktop-overlay.test.mjs build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-desktop-overlay.test.mjs`、`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-21（T0040）：新增，T0037 的遗漏

##### `market.plugin-page-single-market`

<a id="market-plugin-page-single-market"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`product`
- **修改目标**：`desktop/dsh-plugin-desktop/src/client/plugin-controls.tsx`
- **改动**：Desktop 插件页的多市场卡片、「来源配置」弹窗与市场开关收敛为一张产品市场卡。
- **需求**：G1 只有 TokensCowork 一个插件来源（不能切到其他市场或自定义索引）；带 Key 能看到授权插件，Key 不写盘。；G15 只有一个「插件」入口；插件只能从市场装（没有 npm 包名 / Git / 本地目录安装）。
- **原因**：Desktop 2.0.18 的侧栏「插件」页把 community-market 与 dsh-market 并排成卡，并给出「来源配置」弹窗（dshmarket / dshfind / deepseek1024 等非产品源与官方自定义插件市场）和「启用插件市场」开关；产品只有一个固定市场，切走只在当次会话生效、关掉下次启动又被 market.desktop-provider 改回来。收敛为一张产品市场卡，文案用产品名、不带上游仓库外链。
- **删除条件**：产品改回多来源/多市场策略，或上游为这一页提供与设置页同样的 capability 开关时移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/market-plugin-controls-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/market-plugin-controls-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-21（T0037）：新增

##### `market.plugin-page-hide-official-market`

<a id="market-plugin-page-hide-official-market"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/client/desktop-settings.ts`、`desktop/dsh-plugin-desktop/tests/client-desktop-settings.spec.ts`
- **改动**：插件页「更多」清单隐藏官方「自定义插件市场」bundle，并改写上游对应用例。
- **需求**：G1 只有 TokensCowork 一个插件来源（不能切到其他市场或自定义索引）；带 Key 能看到授权插件，Key 不写盘。
- **原因**：官方「自定义插件市场」bundle 在上游 MORE_BUNDLES 里，插件页「更多」清单从一开始就显示它，开启后再挂一个按用户自添索引的「发现」页——又一个与产品市场并列的入口。沿用上游已有的 plugins.bundle.hidden 机制一起挡掉，并给上游按注册次序断言的用例补上第四条。
- **删除条件**：随 market.plugin-page-single-market 一起移除，或产品决定支持用户自定义插件市场索引时移除。（随其他覆盖删除；关联 [`market.plugin-page-single-market`](#market-plugin-page-single-market)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/market-plugin-controls-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/market-plugin-controls-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-plugin-desktop/tests/client-desktop-settings.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-10-21（T0037）：新增

<a id="req-g2"></a>

#### G2 从私有 Registry 安装与更新，版本按后台灰度答案；临时 .npmrc 用完即删；更新保留配置。

##### `market.updates`

<a id="market-updates"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/src/install/service.ts`、`desktop/dsh-community-market/src/host/routes.ts`、`desktop/dsh-community-market/src/api-types.ts`、`desktop/dsh-community-market/src/client/MarketSettingsTab.tsx`、`desktop/dsh-community-market/src/client/locales.ts`
- **改动**：市场增加已装 npm 插件的更新检查、确认与执行（先卸载再安装，保留配置与选中状态）。
- **需求**：G2 从私有 Registry 安装与更新，版本按后台灰度答案；临时 .npmrc 用完即删；更新保留配置。
- **原因**：上游没有"有新版本"的提示也没有更新动作；对授权目录仍在售的 npm 插件提供检查、确认与执行更新，更新按官方插件页同一语义先卸载再安装，插件配置与选中状态保留。
- **删除条件**：上游自己提供更新检查与更新动作，并通过产品行为测试后移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-network-overlay.test.mjs build/modules/market/market-notes-overlay.test.mjs build/modules/market/market-registry-overlay.test.mjs build/modules/market/market-restart-overlay.test.mjs build/modules/market/market-update-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-network-overlay.test.mjs`、`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/market-registry-overlay.test.mjs`、`build/modules/market/market-restart-overlay.test.mjs`、`build/modules/market/market-update-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - test:build market 检查组合锚点
  - 2026-10-20（T0018）：原地升级在 2.0.18 上不可达——PluginManager.installBundle 在 hmr 已挂载且包已在 Profile dep…
  - 2026-11-16（T0081）：用户定的规则——更新检查每次打开市场只做一次，发现页、详情、「已安装」共用结果

##### `market.registry`

<a id="market-registry"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/src/network/restricted-http.ts`、`desktop/dsh-community-market/src/index.ts`、`desktop/dsh-community-market/src/install/service.ts`、`desktop/dsh-community-market/src/host/routes.ts`、`desktop/dsh-community-market/src/contracts/identity.ts`、`desktop/dsh-community-market/src/contracts/types.ts`、`desktop/dsh-community-market/docs/schemas/catalog-provider-page.schema.json`、`desktop/dsh-community-market/docs/schemas/catalog-snapshot.schema.json`、`desktop/dsh-community-market/src/contracts/generated/catalog-provider-page.ts`、`desktop/dsh-community-market/src/contracts/generated/catalog-snapshot.ts`
- **改动**：市场支持 tokenscowork 私有包身份、schema、版本验证与私有 Registry 安装路由。
- **需求**：G2 从私有 Registry 安装与更新，版本按后台灰度答案；临时 .npmrc 用完即删；更新保留配置。
- **原因**：支持 tokenscowork 私有包身份、schema、版本验证与共享 Registry 安装路由，保留每插件授权；服务端凭据留在服务端。
- **删除条件**：上游支持等效 Registry 身份与安装路由后改用原生扩展；公开 npm 与私有包都要回归。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-network-overlay.test.mjs build/modules/market/market-notes-overlay.test.mjs build/modules/market/market-registry-overlay.test.mjs build/modules/market/market-update-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-network-overlay.test.mjs`、`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/market-registry-overlay.test.mjs`、`build/modules/market/market-update-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - test:build market
  - 2026-10-20（T0018）：pnpm argv 由官方管理器拼装，market 碰不到

<a id="req-g3"></a>

#### G3 「发现」卡片标出状态：绿色圆圈「+」可安装、灰色「✓」已安装（底色深一档）、蓝色可更新，底部有对应标签。

##### `market.discover-home`

<a id="market-discover-home"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/src/client/MarketSettingsTab.tsx`、`desktop/dsh-community-market/src/client/locales.ts`
- **改动**：市场默认进入「发现」页，卡片按安装状态显示「+ / ✓」标记与状态标签，每次打开只检查一次更新。
- **需求**：G3 「发现」卡片标出状态：绿色圆圈「+」可安装、灰色「✓」已安装（底色深一档）、蓝色可更新，底部有对应标签。；G4 打开市场只检查一次插件更新；点 ↻ 刷新会重新检查；检查失败显示重试并写进日志。；G14 点侧栏「插件」默认就是插件市场「发现」页。
- **原因**：默认进入原生发现页；上游发现页卡片整张只是打开详情的按钮，看不出能不能装，所以卡片右上角按本地安装清单画一个状态标记：未安装是加粗、带圆形描边的绿色「+」，已安装是灰色「✓」且整卡底色略深一档，不可卸载的内置插件只上底色不画标记；卡片底部标签行最后再加一枚上游 Pill 写明状态（绿色「可安装」/ 灰色「已安装」，内置插件不加）。标记只是卡片按钮里的图形，点它和点卡片一样打开原来的详情，安装、卸载与确认都留在详情里；卡片其余照上游。更新检查每次打开市场只做一次，详情与「已安装」共用结果，失败才显示重试。
- **删除条件**：上游提供相同发现入口、卡片上的安装状态标记和详情更新操作，并通过产品回归时移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-discover-latency-overlay.test.mjs build/modules/market/market-notes-overlay.test.mjs build/modules/market/market-restart-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-discover-latency-overlay.test.mjs`、`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/market-restart-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：隔离 staging Market check 的 24 个测试文件通过（317 passed、9 策略 skipped），覆盖发现入口、安装标识、详情自动检查/失败重试、更新/卸…
  - 2026-10-20（T0018）：上游 2.0.18 自己在安装/卸载后按「installed 视图或已缓存清单」重读清单，发现页因为挂载时读过一次清单正好落在这个条件里，所以产…
  - 2026-11-16（T0081）：用户定的规则——更新检查每次打开市场只做一次，发现页、详情、「已安装」共用结果
  - 2026-11-09：用户要求「可更新」状态不必切到「已安装」才看得到，在发现页卡片上露出来
  - 2026-11-03（T0063 追加 2 更正）：用户要求在卡片最底部那行标签里写明状态，「跟之前那个一样」
  - 2026-12-04（T0119）：润洲 0.3.37 灰度演练发现，市场开着时后台放行新版本，点发现页 ↻ 后卡片仍是「已安装」，要重开市场才翻成「可更新」：T0081 让更新检…

##### `market.discover-home-styles`

<a id="market-discover-home-styles"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/src/client/styles.ts`
- **改动**：市场样式表增加卡片状态标记、状态标签与已安装卡片底色。
- **需求**：G3 「发现」卡片标出状态：绿色圆圈「+」可安装、灰色「✓」已安装（底色深一档）、蓝色可更新，底部有对应标签。
- **原因**：卡片右上角状态标记与已安装卡片底色：「+」用宿主绿色 state-success 加粗并带圆形描边，「✓」用三级文字色；底部状态标签「可安装」用 state-success 文字与淡底、「已安装」用三级文字色（原「已安装」角标样式）；已安装卡片在上游底色上叠宿主 hover 淡色、悬停叠 active 色，全部是宿主 token，不改透明度、不像禁用。
- **删除条件**：随 market.discover-home 一起移除。（随其他覆盖删除；关联 [`market.discover-home`](#market-discover-home)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：隔离 staging Market check 的 24 个测试文件通过（317 passed、9 策略 skipped），覆盖发现入口、安装标识、详情自动检查/失败重试、更新/卸…
  - 2026-10-20（T0018）：上游 2.0.18 自己在安装/卸载后按「installed 视图或已缓存清单」重读清单，发现页因为挂载时读过一次清单正好落在这个条件里，所以产…
  - 2026-11-09：用户要求「可更新」状态不必切到「已安装」才看得到，在发现页卡片上露出来
  - 2026-11-03（T0063 追加 2 更正）：用户要求在卡片最底部那行标签里写明状态，「跟之前那个一样」

<a id="req-g4"></a>

#### G4 打开市场只检查一次插件更新；点 ↻ 刷新会重新检查；检查失败显示重试并写进日志。

另见：[`market.discover-home`](#market-discover-home)（市场默认进入「发现」页，卡片按安装状态显示「+ / ✓」标记与状态标签，每次打开只检查一次更新。）

##### `market.update-checks-api`

<a id="market-update-checks-api"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/src/client/api.ts`
- **改动**：市场客户端 API 增加插件更新检查调用。
- **需求**：G4 打开市场只检查一次插件更新；点 ↻ 刷新会重新检查；检查失败显示重试并写进日志。
- **原因**：客户端 API 增加插件更新检查调用。
- **删除条件**：随 market.updates 一起移除。（随其他覆盖删除；关联 [`market.updates`](#market-updates)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/market-update-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/market-update-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - test:build market 检查组合锚点
  - 2026-10-20（T0018）：原地升级在 2.0.18 上不可达——PluginManager.installBundle 在 hmr 已挂载且包已在 Profile dep…

<a id="req-g5"></a>

#### G5 插件详情与「确认更新」里能看到「更新了什么」（中英文，缺一种注明，读不到也不挡更新）。

##### `market.plugin-notes`

<a id="market-plugin-notes"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/src/host/routes.ts`、`desktop/dsh-community-market/src/client/api.ts`、`desktop/dsh-community-market/src/api-types.ts`、`desktop/dsh-community-market/src/client/MarketSettingsTab.tsx`、`desktop/dsh-community-market/src/client/styles.ts`、`desktop/dsh-community-market/src/client/locales.ts`
- **改动**：插件详情与「确认更新」对话框显示市场服务提供的中英文版本更新说明。
- **需求**：G5 插件详情与「确认更新」里能看到「更新了什么」（中英文，缺一种注明，读不到也不挡更新）。
- **原因**：用户要求更新插件时看到更新了什么（T0114，方案 release-notes-plan.md）。市场服务按版本保存中英文更新说明（T0113，GET /v1/plugins/<itemId>/notes?from=&to=）；参照应用商店的「新版本说明」，插件详情在介绍下方显示「v<已装> → v<最新> 更新了什么」（没有更新时「v<当前> 更新了什么」，未安装时最新一版），超过一定高度折叠、可展开；「确认更新插件」对话框在版本表下列出从已装到目标之间每一版，区域可滚动、按钮不变。按界面语言取 zh / en，缺这种语言显示另一种并注明，两种都没有写「这一版没有填写更新说明」。渲染层经宿主本地路由读取（同一个受限客户端、同一个 Key 钩子、重定向限同源），正文只按段落、列表、加粗、行内代码渲染成 React 文本节点，不执行 HTML；读不到只显示「暂时读不到更新说明」，安装与更新照常可点。
- **删除条件**：上游市场自己显示插件版本说明，或产品不再在市场里显示更新说明时移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-11-26（T0114）：新增 market.plugin-notes 与 market.test-plugin-notes，market.auth 的授权钩子把 /v1…

<a id="req-g6"></a>

#### G6 「教程」入口在浏览器打开插件文档中心并已登录（Key 不进网址）。

##### `market.docs-link`

<a id="market-docs-link"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/src/host/routes.ts`、`desktop/dsh-community-market/src/client/api.ts`、`desktop/dsh-community-market/src/client/MarketSettingsTab.tsx`、`desktop/dsh-community-market/src/client/styles.ts`、`desktop/dsh-community-market/src/client/locales.ts`
- **改动**：「当前来源」与卡片「来源」链接改为「教程」，用一次性登录码在浏览器打开插件文档中心。
- **需求**：G6 「教程」入口在浏览器打开插件文档中心并已登录（Key 不进网址）。
- **原因**：用户 2026-11-11 要求市场里能直接跳到插件文档：右上角「当前来源」与卡片底部「来源」改成「教程」，点击在浏览器打开插件文档中心（/docs，卡片打开该插件那一页）并已登录。Key 不进网址：宿主侧用当前 TokensAPI Key 向市场服务换 60 秒内有效、只能用一次的登录码，只把登录码放进地址；换不到时照样打开、由用户手动登录。渲染层只打开文档中心自己的地址。
- **删除条件**：产品不再从市场跳转插件文档，或上游提供来源文档入口时移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-11-11：新增

<a id="req-g7"></a>

#### G7 插件卡片显示图标；开 fake-IP 代理时市场和图标也能加载。

##### `market.synthetic-proxy`

<a id="market-synthetic-proxy"></a>

- **模块 · 阶段 · 类型**：market · prepare · 版本适配（compatibility）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/src/network/restricted-http.ts`
- **改动**：市场受限 HTTP 客户端只对产品市场域名放行 fake-IP（含 IPv6）地址。
- **需求**：G7 插件卡片显示图标；开 fake-IP 代理时市场和图标也能加载。
- **原因**：只给产品市场域名放行 fake-IP 代理地址，并适配 IPv6 假地址；其他域名仍走上游 SSRF 限制。
- **删除条件**：上游能显式配置可信域名，且通过相同网络与安全测试后删除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-auth-overlay.test.mjs build/modules/market/market-discover-latency-overlay.test.mjs build/modules/market/market-notes-overlay.test.mjs build/modules/market/market-update-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-auth-overlay.test.mjs`、`build/modules/market/market-discover-latency-overlay.test.mjs`、`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/market-update-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 组合锚点已覆盖

##### `market.icon-synthetic-proxy`

<a id="market-icon-synthetic-proxy"></a>

- **模块 · 阶段 · 类型**：market · prepare · 版本适配（compatibility）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/src/host/routes.ts`
- **改动**：市场图标拉取路由的 fake-IP 豁免名单加入产品市场主机。
- **需求**：G7 插件卡片显示图标；开 fake-IP 代理时市场和图标也能加载。
- **原因**：插件图标（目录里的 media.icon）只能从产品市场自己的 origin 取（2026-11-11 起市场服务提供）。图片拉取器的 fake-IP 豁免只列了上游内置主机，产品主机在 fake-IP 代理下解析进保留网段会被拒、只剩默认图形；只把产品主机补进这张名单，其他主机仍走上游限制。
- **删除条件**：随 market.synthetic-proxy 一起删除，或上游能显式配置可信图片主机时删除。（上游接管即可删；关联 [`market.synthetic-proxy`](#market-synthetic-proxy)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-11-11：新增

<a id="req-g8"></a>

#### G8 「发现」页不长时间转圈：先显示上次目录，单次请求 8 秒快速失败，来源清单缓存 24 小时。

##### `market.catalog-fast-fail`

<a id="market-catalog-fast-fail"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/src/network/restricted-http.ts`
- **改动**：产品目录源的单次远程请求预算从 30 秒收到 8 秒，其他源保持上游默认。
- **需求**：G8 「发现」页不长时间转圈：先显示上次目录，单次请求 8 秒快速失败，来源清单缓存 24 小时。
- **原因**：目录扫描按来源串行，上游单次远程请求的总预算是 30 s；用户机器经本地代理时偶发握手挂起十几秒，一条挂住的连接把后续每次打开都排在它后面——真机上就是「发现」转几十秒然后突然好。只把产品目录源那个受限客户端的预算收到 8 s（代理下正常一次请求约 1.1 s），1024Store、dshfind 与 npm Registry 的客户端保持上游默认。
- **删除条件**：上游自己为目录请求设置可配置且足够短的预算后移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-discover-latency-overlay.test.mjs build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-discover-latency-overlay.test.mjs`、`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-21（T0042）：新增

##### `market.catalog-manifest-cache`

<a id="market-catalog-manifest-cache"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/src/adapters/standard-http.ts`、`desktop/dsh-community-market/src/catalog/service.ts`、`desktop/dsh-community-market/src/contracts/types.ts`
- **改动**：产品来源的 source.json 清单按来源缓存 24 小时，不再在每次目录扫描前重拉。
- **需求**：G8 「发现」页不长时间转圈：先显示上次目录，单次请求 8 秒快速失败，来源清单缓存 24 小时。
- **原因**：source.json 只带提供方身份与查询端点（随产品发版才变），上游却在每次目录扫描前重拉一次：代理下这一跳要多付约 0.8 s 握手，首次打开因此是两跳 1.5 s。产品来源改为按来源缓存 24 h，并以来源记录里那份注册时已校验的固定清单起步（产品自己构建并托管这份清单，记录里那份就是发出去的那份），首次扫描降到一跳；两条不变量（提供方身份、查询端点在注册 origin 内）在每条路径上都重新校验，用户按刷新时绕过缓存重读。只认产品 origin：用户自添的标准源仍按上游语义每次重读，清单漂移照旧当场发现。
- **删除条件**：上游自己缓存清单或支持 ETag/If-None-Match 后移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-discover-latency-overlay.test.mjs build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-discover-latency-overlay.test.mjs`、`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-21（T0042）：新增

##### `market.catalog-stale-first`

<a id="market-catalog-stale-first"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/src/catalog/service.ts`、`desktop/dsh-community-market/src/host/routes.ts`、`desktop/dsh-community-market/src/api-types.ts`、`desktop/dsh-community-market/src/client/MarketSettingsTab.tsx`、`desktop/dsh-community-market/src/client/locales.ts`
- **改动**：目录快照过期时先返回旧快照再后台刷新，刷新失败保留旧内容并给出重试。
- **需求**：G8 「发现」页不长时间转圈：先显示上次目录，单次请求 8 秒快速失败，来源清单缓存 24 小时。
- **原因**：上游在内存快照过期后丢掉它、进扫描锁重建，于是「发现」每次过期都要等一次远程扫描，挂住就一直转。改为过期但来源未变的快照立即按 stale 返回、不进扫描锁，界面先渲染上次的目录，再由客户端已有的 refresh=1 在后台替换；刷新失败保留旧内容并给出可见的重试，而不是把能看的页面换成错误页。
- **删除条件**：上游自己先返回过期快照再后台刷新后移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-discover-latency-overlay.test.mjs build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-discover-latency-overlay.test.mjs`、`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-21（T0042）：新增

<a id="req-g9"></a>

#### G9 慢网络下装插件不超时（10 分钟预算），超时提示「检查网络」而不是包管理器失败。

##### `market.slow-network`

<a id="market-slow-network"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/src/install/service.ts`、`desktop/dsh-community-market/src/host/routes.ts`、`desktop/dsh-community-market/src/client/MarketSettingsTab.tsx`、`desktop/dsh-community-market/src/client/locales.ts`
- **改动**：放宽市场插件下载的进程内超时预算，超时失败显示为网络提示。
- **需求**：G9 慢网络下装插件不超时（10 分钟预算），超时提示「检查网络」而不是包管理器失败。
- **原因**：插件包整包走一次 pnpm 请求，默认 60 秒预算在慢链路上必然超时；放宽进程内的下载预算（不改写 Profile 的 pnpm 配置），并把超时失败显示成网络提示而不是“包管理器未成功完成”，详细输出保留。
- **删除条件**：上游自己为插件下载设置足够的预算并区分超时失败后移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-network-overlay.test.mjs build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-network-overlay.test.mjs`、`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-20（T0018）：pnpm argv 由官方管理器拼装，market 碰不到

<a id="req-g10"></a>

#### G10 「目录更新于 / 缓存有效期至」按本机时区显示。

##### `market.local-timestamps`

<a id="market-local-timestamps"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/src/client/MarketSettingsTab.tsx`
- **改动**：「目录更新于 / 缓存有效期至」从原样的 UTC ISO 字符串改为按本机时区与语言显示。
- **需求**：G10 「目录更新于 / 缓存有效期至」按本机时区显示。
- **原因**：「来源」与「已安装」视图把服务端的 ISO 时间（UTC，带 Z）原样贴出来，北京时间 11:58 显示成 03:58，用户以为时间错了（2026-11-10）。「目录更新于 / 缓存有效期至」改为按本机时区与语言显示，解析失败原样显示；数据与缓存逻辑不变。
- **删除条件**：上游自己按本地时间显示目录元数据时移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-11-10：新增

<a id="req-g11"></a>

#### G11 插件需要重启才完全生效时，横幅说明是哪个插件，并能「立即重启」（取消后还能再点）。

##### `market.restart-prompt`

<a id="market-restart-prompt"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/src/api-types.ts`、`desktop/dsh-community-market/src/install/service.ts`、`desktop/dsh-community-market/src/host/routes.ts`、`desktop/dsh-community-market/src/index.ts`、`desktop/dsh-community-market/src/client/api.ts`、`desktop/dsh-community-market/src/client/MarketSettingsTab.tsx`、`desktop/dsh-community-market/src/client/locales.ts`、`desktop/dsh-community-market/src/client/styles.ts`
- **改动**：插件更新后宿主报 restart-required 时，市场显示写明插件与原因的横幅和「立即重启」（上游只有一闪而过的 Toast）。
- **需求**：G11 插件需要重启才完全生效时，横幅说明是哪个插件，并能「立即重启」（取消后还能再点）。
- **原因**：官方插件管理器只热替换插件自己的模块：插件依赖的共享模块（真机上是 undici）已在本进程加载时，宿主 HMR 以 module-comparison 为由沿用旧代码，插件跑在「新代码 + 旧依赖」上（连接中心 2.9.6→2.9.7 更新后微信入站仍按旧版失败，重启才好）。宿主已经把它报成 ChangeResult 的 restart-required + restartReason，市场却只把它接成一条几秒就消失的 Toast 文案，既不说是哪个插件也没有重启入口。把 restartReason 透传到渲染层，面板顶部常驻横幅列出待重启的插件，并用宿主已有的 desktopActions.requestRestart() 提供「立即重启」；application 为 applied 时不提示。
- **删除条件**：上游自己在市场界面给出待重启插件与重启入口，或官方管理器能连同共享依赖一起热替换后移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/market-restart-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/market-restart-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-22（T0048）：新增

##### `runtime.restart-requestable`

<a id="runtime-restart-requestable"></a>

- **模块 · 阶段 · 类型**：runtime · prepare · 临时修复（workaround）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/desktop-actions.ts`
- **改动**：desktopActions.requestRestart() 在确认框取消后不再闩住，之后仍能再次请求重启。
- **需求**：G11 插件需要重启才完全生效时，横幅说明是哪个插件，并能「立即重启」（取消后还能再点）。
- **原因**：上游 desktopActions.requestRestart() 在确认框被取消后也把重启记成"已完成"，之后的调用直接返回；市场的"立即重启"按钮取消一次后就再也弹不出确认框，只能手动退出重开（T0048 真机验收命中）。去掉"已完成"闩，只保留进行中去重。
- **删除条件**：上游 requestRestart 不再在取消后闩住（restartCompleted 只在真正重启时置位）时移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
  - 回归：`node --test --test-concurrency=1 build/modules/runtime/desktop-actions-overlay.test.mjs`。
- **测试**：`build/modules/runtime/desktop-actions-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-23：v0.7.4 真机验收 T0048 时，市场"立即重启"取消过一次后再点无反应

<a id="req-g12"></a>

#### G12 市场里的安装、更新、卸载、重启文案用产品名。

##### `market.brand-copy`

<a id="market-brand-copy"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`product`
- **修改目标**：`desktop/dsh-community-market/src/client/locales.ts`
- **改动**：市场中英文安装、卸载、更新与重启文案里的上游品牌替换为产品名。
- **需求**：G12 市场里的安装、更新、卸载、重启文案用产品名。
- **原因**：所有市场覆盖完成后，统一替换中英文安装、卸载、更新与重启文案中的上游品牌。
- **删除条件**：产品使用独立品牌期间保留。（只由产品决定）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：内存启动、持久接管、旧源修复与重复写入回归通过

<a id="req-g13"></a>

#### G13 在市场更新/卸载插件不会卡在「正在更新…」10 分钟。

##### `runtime.pnpm-version`

<a id="runtime-pnpm-version"></a>

- **模块 · 阶段 · 类型**：runtime · prepare · 临时修复（workaround）
- **上游输入**：`desktop`
- **修改目标**：按上游 workspaces 动态展开（`yarn product:overlays --file <路径>` 可查）
- **改动**：打包的 pnpm 从 11.8.0 换成 11.28.5，resolutions、补丁与第三方声明同步。
- **需求**：G13 在市场更新/卸载插件不会卡在「正在更新…」10 分钟。
- **原因**：pnpm 11.8.0 的 finishWorkers() 清空线程池引用，Done 之后晚到的抓取（其他平台可选依赖，如 sharp 的 @img/*）新建一个没人关闭的池，进程不退出（pnpm#12297/#13617，#13226 修复于 11.23.0）；宿主插件管理器等 pnpm 退出，市场更新插件卡到 10 分钟静默上限并误报“没能卸载”。与上游 Desktop 271cc526 一样打包 11.28.5，resolutions 与补丁换成上游 06446375 的 patches/pnpm@11.28.5.patch（同一处 minimumReleaseAge 修正）。
- **删除条件**：固定的 Desktop pin 自带 pnpm ≥ 11.23.0（上游 271cc526 之后的版本）时删除，连同 runtime.test-pnpm-version 与 assets/pnpm@11.28.5.patch；删除前用 pnpm-exit-regression.mjs 复验。（上游接管即可删；关联 [`runtime.test-pnpm-version`](#runtime-test-pnpm-version)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 目标按上游 package.json 的 workspaces 展开：`yarn product:overlays --file <路径>` 查实际文件。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
  - 回归：`node --test --test-concurrency=1 build/modules/runtime/pnpm-version-overlay.test.mjs`。
- **测试**：`build/modules/runtime/pnpm-version-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-11-18（T0086）：市场更新连接中心卡 10 分钟后报“没能卸载”

##### `runtime.test-pnpm-version`

<a id="runtime-test-pnpm-version"></a>

- **模块 · 阶段 · 类型**：runtime · prepare · 临时修复（workaround）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/tests/package.spec.ts`、`desktop/dsh-plugin-desktop-beta/tests/package.spec.ts`
- **改动**：上游 package.spec 的 pnpm 版本断言从 11.8.0 改为 11.28.5。
- **需求**：G13 在市场更新/卸载插件不会卡在「正在更新…」10 分钟。
- **原因**：Stable/Beta 的 package.spec 断言打包 pnpm 的版本、锁文件条目与补丁条目；只把这三处的 11.8.0 换成 11.28.5（与上游 271cc526 的改法一致），补丁内容断言不变，staging 的 Desktop vitest 保持可跑。
- **删除条件**：随 runtime.pnpm-version 一起删除。（随其他覆盖删除；关联 [`runtime.pnpm-version`](#runtime-pnpm-version)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
  - 回归：`node --test --test-concurrency=1 build/modules/runtime/pnpm-version-overlay.test.mjs`。
- **测试**：`build/modules/runtime/pnpm-version-overlay.test.mjs`、`desktop/dsh-plugin-desktop/tests/package.spec.ts`（staging Vitest）、`desktop/dsh-plugin-desktop-beta/tests/package.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-11-18（T0086）：市场更新连接中心卡 10 分钟后报“没能卸载”

<a id="req-g14"></a>

#### G14 点侧栏「插件」默认就是插件市场「发现」页。

另见：[`market.discover-home`](#market-discover-home)（市场默认进入「发现」页，卡片按安装状态显示「+ / ✓」标记与状态标签，每次打开只检查一次更新。）

##### `market.sidebar-panel`

<a id="market-sidebar-panel"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`、`dsh`
- **修改目标**：`desktop/dsh-community-market/src/client/index.ts`、`desktop/dsh-community-market/src/client/MarketOverlay.tsx`、`desktop/dsh-community-market/src/client/styles.ts`、`desktop/dsh-community-market/src/client/locales.ts`
- **改动**：市场入口从侧栏底部浮层启动器改为侧栏上方「插件」行加主区域面板。
- **需求**：G14 点侧栏「插件」默认就是插件市场「发现」页。；G15 只有一个「插件」入口；插件只能从市场装（没有 npm 包名 / Git / 本地目录安装）。
- **原因**：用户 2026-11-10 要求侧栏上方那一行「插件」点开就是插件市场，底部不再放市场入口。去掉上游 sidebar.footer.action 的浮层启动器，改为注册主区域面板（main）与侧栏上方的一行（sidebar.panellist，标签「插件」、图标沿用官方插件页那一行）；页面内容就是原来浮层的标题加同一个 MarketSurface（发现 / 已安装 / 来源）。官方插件页那一行由 market.plugin-page-sidebar-entry 去掉，插件页本身仍从设置页「前往插件页面」进入；市场浮层与设置页标签照常注册。
- **删除条件**：产品重新把市场放回侧栏底部浮层，或恢复官方插件页的侧栏入口时移除。（只由产品决定）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/market-sidebar-panel-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/market-sidebar-panel-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`
- **验证证据**（review.json）：
  - 2026-11-10：当前状态——侧栏上方只有一行「插件」，点开就是插件市场（右侧主区域，内容与原浮层相同：标题 + 发现 / 已安装 / 来源，含「可更新」状态）

<a id="req-g15"></a>

#### G15 只有一个「插件」入口；插件只能从市场装（没有 npm 包名 / Git / 本地目录安装）。

另见：[`market.sidebar-panel`](#market-sidebar-panel)（市场入口从侧栏底部浮层启动器改为侧栏上方「插件」行加主区域面板。）；[`market.plugin-page-single-market`](#market-plugin-page-single-market)（Desktop 插件页的多市场卡片、「来源配置」弹窗与市场开关收敛为一张产品市场卡。）

##### `market.plugin-page-install`

<a id="market-plugin-page-install"></a>

- **模块 · 阶段 · 类型**：market · installed · 产品定制（customization） · 条件启用
- **上游输入**：`dsh`
- **修改目标**：`npm @deepseek-ai/dsh-client-ui-plugin-manager · lib/client.js`
- **改动**：DSH 插件页去掉「添加插件」，openInstall 不再打开安装对话框。
- **需求**：G15 只有一个「插件」入口；插件只能从市场装（没有 npm 包名 / Git / 本地目录安装）。
- **原因**：插件安装统一走插件市场。DSH 0.2 侧栏“插件”页的“添加插件”可按 npm 包名、Git 地址或本地目录直接安装，绕过私有 Registry、版本与兼容性检查；去掉该按钮并让 openInstall 不再打开安装对话框，刷新、启停、配置与卸载保留。
- **删除条件**：上游提供关闭安装入口的配置，或该页安装改为走产品插件市场时移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。
  - 改 pin 前：`--upstream-diff dsh=<候选提交>` 列出目标 DSH 包源码目录的改动统计；锚点以安装后的 `--doctor` 为准。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-plugin-page-overlay.test.mjs`。
- **测试**：`build/modules/market/market-plugin-page-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-13：新增
  - 2026-10-20（T0018）：DSH 0.2.1-rc.2 把插件页的「添加插件」按钮换成三元——没有安装在进行时渲染下拉组 AddPluginMenu（主按钮 + 菜单项 …

##### `market.plugin-page-sidebar-entry`

<a id="market-plugin-page-sidebar-entry"></a>

- **模块 · 阶段 · 类型**：market · installed · 产品定制（customization） · 条件启用
- **上游输入**：`dsh`
- **修改目标**：`npm @deepseek-ai/dsh-client-ui-plugin-manager · lib/client.js`
- **改动**：DSH 插件页不再注册侧栏「插件」导航行，插件页本身照常注册。
- **需求**：G15 只有一个「插件」入口；插件只能从市场装（没有 npm 包名 / Git / 本地目录安装）。
- **原因**：侧栏上方的「插件」由产品市场注册（market.sidebar-panel），点开就是插件市场（用户 2026-11-10 要求）；官方插件页再注册一行「插件」就重复了。只去掉 sidebar.panellist 导航项：插件页照常注册，设置页「前往插件页面」与插件详情跳转仍可达，内置插件配置与实验性插件从那里进入，所以本页其余覆盖（去「添加插件」、收敛市场卡、藏远程控制与官方市场）必须保留，否则这些入口会从后门回来。
- **删除条件**：产品重新在侧栏露出官方插件页，或上游提供关闭该导航项的配置时移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。
  - 改 pin 前：`--upstream-diff dsh=<候选提交>` 列出目标 DSH 包源码目录的改动统计；锚点以安装后的 `--doctor` 为准。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-plugin-page-overlay.test.mjs build/modules/market/market-sidebar-panel-overlay.test.mjs`。
- **测试**：`build/modules/market/market-plugin-page-overlay.test.mjs`、`build/modules/market/market-sidebar-panel-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-11-10：当前状态——侧栏上方只有一行「插件」，点开就是插件市场（右侧主区域，内容与原浮层相同：标题 + 发现 / 已安装 / 来源，含「可更新」状态）

<a id="req-g17"></a>

#### G17 （质量）市场行为有成套回归，并在 CI 里跑。

##### `market.test-stale-scan-option`

<a id="market-test-stale-scan-option"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/market-runtime.spec.ts`
- **改动**：上游运行时用例对 scanCatalog 选项的逐字断言补上 allowStale。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：上游用例逐字断言目录路由传给 scanCatalog 的选项，产品多传一个 allowStale；断言的本意（限额与重复 category 原样透传）不变，补上这一项。
- **删除条件**：随 market.catalog-stale-first 一起移除。（随其他覆盖删除；关联 [`market.catalog-stale-first`](#market-catalog-stale-first)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-discover-latency-overlay.test.mjs build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-discover-latency-overlay.test.mjs`、`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/market-runtime.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-10-21（T0042）：新增

##### `market.test-builtin-source`

<a id="market-test-builtin-source"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/host-routes.spec.ts`
- **改动**：跳过上游内置多来源路由用例。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：产品只有一个固定来源，跳过上游内置多来源路由用例；产品行为由补充用例覆盖。
- **删除条件**：随 market.pin-source 一起移除。（随其他覆盖删除；关联 [`market.pin-source`](#market-pin-source)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/host-routes.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-10-10：内存启动、持久接管、旧源修复与重复写入回归通过

##### `market.test-persisted-catalog`

<a id="market-test-persisted-catalog"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/host-routes.spec.ts`
- **改动**：跳过上游持久化目录用例。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：授权目录不落盘，跳过上游持久化目录用例。
- **删除条件**：随 market.auth 一起移除。（随其他覆盖删除；关联 [`market.auth`](#market-auth)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/host-routes.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-10-10：源码复查账户与模型插件仍共用 credentials.resolve(TOKENSAPI_API_KEY) 契约

##### `market.test-builtin-runtime`

<a id="market-test-builtin-runtime"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/market-runtime.spec.ts`
- **改动**：跳过上游内置来源的运行时用例。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：跳过上游内置来源的运行时用例。
- **删除条件**：随 market.pin-source 一起移除。（随其他覆盖删除；关联 [`market.pin-source`](#market-pin-source)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/market-runtime.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-10-10：内存启动、持久接管、旧源修复与重复写入回归通过

##### `market.test-add-source-ui`

<a id="market-test-add-source-ui"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/client-overlay.spec.tsx`
- **改动**：跳过上游来源增删界面用例。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：来源增删界面已隐藏，跳过对应界面用例。
- **删除条件**：随 market.pin-source 一起移除。（随其他覆盖删除；关联 [`market.pin-source`](#market-pin-source)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/client-overlay.spec.tsx`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-10-10：内存启动、持久接管、旧源修复与重复写入回归通过

##### `market.test-discover-overlay`

<a id="market-test-discover-overlay"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/client-overlay.spec.tsx`
- **改动**：上游浮层用例改为从发现页进入。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：默认视图改为发现页后，调整上游浮层用例的进入方式。
- **删除条件**：随 market.discover-home 一起移除。（随其他覆盖删除；关联 [`market.discover-home`](#market-discover-home)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/client-overlay.spec.tsx`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-10-10：隔离 staging Market check 的 24 个测试文件通过（317 passed、9 策略 skipped），覆盖发现入口、安装标识、详情自动检查/失败重试、更新/卸…
  - 2026-10-20（T0018）：上游 2.0.18 自己在安装/卸载后按「installed 视图或已缓存清单」重读清单，发现页因为挂载时读过一次清单正好落在这个条件里，所以产…

##### `market.test-client-sidebar-panel`

<a id="market-test-client-sidebar-panel"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/client-api.spec.ts`
- **改动**：上游客户端 Slot 注册用例改为断言侧栏面板与侧栏行注册。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：上游注册用例按次序断言市场客户端的三条 Slot 注册；产品去掉底部启动器、在末尾多注册主区域面板与侧栏行，断言相应改写，其余次序与字段照旧。
- **删除条件**：随 market.sidebar-panel 一起移除。（随其他覆盖删除；关联 [`market.sidebar-panel`](#market-sidebar-panel)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/client-api.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-11-10：当前状态——侧栏上方只有一行「插件」，点开就是插件市场（右侧主区域，内容与原浮层相同：标题 + 发现 / 已安装 / 来源，含「可更新」状态）

##### `market.test-browser-no-launcher`

<a id="market-test-browser-no-launcher"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/browser-plugin.spec.ts`
- **改动**：上游 browser-plugin 用例改为断言不注册底部启动器。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：上游 browser-plugin 用例断言设置标签、侧栏启动器、浮层三格都有注册；产品不注册底部启动器，改为断言声明了这一格也不注册，其余断言保留。
- **删除条件**：随 market.sidebar-panel 一起移除。（随其他覆盖删除；关联 [`market.sidebar-panel`](#market-sidebar-panel)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/browser-plugin.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-11-10：当前状态——侧栏上方只有一行「插件」，点开就是插件市场（右侧主区域，内容与原浮层相同：标题 + 发现 / 已安装 / 来源，含「可更新」状态）

##### `market.test-setup`

<a id="market-test-setup"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/setup.tsx`
- **改动**：上游测试桩里的静态 Pill 透传 className。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：测试桩里的静态 Pill 补上 className 透传（真实 Pill 本来就透传），发现页卡片底部的「可安装 / 已安装」状态标签靠它区分。
- **删除条件**：随 market.discover-home 一起移除。（随其他覆盖删除；关联 [`market.discover-home`](#market-discover-home)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/setup.tsx`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-11-03（T0063 追加 2 更正）：用户要求在卡片最底部那行标签里写明状态，「跟之前那个一样」

##### `market.test-source-description`

<a id="market-test-source-description"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/market-settings-tab.spec.tsx`
- **改动**：跳过上游来源说明设置页用例。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：来源说明已隐藏，跳过对应设置页用例。
- **删除条件**：随 market.pin-source 一起移除。（随其他覆盖删除；关联 [`market.pin-source`](#market-pin-source)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/market-update-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/market-update-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/market-settings-tab.spec.tsx`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-10-10：内存启动、持久接管、旧源修复与重复写入回归通过

##### `market.test-update-ui`

<a id="market-test-update-ui"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/market-settings-tab.spec.tsx`
- **改动**：上游设置页用例后追加插件更新界面的产品回归。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：设置页补充插件更新界面的产品回归。
- **删除条件**：随 market.updates 一起移除。（随其他覆盖删除；关联 [`market.updates`](#market-updates)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/market-update-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/market-update-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/market-settings-tab.spec.tsx`（staging Vitest）
- **验证证据**（review.json）：
  - test:build market 检查组合锚点
  - 2026-10-20（T0018）：原地升级在 2.0.18 上不可达——PluginManager.installBundle 在 hmr 已挂载且包已在 Profile dep…
  - 2026-11-16（T0081）：用户定的规则——更新检查每次打开市场只做一次，发现页、详情、「已安装」共用结果

##### `market.test-discover-home`

<a id="market-test-discover-home"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/market-settings-tab.spec.tsx`
- **改动**：上游设置页用例改默认视图，并追加发现页标记、状态标签、自动检查与重试的产品回归。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：调整上游设置页用例的默认视图，并追加发现页、卡片「+ / ✓」标记、底部状态标签与状态底色、自动检查与重试的产品回归（market-home-ui-tests.inc）。
- **删除条件**：随 market.discover-home 一起移除。（随其他覆盖删除；关联 [`market.discover-home`](#market-discover-home)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/market-settings-tab.spec.tsx`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-10-10：隔离 staging Market check 的 24 个测试文件通过（317 passed、9 策略 skipped），覆盖发现入口、安装标识、详情自动检查/失败重试、更新/卸…
  - 2026-10-20（T0018）：上游 2.0.18 自己在安装/卸载后按「installed 视图或已缓存清单」重读清单，发现页因为挂载时读过一次清单正好落在这个条件里，所以产…
  - 2026-11-16（T0081）：用户定的规则——更新检查每次打开市场只做一次，发现页、详情、「已安装」共用结果
  - 2026-11-09：用户要求「可更新」状态不必切到「已安装」才看得到，在发现页卡片上露出来
  - 2026-11-03（T0063 追加 2 更正）：用户要求在卡片最底部那行标签里写明状态，「跟之前那个一样」
  - 2026-12-04（T0119）：润洲 0.3.37 灰度演练发现，市场开着时后台放行新版本，点发现页 ↻ 后卡片仍是「已安装」，要重开市场才翻成「可更新」：T0081 让更新检…

##### `market.test-restart-ui`

<a id="market-test-restart-ui"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/market-settings-tab.spec.tsx`
- **改动**：上游设置页用例后追加重启横幅产品回归，并给 api.js 替身补上新导出。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：设置页补充「更新后需重启」横幅的产品回归：宿主报 restart-required + module-comparison 时说出是哪个插件、为什么要重启并能一键重启，宿主没给原因时退回通用文案，宿主即时生效时不提示，重新挂载时按状态端点报的清单恢复横幅；同时给上游显式列举的 api.js 替身补上新导出。
- **删除条件**：随 market.restart-prompt 一起移除。（随其他覆盖删除；关联 [`market.restart-prompt`](#market-restart-prompt)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/market-settings-tab.spec.tsx`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-10-22（T0048）：新增

##### `market.test-local-timestamps`

<a id="market-test-local-timestamps"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/market-settings-tab.spec.tsx`
- **改动**：上游用例的目录时间断言改为本地时间格式。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：上游用例按原始 ISO 字符串断言「目录更新于 / 缓存有效期至」；产品改为本地时间显示，断言同一时间的本地格式。
- **删除条件**：随 market.local-timestamps 一起移除。（随其他覆盖删除；关联 [`market.local-timestamps`](#market-local-timestamps)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/market-settings-tab.spec.tsx`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-11-10：新增

##### `market.test-docs-link`

<a id="market-test-docs-link"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/market-settings-tab.spec.tsx`、`desktop/dsh-community-market/tests/client-overlay.spec.tsx`、`desktop/dsh-community-market/tests/market-runtime.spec.ts`
- **改动**：上游用例的来源链接断言改为「教程」文档入口，并追加文档入口产品回归。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：上游用例断言右上角来源链接指向来源主页、卡片来源写来源名；产品改为「教程」文档入口，相应改写这几处断言，并补上产品回归：卡片来源打开该插件文档且不打开详情、右上角打开文档总览、只打开文档中心自己的地址、换不到登录码时照样打开。
- **删除条件**：随 market.docs-link 一起移除。（随其他覆盖删除；关联 [`market.docs-link`](#market-docs-link)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/market-settings-tab.spec.tsx`（staging Vitest）、`desktop/dsh-community-market/tests/client-overlay.spec.tsx`（staging Vitest）、`desktop/dsh-community-market/tests/market-runtime.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-11-11：新增

##### `market.test-plugin-notes`

<a id="market-test-plugin-notes"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/market-settings-tab.spec.tsx`、`desktop/dsh-community-market/tests/market-runtime.spec.ts`
- **改动**：上游用例补上 readMarketPluginNotes 替身与路由个数，并追加更新说明产品回归。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：上游 api.js 替身逐个列出导出、运行时用例按个数断言宿主注册的路由；补上 readMarketPluginNotes 替身、路由个数加一，并追加产品回归：详情与确认框的请求参数（有更新 / 无更新 / 未安装 / 确认框按包名）、新到旧列出、语言回退与注明、空说明、读取失败不挡更新、正文不当 HTML；宿主路由的上游地址与参数、字段裁剪、参数校验与读不到时 502。
- **删除条件**：随 market.plugin-notes 一起移除。（随其他覆盖删除；关联 [`market.plugin-notes`](#market-plugin-notes)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/market-settings-tab.spec.tsx`（staging Vitest）、`desktop/dsh-community-market/tests/market-runtime.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-11-26（T0114）：新增 market.plugin-notes 与 market.test-plugin-notes，market.auth 的授权钩子把 /v1…

##### `market.test-source-repair`

<a id="market-test-source-repair"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/market-state-persistence.spec.ts`
- **改动**：上游持久化用例后追加旧来源自愈的产品回归。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：补充旧来源自愈的产品回归。
- **删除条件**：随 market.pin-source 一起移除。（随其他覆盖删除；关联 [`market.pin-source`](#market-pin-source)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/market-state-persistence.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-10-10：内存启动、持久接管、旧源修复与重复写入回归通过
  - 2026-10-20（T0018）：Desktop v2.0.18 把 registerMarketRoutes 的 desktop-plugins provider 删掉，ind…

##### `market.test-lifecycle-migration`

<a id="market-test-lifecycle-migration"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`、`market-server`
- **修改目标**：`desktop/dsh-community-market/tests/host-routes.spec.ts`
- **改动**：上游生命周期用例等产品来源迁移完成后再断言。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：生命周期用例等待产品来源迁移完成后再断言。
- **删除条件**：随 market.pin-source 一起移除。（随其他覆盖删除；关联 [`market.pin-source`](#market-pin-source)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/host-routes.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-10-10：内存启动、持久接管、旧源修复与重复写入回归通过
  - 2026-10-20（T0018）：Desktop v2.0.18 把 registerMarketRoutes 的 desktop-plugins provider 删掉，ind…

##### `market.test-upstream-install-specs`

<a id="market-test-upstream-install-specs"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-community-market/tests/market-install.spec.ts`、`desktop/dsh-community-market/tests/github-install.spec.ts`
- **改动**：上游安装用例改用真实临时 Profile 目录，并接受产品固定的 npm registry 选项。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：上游安装用例的 profile 目录是假路径，且不认产品固定的 npm registry 选项。
- **删除条件**：随 market.registry 一起移除，或上游自己用真实临时目录并带上 registry。（上游接管即可删；关联 [`market.registry`](#market-registry)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/market-registry-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/market-registry-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/market-install.spec.ts`（staging Vitest）、`desktop/dsh-community-market/tests/github-install.spec.ts`（staging Vitest）
- **验证证据**：**review.json 没有记录**

##### `market.test-product-specs`

<a id="market-test-product-specs"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-community-market/tests/market-update.spec.ts`、`desktop/dsh-community-market/tests/market-registry-candidates.spec.ts`、`desktop/dsh-community-market/tests/market-discover-latency.spec.ts`
- **改动**：向市场 tests/ 加入插件更新、私有 Registry 安装候选与发现页首屏延迟的产品 Vitest 用例。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：插件更新、私有 Registry 安装候选与「发现」首屏延迟的产品回归，由 Market 的 Vitest 在 staging 中执行。
- **删除条件**：随 market.updates / market.registry / market.catalog-stale-first 一起移除。（随其他覆盖删除；关联 [`market.updates`](#market-updates)、[`market.registry`](#market-registry)、[`market.catalog-stale-first`](#market-catalog-stale-first)）
- **升级复查**：
  - 复制产品文件（doctor 恒为 ✔）：看上游是否在同一路径新增 / 改写了文件，或不再引用它；`--upstream-diff` 把这类文件标为「整文件替换」。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-community-market/tests/market-update.spec.ts`（staging Vitest）、`desktop/dsh-community-market/tests/market-registry-candidates.spec.ts`（staging Vitest）、`desktop/dsh-community-market/tests/market-discover-latency.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - test:build market 检查组合锚点
  - test:build market
  - 2026-10-20（T0018）：原地升级在 2.0.18 上不可达——PluginManager.installBundle 在 hmr 已挂载且包已在 Profile dep…
  - 2026-10-20（T0018）：pnpm argv 由官方管理器拼装，market 碰不到

##### `market.desktop-official-market-off-test`

<a id="market-desktop-official-market-off-test"></a>

- **模块 · 阶段 · 类型**：market · prepare · 产品定制（customization）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/tests/profile.spec.ts`
- **改动**：上游 Profile 用例追加关闭官方市场 bundle 的产品回归。
- **需求**：G17 （质量）市场行为有成套回归，并在 CI 里跑。
- **原因**：构建模块自己的回归没有 yaml 依赖，只能校验锚点落点；关闭 bundle 连同清理预置索引源的实际行为由这份补进上游 Profile 用例的产品回归在 staging 的 Desktop Vitest 里跑真实 yaml。
- **删除条件**：随 market.desktop-official-market-off 一起移除。（随其他覆盖删除；关联 [`market.desktop-official-market-off`](#market-desktop-official-market-off)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/market/market-desktop-overlay.test.mjs build/modules/market/market-notes-overlay.test.mjs build/modules/market/overlays.test.mjs`。
- **测试**：`build/modules/market/market-desktop-overlay.test.mjs`、`build/modules/market/market-notes-overlay.test.mjs`、`build/modules/market/overlays.test.mjs`、`desktop/dsh-plugin-desktop/tests/profile.spec.ts`（staging Vitest）
- **验证证据**（review.json）：
  - 2026-10-21（T0040）：新增，T0037 的遗漏

### H. 应用更新

<a id="req-h1"></a>

#### H1 应用更新来自 TokensCowork 自己的发布，不连 DeepSeek 的更新源。

##### `updates.disable-official`

<a id="updates-disable-official"></a>

- **模块 · 阶段 · 类型**：updates · prepare · 产品定制（customization）
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/cordis.patch.yml`
- **改动**：cordis.patch.yml 中停用上游 desktop-updates（官方 DSH Desktop 更新源）。
- **需求**：H1 应用更新来自 TokensCowork 自己的发布，不连 DeepSeek 的更新源。；A8 不向 DeepSeek 发送遥测、会话日志、插件清单，不拉远程配置，不受 DeepSeek 强制更新。
- **原因**：上游 desktop-updates 指向官方 DSH Desktop 发布，与本产品无关，始终停用。
- **删除条件**：上游可配置产品 Release 来源时，改为配置并删除停用条目。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/updates/updates-overlay.test.mjs`。
- **测试**：`build/modules/updates/updates-overlay.test.mjs`
- **验证证据**（review.json）：
  - test:build updates 含纯净/产品菜单谓词行为及 Release 配置
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `updates.release-source`

<a id="updates-release-source"></a>

- **模块 · 阶段 · 类型**：updates · configure · 产品定制（customization） · 条件启用
- **上游输入**：`product`、`plugin:tokens-version-updates`
- **修改目标**：`desktop/dsh-plugin-desktop/cordis.patch.yml`
- **改动**：cordis.patch.yml 中给更新插件配置产品名与产品发布仓库。
- **需求**：H1 应用更新来自 TokensCowork 自己的发布，不连 DeepSeek 的更新源。
- **原因**：让更新插件跟随当前产品名与发布仓库，不修改只读插件子模块。
- **删除条件**：插件自身读取产品配置后移除。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 产品定制：上游升级本身不让它过时；看上游是否新增了可替代的公开配置或同等功能，有就改用配置并删除本条。
  - 回归：`node --test --test-concurrency=1 build/modules/updates/updates-overlay.test.mjs`。
- **测试**：`build/modules/updates/updates-overlay.test.mjs`
- **验证证据**（review.json）：
  - test:build updates 含纯净/产品菜单谓词行为及 Release 配置
  - 2026-10-21：更新插件 pin 换到 0.1.2（0304f85，去掉停发的 dsh-invariants、修复 DSH 0.2 上侧栏下载按钮渲染即崩）

<a id="req-h3"></a>

#### H3 下载前能看到这一版更新了什么（按界面语言）。

##### `updates.manual-check-notes-source`

<a id="updates-manual-check-notes-source"></a>

- **模块 · 阶段 · 类型**：updates · plugins · 临时修复（workaround） · 条件启用
- **上游输入**：`plugin:tokens-version-updates`
- **修改目标**：`插件 tokens-version-updates · index.js`
- **改动**：更新插件把手动检查结果回退给宿主显示前，把发布说明正文挂到结果上。
- **需求**：H3 下载前能看到这一版更新了什么（按界面语言）。
- **原因**：插件跑在宿主进程里拿不到 Electron 对话框，回退给宿主显示时会丢掉它查到的发布说明；回退前把插件自己渲染好的正文挂到结果上。
- **删除条件**：插件自己在回退路径带上正文，或宿主给插件开放通用弹窗入口时移除；与 updates.manual-check-notes 同进退。（上游接管即可删；关联 [`updates.manual-check-notes`](#updates-manual-check-notes)）
- **升级复查**：
  - `yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。
  - 插件 pin 变化时：`yarn product:overlays --upstream-diff plugin:tokens-version-updates=<候选提交>`。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
  - 回归：`node --test --test-concurrency=1 build/modules/updates/release-notes-dialog-overlay.test.mjs`。
- **测试**：`build/modules/updates/release-notes-dialog-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-26：用户反馈「检查更新」弹窗只有版本号

##### `updates.manual-check-notes`

<a id="updates-manual-check-notes"></a>

- **模块 · 阶段 · 类型**：updates · prepare · 临时修复（workaround） · 条件启用
- **上游输入**：`desktop`
- **修改目标**：`desktop/dsh-plugin-desktop/src/electron-runtime.ts`
- **改动**：宿主手动检查更新的结果弹窗显示插件带来的发布说明。
- **需求**：H3 下载前能看到这一版更新了什么（按界面语言）。
- **原因**：宿主手动检查结果的弹窗只有版本号；用户要求看到这一版改了什么，显示更新插件随结果带来的发布说明。
- **删除条件**：上游弹窗自己显示发布说明，或宿主给插件开放通用弹窗入口时移除；与 updates.manual-check-notes-source 同进退。（上游接管即可删；关联 [`updates.manual-check-notes-source`](#updates-manual-check-notes-source)）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 改 pin 前：`yarn product:overlays --upstream-diff desktop=<候选提交>` 在候选源码上试跑本条，并列出目标文件里靠近本条改动处的上游片段（⚠）。
  - 临时修复：在临时 staging 停用本条，用同一失败案例复现；上游通过才删，不能只按版本号删。
  - 回归：`node --test --test-concurrency=1 build/modules/updates/release-notes-dialog-overlay.test.mjs`。
- **测试**：`build/modules/updates/release-notes-dialog-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-26：用户反馈「检查更新」弹窗只有版本号

<a id="req-h5"></a>

#### H5 菜单 / 托盘里能手动「检查更新」，已是最新时明确告知。

##### `updates.tray-command-id`

<a id="updates-tray-command-id"></a>

- **模块 · 阶段 · 类型**：updates · plugins · 版本适配（compatibility） · 条件启用
- **上游输入**：`desktop`、`plugin:tokens-version-updates`
- **修改目标**：`插件 tokens-version-updates · index.js`
- **改动**：产品更新插件的托盘「检查更新」项补上 check-for-updates 命令 ID。
- **需求**：H5 菜单 / 托盘里能手动「检查更新」，已是最新时明确告知。
- **原因**：新版顶部菜单按 check-for-updates ID 查找命令；给产品更新插件的托盘项补齐 ID，复用原有手动检查。
- **删除条件**：更新插件原生注册相同 ID，或 Desktop 改用新的更新命令 API 时移除；不能只按菜单文案验收。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor` 在已安装副本上执行：✖ 改写，○ 核对删除条件；◌ 表示读的是已加工副本，需完整装配后再判。
  - 插件 pin 变化时：`yarn product:overlays --upstream-diff plugin:tokens-version-updates=<候选提交>`。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
  - 回归：`node --test --test-concurrency=1 build/modules/updates/updates-overlay.test.mjs`。
- **测试**：`build/modules/updates/updates-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-09-14：57 项外层测试通过
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查
  - 2026-10-21：更新插件 pin 换到 0.1.2（0304f85，去掉停发的 dsh-invariants、修复 DSH 0.2 上侧栏下载按钮渲染即崩）

### J. 发布与质量流程

<a id="req-j5"></a>

#### J5 内核与依赖版本固定，内置插件的内核依赖与产品一致、不混入旧版内核。

##### `runtime.dsh-version`

<a id="runtime-dsh-version"></a>

- **模块 · 阶段 · 类型**：runtime · prepare · 版本适配（compatibility）
- **上游输入**：`desktop`、`dsh`
- **修改目标**：按上游 workspaces 动态展开（`yarn product:overlays --file <路径>` 可查）
- **改动**：Desktop 各 workspace 的 DSH 依赖与 peers 统一为产品固定的运行时版本，冷却期只豁免该版本。
- **需求**：J5 内核与依赖版本固定，内置插件的内核依赖与产品一致、不混入旧版内核。
- **原因**：统一外层固定的 DSH 依赖及 peers，保留 Desktop Yarn patches，冷却期只豁免产品固定版本。
- **删除条件**：Desktop 原生依赖图与产品固定运行时一致时评估缩减；不能删除闭包及 immutable lock 验证。（上游接管即可删）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 目标按上游 package.json 的 workspaces 展开：`yarn product:overlays --file <路径>` 查实际文件。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
- **测试**：**无构建测试**
- **验证证据**（review.json）：
  - 2026-10-10：DSH 跟随 Desktop v2.0.17 固定到 0.2.0-rc.2
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

##### `runtime.plugin-dependencies`

<a id="runtime-plugin-dependencies"></a>

- **模块 · 阶段 · 类型**：runtime · assemble · 版本适配（compatibility）
- **上游输入**：`dsh`、`product`
- **修改目标**：`插件 tokens-version-updates · package.json`、`插件 dsh-tokensapi-ui · package.json`、`插件 tokens-login · package.json`、`插件 tokens-model-manager · package.json`、`插件 tokens-dsh-web-search · package.json`、`插件 tokens-loop-guard · package.json`、`插件 tokens-session-log · package.json`
- **改动**：内置产品插件 package.json 的 DSH 依赖与 peers 对齐产品固定的运行时版本。
- **需求**：J5 内核与依赖版本固定，内置插件的内核依赖与产品一致、不混入旧版内核。
- **原因**：产品插件与宿主共用同一套 DSH 运行时，插件的 DSH 依赖及 peers 对齐产品固定版本。
- **删除条件**：插件发布版本与产品运行时固定一致时，仍保留作为装配约束；不单独删除。（只由产品决定）
- **升级复查**：
  - `yarn product:overlays --doctor`：✖ 锚点失配需改写，○ 无变化即候选删除。
  - 插件 pin 变化时：`yarn product:overlays --upstream-diff plugin:tokens-version-updates=<候选提交>`。
  - 插件 pin 变化时：`yarn product:overlays --upstream-diff plugin:dsh-tokensapi-ui=<候选提交>`。
  - 插件 pin 变化时：`yarn product:overlays --upstream-diff plugin:tokens-login=<候选提交>`。
  - 插件 pin 变化时：`yarn product:overlays --upstream-diff plugin:tokens-model-manager=<候选提交>`。
  - 插件 pin 变化时：`yarn product:overlays --upstream-diff plugin:tokens-dsh-web-search=<候选提交>`。
  - 插件 pin 变化时：`yarn product:overlays --upstream-diff plugin:tokens-loop-guard=<候选提交>`。
  - 插件 pin 变化时：`yarn product:overlays --upstream-diff plugin:tokens-session-log=<候选提交>`。
  - 版本适配：上游结构、路径或参数变化最先打到这类；○ 时核对上游是否已原生支持。
  - 回归：`node --test --test-concurrency=1 build/modules/runtime/runtime-version-overlay.test.mjs`。
- **测试**：`build/modules/runtime/runtime-version-overlay.test.mjs`
- **验证证据**（review.json）：
  - 2026-10-10：DSH 跟随 Desktop v2.0.17 固定到 0.2.0-rc.2
  - 2026-10-20：随 v0.7.0（Desktop 2.0.18 / DSH 0.2.1-rc.2）复查

## 附录：按模块索引

| 覆盖 | 阶段 | 类型 | 需求 | 删除归类 | 测试 | 改动 |
|---|---|---|---|---|---:|---|
| [`platform.system-proxy-bridge`](#platform-system-proxy-bridge) | prepare | 版本适配 | E10 | 随其他覆盖删除 | 1 | 在主进程、supervisor 与隔离 Host 之间新增按 URL 查询 Electron 系统代理的通道（上游没有）。 |
| [`platform.mac-adhoc-sign`](#platform-mac-adhoc-sign) | prepare | 版本适配 | B9 | 上游接管即可删 | 0 | 没有正式签名凭据时，用产品的 ad-hoc 签名脚本替换上游 mac 未签名打包的 afterPack 回调。 |
| [`platform.mac-entitlements-plist`](#platform-mac-entitlements-plist) | prepare | 版本适配 | B9 | 上游接管即可删 | 1 | 把上游打包配置引用的 Harness 仓库 entitlements 清单放到 staging 的同一路径。 |
| [`platform.harness-primary-runtime-lock`](#platform-harness-primary-runtime-lock) | prepare | 版本适配 | B10 | 上游接管即可删 | 0 | 把解释器载荷准备脚本要读的 primary-runtime/lock.json 与 smoke.py 放到 staging 的同一路径。 |
| [`platform.windows-acl-assets`](#platform-windows-acl-assets) | prepare | 临时修复 | B8 | 随其他覆盖删除 | 2 | 向 Desktop 源码加入产品的无窗口宿主控制台、基础设施熔断实现及其 staging 用例。 |
| [`platform.fs-ext-architecture`](#platform-fs-ext-architecture) | prepare | 版本适配 | B9 | 上游接管即可删 | 1 | 上游 fs-ext 原生绑定准备脚本改为按外层指定的架构编译，不再只按本机架构。 |
| [`platform.windows-acl-console`](#platform-windows-acl-console) | prepare | 临时修复 | B8 | 上游接管即可删 | 2 | 上游 ACL 运行器的 AllocConsole 换成产品无窗口控制台。 |
| [`platform.windows-acl-fuse`](#platform-windows-acl-fuse) | prepare | 临时修复 | B8 | 上游接管即可删 | 1 | 上游 pwsh 沙箱遇到空输出的 0xC0000142 时按会话与模式熔断，不再反复启动。 |
| [`platform.windows-store-app-id`](#platform-windows-store-app-id) | prepare | 版本适配 | B5 | 上游接管即可删 | 1 | 商店包里跳过上游设置 AppUserModelID 的调用，EXE 版不变。 |
| [`platform.web-fetch-proxy-fallback`](#platform-web-fetch-proxy-fallback) | installed | 版本适配 | E10 | 上游接管即可删 | 1 | 已安装的 dsh-web-fetch-http 在没有现有路由和显式代理变量时按请求 URL 回退到系统代理。 |
| [`platform.package-identity`](#platform-package-identity) | configure | 产品定制 | B1 B6 | 上游接管即可删 | 1 | 改写 Desktop package.json 的产品版本、appId、安装器名称与 GUID、afterSign 回调，并按打包目标剔除异架构原生依赖。 |
| [`platform.windows-store-package`](#platform-windows-store-package) | configure | 产品定制 | B5 | 只由产品决定 | 1 | electron-builder 配置增加 appx（MSIX）目标与商店包标识。 |
| [`platform.windows-store-assets`](#platform-windows-store-assets) | configure | 产品定制 | B5 | 随其他覆盖删除 | 1 | 向 build/appx 放入产品的开始菜单、任务栏与商店图标。 |
| [`platform.windows-store-manifest`](#platform-windows-store-manifest) | configure | 版本适配 | B5 | 上游接管即可删 | 1 | appx 清单模板声明关闭文件与注册表写入重定向。 |
| [`platform.mac-packaged-uv-check`](#platform-mac-packaged-uv-check) | configure | 版本适配 | B9 | 随其他覆盖删除 | 1 | 上游 afterPack 的 uv 检查只检查 DSH_MAC_ARCH 本架构那一个。 |
| [`platform.nsis-resources`](#platform-nsis-resources) | configure | 临时修复 | B1 | 上游接管即可删 | 0 | NSIS 解压改用验证过的 Unicode 资源，替换捆绑包里错放的 ANSI nsisunz.dll。 |
| [`platform.windows-installer-guard`](#platform-windows-installer-guard) | configure | 临时修复 | B1 B2 | 上游接管即可删 | 1 | 安装器增加升级时的文件占用检查，并让卸载保留用户数据（不采用上游的卸载删数据）。 |
| [`platform.mac-single-arch-release`](#platform-mac-single-arch-release) | configure | 版本适配 | B9 | 上游接管即可删 | 1 | 上游 release-mac 改为只构建 runner 原生架构，公证交给产品回调，DMG 用 ULFO 且不生成 blockmap。 |
| [`platform.mac-release-verification`](#platform-mac-release-verification) | configure | 版本适配 | B3 | 随其他覆盖删除 | 1 | 上游 macOS 发布校验只校验所选原生架构。 |
| [`platform.mac-entitlement-arch`](#platform-mac-entitlement-arch) | configure | 版本适配 | B3 | 随其他覆盖删除 | 1 | 上游 entitlements 校验按所选原生架构核对主程序与全部 Helper。 |
| [`platform.mac-notarization-hook`](#platform-mac-notarization-hook) | configure | 产品定制 | B4 | 只由产品决定 | 1 | 加入产品 afterSign 公证脚本：先保存已签名应用与 Apple 提交编号再等待公证，超时可续接。 |
| [`market.synthetic-proxy`](#market-synthetic-proxy) | prepare | 版本适配 | G7 | 上游接管即可删 | 5 | 市场受限 HTTP 客户端只对产品市场域名放行 fake-IP（含 IPv6）地址。 |
| [`market.icon-synthetic-proxy`](#market-icon-synthetic-proxy) | prepare | 版本适配 | G7 | 上游接管即可删 | 2 | 市场图标拉取路由的 fake-IP 豁免名单加入产品市场主机。 |
| [`market.pin-source`](#market-pin-source) | prepare | 产品定制 | G1 | 只由产品决定 | 3 | 市场来源固定为唯一的产品来源并自动修复旧来源，隐藏来源增删与来源说明。 |
| [`market.auth`](#market-auth) | prepare | 产品定制 | G1 | 上游接管即可删 | 5 | 市场目录请求带当前 API Key，换 Key 时缓存失效、授权目录不落盘、跨域重定向不带凭据。 |
| [`market.updates`](#market-updates) | prepare | 产品定制 | G2 | 上游接管即可删 | 6 | 市场增加已装 npm 插件的更新检查、确认与执行（先卸载再安装，保留配置与选中状态）。 |
| [`market.registry`](#market-registry) | prepare | 产品定制 | G2 | 上游接管即可删 | 5 | 市场支持 tokenscowork 私有包身份、schema、版本验证与私有 Registry 安装路由。 |
| [`market.update-checks-api`](#market-update-checks-api) | prepare | 产品定制 | G4 | 随其他覆盖删除 | 3 | 市场客户端 API 增加插件更新检查调用。 |
| [`market.slow-network`](#market-slow-network) | prepare | 产品定制 | G9 | 上游接管即可删 | 3 | 放宽市场插件下载的进程内超时预算，超时失败显示为网络提示。 |
| [`market.discover-home`](#market-discover-home) | prepare | 产品定制 | G3 G4 G14 | 上游接管即可删 | 4 | 市场默认进入「发现」页，卡片按安装状态显示「+ / ✓」标记与状态标签，每次打开只检查一次更新。 |
| [`market.discover-home-styles`](#market-discover-home-styles) | prepare | 产品定制 | G3 | 随其他覆盖删除 | 2 | 市场样式表增加卡片状态标记、状态标签与已安装卡片底色。 |
| [`market.sidebar-panel`](#market-sidebar-panel) | prepare | 产品定制 | G14 G15 | 只由产品决定 | 3 | 市场入口从侧栏底部浮层启动器改为侧栏上方「插件」行加主区域面板。 |
| [`market.local-timestamps`](#market-local-timestamps) | prepare | 产品定制 | G10 | 上游接管即可删 | 2 | 「目录更新于 / 缓存有效期至」从原样的 UTC ISO 字符串改为按本机时区与语言显示。 |
| [`market.docs-link`](#market-docs-link) | prepare | 产品定制 | G6 | 上游接管即可删 | 2 | 「当前来源」与卡片「来源」链接改为「教程」，用一次性登录码在浏览器打开插件文档中心。 |
| [`market.catalog-fast-fail`](#market-catalog-fast-fail) | prepare | 产品定制 | G8 | 上游接管即可删 | 3 | 产品目录源的单次远程请求预算从 30 秒收到 8 秒，其他源保持上游默认。 |
| [`market.catalog-manifest-cache`](#market-catalog-manifest-cache) | prepare | 产品定制 | G8 | 上游接管即可删 | 3 | 产品来源的 source.json 清单按来源缓存 24 小时，不再在每次目录扫描前重拉。 |
| [`market.catalog-stale-first`](#market-catalog-stale-first) | prepare | 产品定制 | G8 | 上游接管即可删 | 3 | 目录快照过期时先返回旧快照再后台刷新，刷新失败保留旧内容并给出重试。 |
| [`market.test-stale-scan-option`](#market-test-stale-scan-option) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 4 | 上游运行时用例对 scanCatalog 选项的逐字断言补上 allowStale。 |
| [`market.restart-prompt`](#market-restart-prompt) | prepare | 产品定制 | G11 | 上游接管即可删 | 3 | 插件更新后宿主报 restart-required 时，市场显示写明插件与原因的横幅和「立即重启」（上游只有一闪而过的 Toast）。 |
| [`market.plugin-notes`](#market-plugin-notes) | prepare | 产品定制 | G5 | 上游接管即可删 | 2 | 插件详情与「确认更新」对话框显示市场服务提供的中英文版本更新说明。 |
| [`market.brand-copy`](#market-brand-copy) | prepare | 产品定制 | G12 | 只由产品决定 | 2 | 市场中英文安装、卸载、更新与重启文案里的上游品牌替换为产品名。 |
| [`market.test-builtin-source`](#market-test-builtin-source) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 3 | 跳过上游内置多来源路由用例。 |
| [`market.test-persisted-catalog`](#market-test-persisted-catalog) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 3 | 跳过上游持久化目录用例。 |
| [`market.test-builtin-runtime`](#market-test-builtin-runtime) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 3 | 跳过上游内置来源的运行时用例。 |
| [`market.test-add-source-ui`](#market-test-add-source-ui) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 3 | 跳过上游来源增删界面用例。 |
| [`market.test-discover-overlay`](#market-test-discover-overlay) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 3 | 上游浮层用例改为从发现页进入。 |
| [`market.test-client-sidebar-panel`](#market-test-client-sidebar-panel) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 3 | 上游客户端 Slot 注册用例改为断言侧栏面板与侧栏行注册。 |
| [`market.test-browser-no-launcher`](#market-test-browser-no-launcher) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 3 | 上游 browser-plugin 用例改为断言不注册底部启动器。 |
| [`market.test-setup`](#market-test-setup) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 3 | 上游测试桩里的静态 Pill 透传 className。 |
| [`market.test-source-description`](#market-test-source-description) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 4 | 跳过上游来源说明设置页用例。 |
| [`market.test-update-ui`](#market-test-update-ui) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 4 | 上游设置页用例后追加插件更新界面的产品回归。 |
| [`market.test-discover-home`](#market-test-discover-home) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 3 | 上游设置页用例改默认视图，并追加发现页标记、状态标签、自动检查与重试的产品回归。 |
| [`market.test-restart-ui`](#market-test-restart-ui) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 3 | 上游设置页用例后追加重启横幅产品回归，并给 api.js 替身补上新导出。 |
| [`market.test-local-timestamps`](#market-test-local-timestamps) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 3 | 上游用例的目录时间断言改为本地时间格式。 |
| [`market.test-docs-link`](#market-test-docs-link) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 5 | 上游用例的来源链接断言改为「教程」文档入口，并追加文档入口产品回归。 |
| [`market.test-plugin-notes`](#market-test-plugin-notes) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 4 | 上游用例补上 readMarketPluginNotes 替身与路由个数，并追加更新说明产品回归。 |
| [`market.test-source-repair`](#market-test-source-repair) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 3 | 上游持久化用例后追加旧来源自愈的产品回归。 |
| [`market.test-lifecycle-migration`](#market-test-lifecycle-migration) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 3 | 上游生命周期用例等产品来源迁移完成后再断言。 |
| [`market.test-upstream-install-specs`](#market-test-upstream-install-specs) | prepare | 产品定制 | G17 | 上游接管即可删 | 5 | 上游安装用例改用真实临时 Profile 目录，并接受产品固定的 npm registry 选项。 |
| [`market.test-product-specs`](#market-test-product-specs) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 5 | 向市场 tests/ 加入插件更新、私有 Registry 安装候选与发现页首屏延迟的产品 Vitest 用例。 |
| [`market.desktop-provider`](#market-desktop-provider) | prepare | 产品定制 | G1 | 上游接管即可删 | 3 | Desktop 正常启动时固定启用 community-market，并修复被崩溃恢复写成 disabled 的记录。 |
| [`market.desktop-official-market-off`](#market-desktop-official-market-off) | prepare | 产品定制 | G1 | 上游接管即可删 | 3 | Desktop 正常启动时关闭官方「自定义插件市场」bundle，并清掉它预置的索引源。 |
| [`market.desktop-official-market-off-test`](#market-desktop-official-market-off-test) | prepare | 产品定制 | G17 | 随其他覆盖删除 | 4 | 上游 Profile 用例追加关闭官方市场 bundle 的产品回归。 |
| [`market.plugin-page-single-market`](#market-plugin-page-single-market) | prepare | 产品定制 | G1 G15 | 上游接管即可删 | 3 | Desktop 插件页的多市场卡片、「来源配置」弹窗与市场开关收敛为一张产品市场卡。 |
| [`market.plugin-page-hide-remote-control`](#market-plugin-page-hide-remote-control) | prepare | 产品定制 | A9 | 只由产品决定 | 3 | Desktop 插件页隐藏 Agents Anywhere 远程控制卡，bundle 启停不变。 |
| [`market.plugin-page-hide-official-market`](#market-plugin-page-hide-official-market) | prepare | 产品定制 | G1 | 随其他覆盖删除 | 4 | 插件页「更多」清单隐藏官方「自定义插件市场」bundle，并改写上游对应用例。 |
| [`market.plugin-page-install`](#market-plugin-page-install) | installed | 产品定制 | G15 | 上游接管即可删 | 1 | DSH 插件页去掉「添加插件」，openInstall 不再打开安装对话框。 |
| [`market.plugin-page-sidebar-entry`](#market-plugin-page-sidebar-entry) | installed | 产品定制 | G15 | 上游接管即可删 | 2 | DSH 插件页不再注册侧栏「插件」导航行，插件页本身照常注册。 |
| [`runtime.dsh-version`](#runtime-dsh-version) | prepare | 版本适配 | J5 | 上游接管即可删 | 0 | Desktop 各 workspace 的 DSH 依赖与 peers 统一为产品固定的运行时版本，冷却期只豁免该版本。 |
| [`runtime.pnpm-version`](#runtime-pnpm-version) | prepare | 临时修复 | G13 | 上游接管即可删 | 1 | 打包的 pnpm 从 11.8.0 换成 11.28.5，resolutions、补丁与第三方声明同步。 |
| [`runtime.test-pnpm-version`](#runtime-test-pnpm-version) | prepare | 临时修复 | G13 | 随其他覆盖删除 | 3 | 上游 package.spec 的 pnpm 版本断言从 11.8.0 改为 11.28.5。 |
| [`runtime.skip-setup-wizard`](#runtime-skip-setup-wizard) | prepare | 产品定制 | A7 | 上游接管即可删 | 1 | Desktop 启动跳过页面级首次向导并写入 skip 标记（Safe Mode 除外）。 |
| [`runtime.log-error-codes`](#runtime-log-error-codes) | prepare | 产品定制 | E13 | 上游接管即可删 | 1 | 日志脱敏不再按字段名把 code 当凭据打码。 |
| [`runtime.test-log-error-codes`](#runtime-test-log-error-codes) | prepare | 产品定制 | E13 | 随其他覆盖删除 | 2 | 上游 diagnostics.spec 的脱敏样例改为产品口径（code 保留、auth_code 仍脱敏）。 |
| [`runtime.restart-requestable`](#runtime-restart-requestable) | prepare | 临时修复 | G11 | 上游接管即可删 | 1 | desktopActions.requestRestart() 在确认框取消后不再闩住，之后仍能再次请求重启。 |
| [`runtime.gui-stderr`](#runtime-gui-stderr) | prepare | 临时修复 | B9 | 上游接管即可删 | 0 | Windows GUI 启动时写入已断开 stderr 的 EPIPE 不再抛出。 |
| [`runtime.cli-smoke-platform`](#runtime-cli-smoke-platform) | prepare | 版本适配 | B9 | 上游接管即可删 | 0 | 上游 CLI smoke 的 Node 路径比对适配 Windows 批处理 shim。 |
| [`runtime.resolver-test-urls`](#runtime-resolver-test-urls) | prepare | 版本适配 | B9 | 上游接管即可删 | 2 | 上游模块解析测试夹具的 file URL 在 Windows 上补盘符。 |
| [`runtime.open-external`](#runtime-open-external) | prepare | 产品定制 | D2 | 上游接管即可删 | 1 | desktopRuntime 桥新增 openExternal，只放行 HTTPS 与回环 HTTP。 |
| [`runtime.profile-runtime-series`](#runtime-profile-runtime-series) | prepare | 临时修复 | C5 | 上游接管即可删 | 1 | Profile 装包时，跨 DSH 运行时系列的更高版本包不再替换内置运行时。 |
| [`runtime.plugin-dependencies`](#runtime-plugin-dependencies) | assemble | 版本适配 | J5 | 只由产品决定 | 1 | 内置产品插件 package.json 的 DSH 依赖与 peers 对齐产品固定的运行时版本。 |
| [`runtime.rpc-scope`](#runtime-rpc-scope) | installed | 临时修复 | E14 | 上游接管即可删 | 1 | dsh-client-connection 注册 RPC 时显式注入 webServer。 |
| [`runtime.compaction-summary`](#runtime-compaction-summary) | installed | 临时修复 | E7 | 上游接管即可删 | 1 | dsh-compaction-basic 的摘要改为独立系统任务并校验八段 checkpoint，无效摘要保留历史。 |
| [`runtime.output-limit`](#runtime-output-limit) | installed | 临时修复 | E5 | 上游接管即可删 | 1 | pi-ai 在没有上报用量时发送配置的输出上限，不再按字符估算压低 max_tokens。 |
| [`runtime.streaming-tool-arguments`](#runtime-streaming-tool-arguments) | installed | 临时修复 | E9 | 上游接管即可删 | 1 | pi-ai 各协议不再在每段流式工具参数到达时重新解析整段 JSON。 |
| [`runtime.session-id-header`](#runtime-session-id-header) | installed | 产品定制 | E6 | 上游接管即可删 | 1 | dsh-llm-pi-ai 在有会话 id 时给每次模型请求加 X-Session-Id 头。 |
| [`runtime.web-search-settings`](#runtime-web-search-settings) | plugins | 版本适配 | C4 | 上游接管即可删 | 1 | dsh-settings 的旧设置导入把 free-search 命名空间映射到联网搜索插件的 Profile 条目。 |
| [`updates.disable-official`](#updates-disable-official) | prepare | 产品定制 | H1 A8 | 上游接管即可删 | 1 | cordis.patch.yml 中停用上游 desktop-updates（官方 DSH Desktop 更新源）。 |
| [`updates.profile-menu-check`](#updates-profile-menu-check) | prepare | 产品定制 | B9 | 随其他覆盖删除 | 1 | Profile 启动验收的更新菜单断言改为按产品更新插件是否启用来判定。 |
| [`updates.tray-command-id`](#updates-tray-command-id) | plugins | 版本适配 | H5 | 上游接管即可删 | 1 | 产品更新插件的托盘「检查更新」项补上 check-for-updates 命令 ID。 |
| [`updates.manual-check-notes-source`](#updates-manual-check-notes-source) | plugins | 临时修复 | H3 | 上游接管即可删 | 1 | 更新插件把手动检查结果回退给宿主显示前，把发布说明正文挂到结果上。 |
| [`updates.manual-check-notes`](#updates-manual-check-notes) | prepare | 临时修复 | H3 | 上游接管即可删 | 1 | 宿主手动检查更新的结果弹窗显示插件带来的发布说明。 |
| [`updates.release-source`](#updates-release-source) | configure | 产品定制 | H1 | 上游接管即可删 | 1 | cordis.patch.yml 中给更新插件配置产品名与产品发布仓库。 |
| [`branding.desktop-patch`](#branding-desktop-patch) | prepare | 产品定制 | A3 A5 | 只由产品决定 | 1 | cordis.patch.yml 中停用上游官方 UI 品牌插件，系统提示词的身份行改为产品名。 |
| [`branding.sidebar-account-row`](#branding-sidebar-account-row) | assemble | 临时修复 | D3 | 上游接管即可删 | 1 | tokens-login 侧栏账号行在已登录且展开时改为 20px 头像、4px 左边距，与上方各行对齐。 |
| [`branding.hide-feedback`](#branding-hide-feedback) | installed | 产品定制 | A6 | 上游接管即可删 | 1 | 侧栏「更多」菜单不再注册「意见反馈」。 |
| [`branding.hide-deepseek-account`](#branding-hide-deepseek-account) | installed | 产品定制 | A6 | 上游接管即可删 | 1 | 设置中不再注册 DeepSeek 官方账号页。 |
| [`branding.turn-status-copy`](#branding-turn-status-copy) | installed | 产品定制 | A4 | 上游接管即可删 | 1 | 对话状态行的「深度求索中 / Deep diving」改为产品措辞。 |
| [`branding.desktop-source`](#branding-desktop-source) | configure | 产品定制 | A1 C4 | 只由产品决定 | 0 | Desktop 源码里的产品身份、窗口标题、本地证书名、标题栏与设置文案、安装器提示改为产品，并加入 TokensHarness 旧数据迁移。 |
| [`branding.native-copy`](#branding-native-copy) | configure | 产品定制 | A1 | 上游接管即可删 | 1 | 原生对话框、托盘、恢复窗口、通知、终端与原生页面标题里的上游品牌替换为产品名。 |
| [`branding.profile-terminal-check`](#branding-profile-terminal-check) | configure | 产品定制 | B9 | 随其他覆盖删除 | 1 | Profile 启动验收按产品文案查找托盘终端入口。 |
| [`branding.mac-release-identity`](#branding-mac-release-identity) | configure | 产品定制 | A1 | 只由产品决定 | 0 | macOS 发布校验按产品名查找应用。 |
| [`branding.icon-configuration`](#branding-icon-configuration) | configure | 产品定制 | A2 | 只由产品决定 | 1 | electron-builder 的 macOS、DMG、Windows 图标指向产品图标，麦克风权限提示用产品名。 |
| [`branding.product-logo`](#branding-product-logo) | configure | 产品定制 | A2 | 只由产品决定 | 1 | 前端 Logo、favicon、托盘 SVG 与 Web 清单替换为产品资产。 |
| [`branding.installed-runtime`](#branding-installed-runtime) | configure | 产品定制 | A1 A9 | 上游接管即可删 | 1 | 已编译 npm 运行时里的标题、提示词、预设与错误文案改为产品名，并隐藏手机连接侧栏入口。 |
| [`branding.product-icons`](#branding-product-icons) | configure | 产品定制 | A2 | 只由产品决定 | 0 | 用上游图标渲染器生成产品的 ICO、ICNS 与各 DPI 托盘位图。 |
| [`guard.disable-repeat-reminder`](#guard-disable-repeat-reminder) | prepare | 产品定制 | E11 | 上游接管即可删 | 0 | 内置 tokens-loop-guard 时在 cordis.patch.yml 中停用上游 repeat-tool-reminder。 |
| [`sessionlog.disable-upstream-setting`](#sessionlog-disable-upstream-setting) | prepare | 产品定制 | F3 A8 | 上游接管即可删 | 1 | 内置 tokens-session-log 时停用上游 Session Log 设置开关。 |
| [`session.delete-sources`](#session-delete-sources) | prepare | 产品定制 | F2 | 上游接管即可删 | 1 | 向 Desktop 源码加入删除会话的核心流程、私有路由与菜单项和确认框（上游没有删除会话）。 |
| [`session.delete-host`](#session-delete-host) | prepare | 产品定制 | F2 | 随其他覆盖删除 | 1 | Desktop 宿主注册只接受本机窗口请求的删除会话路由。 |
| [`session.delete-client`](#session-delete-client) | prepare | 产品定制 | F2 | 随其他覆盖删除 | 1 | Desktop 客户端在会话菜单插槽注册「删除」项。 |
| [`session.agent-handles`](#session-agent-handles) | installed | 临时修复 | F2 | 上游接管即可删 | 1 | dsh-agent 的会话控制器保留 AgentHandle，并新增 tokensReleaseAgent(id) 释放接口。 |
| [`session.row-context-menu`](#session-row-context-menu) | installed | 产品定制 | F1 | 上游接管即可删 | 1 | 会话行右键在光标处打开同一个「…」菜单。 |
