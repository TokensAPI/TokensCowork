# TokensCowork

`master` 当前开发 **TokensCowork 0.9.0**，桌面基座为 **DSH 0.4.0-rc.1**。本仓库固定源码、应用产品配置和适配，负责跨平台构建、验收与发布。产品版本以 `VERSION` 为准，基座以 `product.json` 的 `harness` 为准。

[项目总览](docs/index.html) · [验收记录](docs/index.html#verification) · [架构与上游差异](docs/upstream-differences.html) · [0.9.0 发布说明](docs/releases/v0.9.0.md)

所有产品加工只发生在生成目录 `.build/official/`（`deepseek-harness` 固定提交的 git worktree）；`deepseek-harness/` 与 `plugins/` 子模块始终只读。

> **0.7.x 在 `release/0.7` 分支维护**（anywhere-labs 桌面端 + DSH 0.2.1，旧的 `desktop/` 子模块与 `.build/desktop` 流水线），见下文「维护 0.7.x」。

## 目录

```text
deepseek-harness/            官方 monorepo 子模块（按提交固定，apps/desktop 为桌面端）
plugins/                     内置插件源码子模块（每个插件一个独立仓库）
packages/dsh-market/         产品插件市场 @tokensapi/dsh-market（官方插件页的「发现」标签）
build/                       组装、验收与打包：build.mjs 入口，modules/*/overlays.mjs 产品覆盖，pipeline/ 流水线
scripts/                     开发启动、版本同步、发布说明校验、插件清单生成、Windows 卸载
docs/releases/               各版本发布说明与模板
market/                      插件市场服务（market/server）及其私有 npm Registry（market/registry）
download/                    静态下载页（GitHub Pages 自动部署）
.github/workflows/           产品发布、市场包检查、下载页、市场部署与公证运维
VERSION                      唯一可编辑的产品版本源
product.json                 产品身份、底座 pin、内置插件清单（officialBase 定义产品包、市场、发布者和更新源）
```

## 初始化

需要 Git、Node.js 24.22.3（上游声明 `^24.22.3 || >=26.13.1`）、pnpm（版本取 `deepseek-harness/package.json` 的 packageManager）。Windows 打包另需 Visual Studio Build Tools（C++ 与 Windows SDK）、.NET 10 SDK、PowerShell 7。

```powershell
git submodule update --init --recursive
node build/build.mjs doctor
```

## 本地开发启动

```powershell
powershell -ExecutionPolicy Bypass -File scripts\dev-desktop.ps1
```

需要时自动装配 `.build/official`（`node build/build.mjs stage` → `pnpm install --frozen-lockfile` → `pnpm run build:artifacts` + 桌面端 build + 市场包 build，首次较久），然后用官方开发启动器（`pnpm run start:desktop`）启动桌面开发版，关闭应用即退出。

| 开关 | 作用 |
| --- | --- |
| （默认，真实数据） | Harness 目录 `~/.dsh`（与官方桌面端、当前安装包共用，官方会就地升级旧会话格式）。浏览器数据在 `.build/dev-official/` |
| `-Sandbox` | 数据都在 `.build/dev-sandbox-official/`，全新用户；删目录即重置 |
| `-Prepare` | 强制重新装配（改了 `product.json` / 覆盖 / 市场包时会按内容指纹自动重新装配，一般不用加） |
| `-Build` | 只重新构建（在 staging 里直接试改源码时；`stage` 会清掉这些改动，最终要落回覆盖） |
| `-NoLaunch` | 只装配 / 构建，不启动 |
| `-WhatIf` | 只打印将要做的事（装配、构建、启动都不执行） |
| `-Force` | 仅请求已安装的 TokensCowork 正常退出。取消退出或超时会停止启动 |
| `-DevTools` | 打开开发者工具 |
| `-StageName official-xxx` | 另用一个 staging（`.build/official-xxx`），并行验证时用 |
| `-CheckPlugins` | 启动前：内置插件 + 市场插件在这个 staging 的真实宿主上跑契约用例（`check:host`） |
| `-TestPlugins` | 启动前：内置插件的功能回归（`test:cases`，宿主用例也用这个 staging） |
| `-TestMarketPlugins` | 启动前：只跑市场插件的契约用例 |

插件回归开关都是 `node build/pipeline/plugin-gate.mjs contracts|cases`（报告在 `.build/plugin-gate/`；宿主根 `.build/official-host` 由 staging 生成）。当前脚本不支持 `-Watch`。网页冒烟见 `build/pipeline/web-smoke.mjs`。

## 构建命令

| 命令 | 用途 |
| --- | --- |
| `node build/build.mjs plan` | 打印步骤 |
| `node build/build.mjs doctor` | 升级体检：在原样上游源码上逐条执行覆盖，列出 生效 / 无变化 / 失败 |
| `node build/build.mjs stage` | 只装配 staging（不安装） |
| `node build/build.mjs check` | 装配 + 安装 + 上游构建 + 市场包检查 + 产品用例，不打包（内存占用大，一次只跑一个） |
| `node build/build.mjs market` | 同上到市场包为止 |
| `node build/build.mjs refresh-lock` | 产品依赖或上游锁变化后重新生成 `build/pipeline/product-lock.patch` |
| `node build/pipeline/plugin-gate.mjs contracts` / `cases` | 插件真实宿主回归门禁（先 `check`）：各插件按 pin 导出、安装后跑 `check:host` / `test:cases` |
| `node build/build.mjs package --target win-x64` | 打包 + 安装包核对，产物在 `.build/artifacts/<target>/` |
| `node --test --test-concurrency=1 "build/**/*.test.mjs"` | 外层用例 |
| `bash scripts/set-version.sh --check` | 版本元数据一致性（VERSION、package.json、product.json、市场组件清单） |

覆盖的分类、每条的来历与退役条件见 [build/README.md](build/README.md) 与 [build/modules/README.md](build/modules/README.md)。

## 发布流程

| YML | Actions 名称 | 用途与触发 |
| --- | --- | --- |
| [release-desktop.yml](.github/workflows/release-desktop.yml) | 发布 · 桌面应用 | 手动：`rehearse` 只构建安装包与附件不发布；`build` 按 `VERSION` 发 **预发布**（打 `v<VERSION>` 标签）；`promote` 暂不开放（转正式版要用户点头） |
| [desktop-regression.yml](.github/workflows/desktop-regression.yml) | 检查 · 桌面与插件 | 核对差异页、构建宿主，执行市场、内置与外部插件回归。发布流程会调用它 |
| [market-plugin.yml](.github/workflows/market-plugin.yml) | 检查 · 插件市场 | 市场包、覆盖或流水线变更后在固定 DSH 上做类型检查、构建与用例 |
| [deploy-plugin-market.yml](.github/workflows/deploy-plugin-market.yml) | 部署 · 插件市场 | `master` 上市场服务及生成输入变更后测试并部署 market.tokensapi.ai |
| [deploy-download-page.yml](.github/workflows/deploy-download-page.yml) | 部署 · 下载页 | 发布成功或下载页文件变更后更新 GitHub Pages |
| [inspect-resume-macos-notarization.yml](.github/workflows/inspect-resume-macos-notarization.yml) | 查询/恢复 · macOS 公证 | 手动查询 Apple 公证状态；脚本在 `release/0.7` 上 |
| [warm-build-cache.yml](.github/workflows/warm-build-cache.yml) | 维护 · 预热构建缓存 | 定时刷新 0.7.x 构建缓存（锁文件取自 `release/0.7`） |

```powershell
gh workflow run release-desktop.yml --ref master -f operation=rehearse   # 演练
gh workflow run release-desktop.yml --ref master -f operation=build      # 预发布 v<VERSION>
```

桌面应用更新走官方 electron-updater，更新源是 `https://market.tokensapi.ai/dsh-desk/feeds/<target>/<渠道>.yml`，由市场后台「版本发布」按账号 / 组织 / 比例决定谁先拿到；新版本默认草稿。每个 Release 的附件约定（三平台 feed yml、安装包与 blockmap、0.7 更新插件认的旧名安装包、SHA256SUMS）见 `build/pipeline/release-assets.mjs`。

每个版本必须提供 `docs/releases/vX.Y.Z.md`（`scripts/validate-release-notes.mjs` 校验）。`VERSION=x.y.z bash scripts/set-version.sh` 同步版本到 `package.json`、`product.json` 与市场组件清单。

## 维护 0.7.x

`release/0.7` 分支保留切换前的 `master`（0.7.24 + 市场更新源，9f3f801），0.7.x 的一切都在那里：

- 检出：`git worktree add ../TokensCowork-0.7 release/0.7`，然后 `git submodule update --init --recursive`（`desktop/` 子模块）。
- 开发启动：在该检出里运行它自己的 `scripts\dev-desktop.ps1`（0.7 用法不变：真实数据 `~/.dsh`、`-Sandbox`、`-Prepare`、`-Watch` …，staging 是该检出下的 `.build/desktop`）。
- 修复：在 `release/0.7` 上提交（或从 master 挑拣只影响市场服务端以外的修复）；版本照旧 `VERSION=0.7.x bash scripts/set-version.sh` + `docs/releases/v0.7.x.md`。
- 发版：`gh workflow run release-desktop.yml --ref release/0.7 -f operation=build`（同名工作流，跑的是该分支自己的 0.7 流水线；`promote`、`rehearse` 同理），或在该分支上推 `v0.7.*` 标签。下载页与插件市场的部署只从 `master` 运行，0.7 的 Release 同样会自动刷新下载页。
- 市场服务（`market/server`）只在 `master` 维护与部署，两条线共用同一个线上市场。

## 下载页

`download/` 是独立的静态下载页，展示各版本安装包与内置插件卡片。`deploy-download-page.yml` 会在 `master` 的下载页文件变化或发布完成后自动发布，并把各 Release 的插件清单复制为同源文件。详见 [download/README.md](download/README.md)。

## 更多文档

- [build/README.md](build/README.md) — 构建结构、命令与跟上游步骤
- [market/README.md](market/README.md) — 插件市场与 Registry
- [docs/plugin-guide.md](docs/plugin-guide.md) — DSH 插件开发教程
- [docs/manual-release.md](docs/manual-release.md)、[docs/upstream-upgrade.md](docs/upstream-upgrade.md) — 当前桌面版构建、演练、发布与上游升级指南
