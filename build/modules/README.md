# 覆盖模块（官方底座）

每个模块的 `overlays.mjs` 是该模块全部覆盖的唯一登记处（字段：id、phase、upstream、kind、files + apply / copy / run、why、retireWhen），
由 `pipeline/overlay-engine.mjs` 在 staging 上按 `platform → product → brand → builtins → runtime → session → market → updates → plugins` 执行。
转换函数只用 `pipeline/anchors.mjs` 的锚点工具；锚点数量不对立即报 `[覆盖 id] 文件：原因`。`node build/build.mjs doctor` 体检全部覆盖。

## 当前适配与验证

0.9.0 对应 DSH 0.4.0-rc.1。先看[产品需求库](../../docs/upstream-differences.html#requirements)和[上游能力清单](../../docs/upstream-differences.html#native)，按[升级指南](../../docs/upstream-upgrade.md)核对固定源码、覆盖和插件。现行验收进度见[项目总览](../../docs/index.html#verification)。

## 历史记录 · 2026-12-10 的 113 条覆盖迁移盘点

以下保留从 0.7.x 迁移至 dsh-v0.2.3-alpha.4 时的决策依据。数量和进度仅适用于当时的基线。

| 去向 | 条数 | 内容 |
|---|---|---|
| 已删：上游已解决 / 目标不存在 / 只属于 anywhere-labs 壳 | 29 | platform 12（mac ad-hoc 签名、entitlements、primary-runtime 锁、Windows ACL 三条、fs-ext 架构、Store AppUserModelId、uv 检查、mac 单架构 / 验收 / entitlement 架构）；runtime 13（dsh / pnpm 版本 ×3、日志脱敏 ×2、restart-requestable、gui-stderr、cli smoke、resolver 用例、open-external、profile-runtime-series、rpc-scope（上游已修）、streaming-tool-arguments（pi-ai 1.8 已增量解析））；session.row-context-menu（0.2.3 自带右键菜单）；updates.profile-menu-check；branding.profile-terminal-check；market.plugin-page-hide-remote-control |
| 已由新模块承担 | 21 | product / brand / platform：品牌文案与图标、打包身份、NSIS 资源与升级、卸载保留数据、更新源、关遥测 / 账户 / 反馈 / 官方品牌（产品 bundle）、会话日志上报关闭、系统提示词身份与 harness-dev-context、setup wizard → 欢迎页关闭、插件依赖对齐 0.2.3、公证交给官方流程；version-updates 退役 ×3（官方 electron-updater 接替） |
| 已移植（源码改动） | 1 | branding.turn-status-copy → brand.turn-status-copy |
| 待产品决定 | 3 | Microsoft Store（windows-store-package / assets / manifest）：官方打包没有 appx 目标，本分支不出商店包；要继续上架需要另加打包目标 |
| 插件工作 | 49 | T0125（已完成）：市场 46 条——39 条在 `packages/dsh-market`（@tokensapi/dsh-market）源码里；桌面侧 7 条改为市场注册官方插件页「发现」标签（无自己的侧栏行）+ `market/overlays.mjs` 4 条（插件页隐藏市场自身与官方实验性市场、「添加插件」打开「发现」不再有 npm / Git / 路径安装、Host 的 desktopActions 与主进程重启通道）；T0126（插件分支 `next/dsh-0.2.3`，同一份代码兼容 DSH 0.2.1 / 0.2.3）：model-manager 自带 `defaultMaxTokens` 与 `X-Session-Id`（0.2.3 钩子 `llm-pi-ai/request-headers`，不改 dsh-llm-pi-ai 源码），`plugins.model-manager-max-tokens` 已删；登录插件侧栏账号行按宿主行距变量对齐；**待办**：loop-guard 内置时在产品 bundle 关 `repeat-tool-reminder`（0.2.3 上实测两者同时提醒，第 5 次重复出现两条提醒） |
| 仍需源码改动、尚未移植 | 10 | 见下 |

### 当时的待决项及后续处理
1. `runtime.output-limit` 已在 0.9.0 撤回。使用 DSH 固定版本的 pi-ai 补丁和剩余空间计算。随宿主运行 `tokenscowork-output-limit.spec.ts`，覆盖已知用量和缺少用量的请求。
2. `runtime.compaction-summary`：`packages/compaction/compaction-basic/src/summarizer.ts` 重写过；建议只加输出闸门（拒绝 ACK / 拒答 / 截断，保留历史），不要再改为隔离调用（会失去 prompt cache）。
3. `session.agent-handles` + `session.delete-bundle` 使用官方工作区删除接口。产品负责右键确认、本机访问校验、停止时释放保留的句柄以及成功后清除选择，存储和索引由宿主管理。
4. ~~`platform.system-proxy-bridge` + `platform.web-fetch-proxy-fallback`~~ **已移植（T0130）**：`platform.system-proxy`——Electron 主进程起 127.0.0.1 转发代理，以 `HTTP(S)_PROXY` 交给宿主，每条连接按 URL 问 Chromium 系统代理（PAC / 绕过 / 运行中切换），覆盖模型、网页、市场全部出站；用户显式代理变量优先。
5. ~~`updates.manual-check-notes`~~ **已移植（T0129）**：`modules/updates`——更新状态带 yml 的 `releaseNotes`（纯文本），手动检查与状态角标的确认框都显示；同模块让 yml 请求带 Key（账号灰度）与 `x-client-locale`、差分改单段 Range、Windows 未签名也带更新源。
6. `runtime.web-search-settings`：`packages/settings/settings/src/index.ts` 的 `LEGACY_SECTION_ENTRIES` 缺 `free-search`；只影响从 0.5 直升的用户，0.8 迁移只复制会话与凭据时可不做。
