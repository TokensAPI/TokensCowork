# 产品构建（官方 DeepSeek Harness 桌面端底座）

`master` 的 TokensCowork 0.9.0 使用 `deepseek-harness` 子模块中的 `apps/desktop`，固定 DSH 0.4.0-rc.1。参见[项目总览与验收](../docs/index.html#verification)。
子模块只读；产品改动全部是 `build/modules/*/overlays.mjs` 里登记的覆盖，作用在生成的 staging（默认 `.build/official`，
子模块固定提交的 git worktree）上。升级时同步子模块指针与 `product.json` 的 `harness`，逐项复核原生能力、适配与插件兼容性。

## 目录

```text
build/
├─ build.mjs              入口：plan / stage / doctor / refresh-lock / check / package
├─ pipeline/
│  ├─ paths.mjs           product.json、子模块、staging 路径与内置插件名单
│  ├─ stage.mjs           staging worktree 重置、执行覆盖、套用产品锁补丁
│  ├─ overlay-engine.mjs  覆盖执行器（锚点失配报 [覆盖 id] 文件：原因）
│  ├─ anchors.mjs         replaceOnce / insertAfter / requireText …
│  ├─ product-lock.patch  上游 pnpm-lock.yaml 之上的产品依赖（refresh-lock 生成）
│  ├─ package-env.mjs     写官方打包脚本读取的 apps/desktop/.env.windows / .env.macos（Windows 7z 压缩级别 7）
│  ├─ mac-signing.mjs     从 APPLE_* Secrets 取 Developer ID 身份（不打印私钥）
│  ├─ builtin-compatibility.mjs 安装依赖后和最终 ASAR 内按固定基座的 app-boot 规则逐包检查，禁用本机豁免
│  ├─ packaged-verify.mjs 安装包核对（只读，不运行应用，需保留已安装依赖的 staging）
│  └─ upstream-differences(-html).mjs 生成 docs/upstream-differences.html（与上游的差异，按产品需求核对当前实现）
└─ modules/
   ├─ platform/   系统代理桥（宿主跟随操作系统代理 / PAC）；卸载保留用户数据；inspector 目录改名重试（Windows Defender）；
   │              安装包只带本平台本架构的原生文件（frame-forwarding prebuilds、ConPTY）
   ├─ product/    产品名 / Electron 包名 / 安装包名 / NSIS GUID、产品版本线（TOKENSCOWORK_VERSION 交给宿主）、关强更、更新源、
   │              不出 DeepSeek 欢迎页、不抢 dsh://、产品 bundle（patch 关掉 DeepSeek 服务）、产品包进工作区与包集
   ├─ brand/      用户可见文案与图标（assets/ 预生成，generate-artwork.mjs 重新生成）
   ├─ builtins/   内置插件在线更新：resolveBundleDir profile 优先 + 启动对账
   ├─ runtime/    宿主请求恢复、插件清单读取、断管保护、模型预算回归和压缩摘要检查
   ├─ session/    右键确认后调用官方工作区删除接口，释放引用和写锁，成功后清除选中状态
   ├─ market/     产品市场 packages/dsh-market（@tokensapi/dsh-market）进 staging；插件页只留一个「插件」；Desktop 重启服务
   ├─ updates/    官方 electron-updater 接市场更新源：yml 请求带 Key 与界面语言、单段 Range 差分、更新说明进对话框、Windows 未签名也带更新源
   └─ plugins/    内置插件按 product.json pin 从子模块导入；需要构建的（dsh-tokensapi-ui）用 artifact npm-tgz：下载 → sha256 / integrity 校验 → 解包（缓存 .build/cache/plugin-artifacts）
```

## 常用命令

| 命令 | 用途 |
|---|---|
| `node build/build.mjs plan` | 打印步骤 |
| `node build/build.mjs doctor` | 升级体检：在原样源码上逐条执行覆盖，列出 生效 / 无变化 / 失败；CI 每次演练先跑 |
| `node build/build.mjs stage` | 只装配 staging（不安装） |
| `node build/build.mjs refresh-lock` | 产品依赖或上游锁变化后重新生成 `product-lock.patch` |
| `node build/build.mjs check` | 装配 + 安装 + 上游构建 + 市场类型检查 / 构建 / 用例 + 内置插件对账与重启通道用例，不打包 |
| `node build/build.mjs market` | 同上到市场为止：市场包 packages/dsh-market 在固定 DSH 上的类型检查、构建与用例（CI：market-plugin.yml） |
| `node build/modules/platform/check-windows-pointer.mjs <dsh-cua-animator.exe>` | 在开启动画、有 GPU 的 Windows 桌面用 .NET 10 运行基础检查、GPU 检查、原版窗口测试及首次指针 50 ms 压力测试。传入解包后的实际动画程序路径。 |
| `node build/build.mjs package --target win-x64` | 打包 + 安装包核对，产物与 SHA256SUMS 在 `.build/artifacts/<target>/` |
| `node build/pipeline/upstream-differences.mjs [--check]` | 生成 / 校验「与上游的差异」页（正文 `build/modules/differences-by-feature.json`，以 requirements.json 为唯一需求基准，稳定编号关联当前实现与验证记录） |
| `node --test --test-concurrency=1 "build/**/*.test.mjs"` | 外层测试（执行器、迁移夹具、签名配置、差异页是否过期） |

Windows 打包需要 Visual Studio Build Tools（C++ 与 Windows SDK）、.NET 10 SDK、PowerShell 7；GitHub `windows-2022` runner
现成具备（.NET 由工作流安装）。macOS 打包在 `macos-15`（Apple Silicon）上做两个架构，x64 冒烟经 Rosetta。

## 跟上游

1. 改子模块指针和 `product.json` 的 `harness`（标签、提交、运行时版本）。
2. `node build/build.mjs doctor`：失败的覆盖按 id 修锚点；`○ 无变化` 的是删除候选。
3. 依赖或上游锁有变化时用 `node build/build.mjs refresh-lock` 更新并检查锁补丁。用 `node build/build.mjs check` 验证装配和集成。
4. 复核上游新增的 DeepSeek 服务行（遥测、远程配置、账户、反馈），需要时加进 `modules/product/desktop-product.cordis.patch.yml`（每行上方写注释，差异页取它作说明）。
5. 按 `docs/upstream-differences.html`「上游更新时怎么检查」核对；改了覆盖或补丁就在 `build/modules/differences-by-feature.json` 登记并重新生成该页。
6. 通过[上游升级检查](../docs/upstream-upgrade.md)后，按[构建与发布指南](../docs/manual-release.md)区分本地检查、GitHub 演练和预发布。
