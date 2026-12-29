# TokensCowork 上游升级检查指南

当前基线是 **TokensCowork 0.9.0 / DSH 0.4.0-rc.1**。桌面端、客户端和宿主来自同一个 `deepseek-harness` 固定提交。产品版本、基座版本和插件版本各自管理。

## 1. 核对输入

1. 比较新旧官方发布说明、代码和破坏性变化。本轮从 0.3.0-rc.3 跨到 0.4.0-rc.1，也要检查中间的 rc.4 和 rc.5。
2. 对照 `product.json` 的 `harness.tag`、`harness.commit`、`harness.runtimeVersion`、主仓库的子模块指针与实际检出。当前固定提交为 `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`。
3. 核对上游 Node.js、pnpm、Electron、平台 SDK 和原生依赖。CI 递归检出所有固定输入。
4. 升级基座或插件时同步清单与子模块指针。构建前按脚本要求记录相应提交。不要放松指针校验，也不要在子模块工作区修改源码。

```powershell
git ls-tree HEAD deepseek-harness
git -C deepseek-harness rev-parse HEAD
git submodule status --recursive
node build/build.mjs doctor
```

## 2. 先看官方能力，再决定适配

从[原生能力](upstream-differences.html#native)和[产品需求库](upstream-differences.html#requirements)逐项核对。优先使用官方机制。仅为明确产品需求或已复现的技术差异保留覆盖，依据和退役条件写在 `build/modules/*/overlays.mjs`。体检通过只说明规则能应用。

| 范围 | 当前选择 | 升级回归重点 |
| --- | --- | --- |
| 品牌与版本 | 开发版读产品清单，安装版读应用版本，宿主保持原有兼容性版本 | 设置、关于和侧栏一致，保留测试后缀，网页继续回退到客户端版本 |
| 登录与模型 | 账号登录和模型地址独立。用户主动选择优先，未选择时跟随后台 | 切换地址、凭据隔离、断网恢复、模型可见性和思考强度 |
| 长对话 | 读取模型能力，沿用官方压缩和超限处理 | 核对上下文与单次输出两个参数、摘要有效性、失败后历史完整性。模拟小窗口和真实长会话分别记录 |
| 会话与附件 | 沿用官方分批检索和工作区删除。产品负责右键确认与引用释放 | 等索引完成再查父子会话。只删除测试会话，重启后检查搜索、侧栏以及独立附件 |
| 原生功能 | 保留各主题原有入口与权限控制 | 本地语音、MCP、聊天导入、个性化界面、电脑操作与跨设备配对分别验收 |
| 日志与数据 | 区分本地会话、组织日志上传和历史补传 | 用合成记录检查末轮、重试、去重、账号隔离，核对任务绑定与升级回退 |
| 安装与更新 | 保留产品身份，接入市场更新源 | 代理、灰度资格、增量合成、完整包回退、签名及卸载保留数据 |

若官方已满足同一需求，先在独立生成目录停用该项适配，复跑原失败案例与相关回归，确认安装包行为后再退役。不要因版本变化就移除断言、关闭原生能力或新增另一套机制。

<a id="plugins"></a>
## 3. 插件验证

`product.json` 中标为 `officialBase: builtin` 的插件随产品装配。当前六个内置插件加产品配置包和市场包，共八个随包组件。市场插件单独验证，真实投放取决于后台授权和版本。

- 核对插件仓库、固定提交、包名、版本和实际入口。引用预编译包时核对哈希与完整性。
- 先用现有插件在新宿主验证。有明确兼容证据时按产品兼容规则复用，不要求所有插件随基座重新发版。若入口调用已移除的接口，交插件维护者修复并重验。
- 只在依赖或上游锁变化时运行 `node build/build.mjs refresh-lock`，审查 `build/pipeline/product-lock.patch`。后续安装使用冻结锁文件。
- 在可重新装配的环境先运行 `node build/build.mjs check`，然后按[回归工作流](../.github/workflows/desktop-regression.yml)执行以下步骤。获取独立仓库需要相应读取权限。

```powershell
node build/pipeline/plugin-gate.mjs contracts --pinned --kind builtin
node build/pipeline/plugin-gate.mjs cases --pinned --kind builtin
node build/pipeline/plugin-gate.mjs fetch
node build/pipeline/plugin-gate.mjs contracts --pinned --kind market
node build/pipeline/plugin-gate.mjs cases --pinned --kind market
```

核对 `.build/plugin-gate/` 下的结果，分别记录宿主加载、功能用例、跳过项和外部服务验收。用隔离配置验证启用、停用、升级和重启。不要清理真实配置来消除测试差异。

## 4. 更新文档与验收

- 需求维护在 `build/modules/requirements.json`，差异与验证依据维护在 `build/modules/differences-by-feature.json`。用 `node build/pipeline/upstream-differences.mjs` 生成架构页，再加 `--check` 核对。不要直接编辑生成页。
- 更新[项目总览](index.html#verification)与[本版发布说明](releases/v0.9.0.md)，区分本地用例、隔离升级、生产验证和候选包安装。记录平台、固定版本、失败与未验项，不记录密钥或真实会话内容。
- 按[构建与发布指南](manual-release.md)核对版本、运行测试和三平台演练。升级前备份数据，旧版回退要配合原始备份。正式投放单独决策。
