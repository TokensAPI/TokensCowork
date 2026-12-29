# TokensCowork 桌面构建与发布指南

适用于 `master` 的 0.9.0，基座为 DSH 0.4.0-rc.1。当前为开发版。实际进度见[项目总览的验收记录](index.html#verification)，用户可见的更新内容见[中英文发布说明](releases/v0.9.0.md)。

## 1. 先选操作

| 目标 | 入口 | 结果 |
| --- | --- | --- |
| 查看本地是否需要重建 | `node build/pipeline/dev-desktop.mjs status` | 报告版本指针、装配、依赖与缺失产物，不启动应用 |
| 本地验证 | `powershell -ExecutionPolicy Bypass -File scripts\dev-desktop.ps1 -Sandbox` | 在独立目录启动开发版，保留当前用户配置 |
| 完整构建检查 | `node build/build.mjs check` | 重新装配，按锁文件安装，构建宿主并检查市场与集成用例 |
| 三平台演练 | GitHub Actions → 发布 · 桌面应用 → `rehearse` | 构建并核对附件，不创建标签或 Release |
| 预发布 | 同一工作流选择 `build` | 建立版本标签和 GitHub Pre-release，应用更新投放另由后台控制 |
| 正式发布 | `promote` 当前禁用 | 现有工作流会拒绝该操作 |

普通开发沿用 [README 的启动命令](../README.md)。默认使用 `~/.dsh`，会话和自动化任务可能就地升级。先确认没有其他客户端占用。做升级实验时只用备份副本，勿把真实目录用作测试夹具。

## 2. 准备环境与固定输入

在仓库根目录执行。Windows 需要 Git Bash、Node.js 24.22.3，以及 `deepseek-harness/package.json` 指定的 pnpm。Windows 打包还需要 Visual Studio Build Tools、Windows SDK、.NET 10 SDK 和 PowerShell 7。macOS 打包与签名在 Mac 上完成。

```powershell
git status --short --branch
git submodule update --init --recursive
node build/build.mjs plan
node build/build.mjs doctor
```

首次检出时初始化子模块。已有检出先核对工作区，避免覆盖他人的工作。固定提交、实际检出和 `product.json` 必须匹配。产品改动通过 `build/modules/` 在 `.build/official/` 中装配。不要在只读子模块里打补丁，也不要把临时生成目录当作源码。

新增或替换内置插件时，先在插件仓库完成验证并取得固定提交，再登记子模块指针与 `product.json` 中的路径、包名、版本和装配方式。核对预编译包的来源与完整性。仅在依赖或锁变化时运行 `node build/build.mjs refresh-lock` 并审查 `build/pipeline/product-lock.patch`。完整步骤见[上游升级指南](upstream-upgrade.md)。

## 3. 版本和更新说明

版本由根目录 `VERSION` 管理。切换版本时从 Git Bash 执行 `VERSION=0.9.0 bash scripts/set-version.sh`，按目标版本替换示例值。版本已同步时只执行下面的校验。

```bash
bash scripts/set-version.sh --check
version="$(tr -d '\r\n' < VERSION)"
node scripts/validate-release-notes.mjs --version "$version" --file "docs/releases/v$version.md" --format full
```

中英文说明要覆盖本次启用的官方功能和产品适配。用产品名称描述实际体验，列出升级影响、备份与回退、下载附件、验证范围和已知限制。发布前的下载地址仅是计划中的附件位置。客户端展示摘要和功能条目，需同时检查短文案和全文。

## 4. 本地验证与候选包

```powershell
npm run test:build
npm run test:uninstall
npm run test:release
node build/pipeline/upstream-differences.mjs --check
node build/build.mjs check
```

逐条确认退出码。完整检查会重新装配默认目录，先退出使用该目录的开发版。需要复核插件时，在构建完成后按[插件验证步骤](upstream-upgrade.md#plugins)运行。记录失败与跳过项，不把模拟检查计入真机结果。

只在需要本机安装包时运行 `node build/build.mjs package --target win-x64`。Mac 使用 `mac-arm64` 或 `mac-x64`。结果在 `.build/artifacts/<target>/`，检查安装文件、分块文件、更新清单、`SHA256SUMS.txt` 和 `packaged-verify.json`。签名材料和生成物不得提交。

## 5. GitHub Actions 演练与预发布

[桌面发布工作流](../.github/workflows/release-desktop.yml)由手动操作触发。普通推送和单独推标签不会触发该工作流。只有已推送的选定提交会参与构建。

1. 核对分支、提交、`VERSION` 和说明文件。工作流界面仍有旧的 0.8 字样，实际版本取自所选提交的 `VERSION`。`tag` 输入框留空。
2. 选择 `rehearse`，记录运行编号与提交。核对[桌面与插件回归](../.github/workflows/desktop-regression.yml)及三个目标。演练版带测试后缀，应用里的版本也应保留该后缀。
3. 检查 Windows x64 的 NSIS 安装包、两种 macOS 架构的 DMG 与更新 ZIP、对应分块和清单。检查 macOS 签名、公证与票据。公证等待超时后可在相同提交、相同操作下填入原运行编号 `notary_resume_run`，复用对应已签名应用和提交记录。
4. 用候选包验证安装、升级、重启和卸载保留数据。对比设置、关于窗口和侧栏的版本，检查登录、模型选择、插件状态、会话、附件和任务绑定。复查已安装版本不会重复提示。跨代迁移测试不能替代从 0.8.7 实际升级。
5. 仅在获准预发布后选择 `build`。发布后核对 `v<VERSION>`、附件清单及校验值。GitHub 预发布、下载页和后台灰度投放是三个独立环节。保持后台草稿直到确定投放范围。

## 6. 失败与回退

- 装配失败先核对固定提交、失败的覆盖及锁补丁。不要手改生成物绕过校验。
- 某个平台失败时保留运行编号与打包日志。排查后复核三平台附件来自相同版本和源码。
- 安装后数据异常时先退出应用，保留异常副本。回退客户端并恢复升级前备份，避免让旧版直接写入已升级的会话。
- 历史附件可能仍供旧客户端或差分下载使用。清理历史版本应另行评估，与本次构建分开。
