/* ====================================================================
 * runtime：模型请求运行时
 * output-limit：pi-ai 1.9 的 clampMaxTokensToContext 按「上次上报用量 + 之后消息」估算输入；
 * DSH 交给 pi-ai 的回放历史用量恒为空（llm-pi-ai replay.ts emptyPiUsage），估算退化成
 * 全段对话按 3.5 字符/token 粗估（含回放的思考，TokensAPI 不计入输入），再留 15% 余量，
 * 长会话里输出上限被压到几百甚至 1。没有上报用量时改为发送配置的输出上限（0.7.x
 * runtime.output-limit 同样的修法），在上游 pi-ai patch 上叠加一个 hunk。
 * ==================================================================== */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { insertAfter, replaceOnce, requireOnce } from '../../pipeline/anchors.mjs'

const assets = resolve(import.meta.dirname, 'assets')

export const PI_AI_PATCH = 'patches/@earendil-works__pi-ai@1.9.0.patch'
/** 在 staging 里随 check 运行的用例（长上下文请求体里的 max tokens）。 */
export const OUTPUT_LIMIT_SPEC = 'packages/llm/llm-pi-ai/tests/tokenscowork-output-limit.spec.ts'

const MARKER = '// TokensCowork: no reported usage keeps the configured output limit (runtime.output-limit).'

/**
 * 追加到上游 pi-ai 1.9.0 patch 的 hunk（基于 1.9.0 原样的 dist/api/simple-options.js）。
 * 上游锁换了 pi-ai 版本时 patch 文件名随之改变，覆盖因目标不存在而报错，提醒复查。
 */
export const OUTPUT_LIMIT_HUNK = [
  'diff --git a/dist/api/simple-options.js b/dist/api/simple-options.js',
  'index 0000000..0000000 100644',
  '--- a/dist/api/simple-options.js',
  '+++ b/dist/api/simple-options.js',
  '@@ -13,7 +13,14 @@ const MIN_MAX_TOKENS = 1;',
  ' export function clampMaxTokensToContext(model, context, maxTokens) {',
  '     if (model.contextWindow <= 0)',
  '         return Math.max(MIN_MAX_TOKENS, maxTokens);',
  '-    const input = estimateContextTokens(context).tokens;',
  `+    ${MARKER}`,
  '+    // DSH replays history without provider usage, so the estimate is chars/3.5 over the whole conversation',
  '+    // (replayed reasoning included, which the provider does not count as input). Compaction keeps the real',
  '+    // prompt below window - maxTokens - headroom, and an overflow still maps to compaction recovery.',
  '+    const estimate = estimateContextTokens(context);',
  '+    if (estimate.lastUsageIndex === null)',
  '+        return Math.max(MIN_MAX_TOKENS, maxTokens);',
  '+    const input = estimate.tokens;',
  '     const margin = Math.max(CONTEXT_SAFETY_TOKENS, Math.ceil(input * CONTEXT_SAFETY_RATIO));',
  '     let room = model.contextWindow - input - margin;',
  '     if (room < MIN_OUTPUT_WITH_RATIO_MARGIN) {',
  '',
].join('\n')

/**
 * 在上游 pi-ai patch 末尾追加 output-limit hunk。
 * @param patch - staging 中的 patches/@earendil-works__pi-ai@1.9.0.patch。
 * @returns 叠加后的 patch；上游自己已经改了 simple-options.js 时报错（需要合并而不是追加）。
 */
export function addOutputLimitHunk(patch) {
  const text = patch.replaceAll('\r\n', '\n')
  if (text.includes('a/dist/api/simple-options.js')) {
    throw new Error('上游 pi-ai patch 已经修改 dist/api/simple-options.js，output-limit hunk 需要与之合并')
  }
  requireOnce(text, 'diff --git a/dist/api/openai-completions.js b/dist/api/openai-completions.js', 'pi-ai patch')
  return `${text.endsWith('\n') ? text : `${text}\n`}${OUTPUT_LIMIT_HUNK}`
}

/** 补上 hunk 后的 clampMaxTokensToContext 必须带标记；给安装后的 dist 做核对用。 */
export function hasOutputLimit(simpleOptions) {
  return simpleOptions.includes(MARKER) && simpleOptions.includes('if (estimate.lastUsageIndex === null)')
}

/** Host：提供 desktopRuntime.openExternal（与 0.7.x runtime.open-external 同名同口径），经 Host 已有 IPC 交主进程。 */
export function hostDesktopRuntime(source) {
  const text = insertAfter(source, "import { installOperationDiagnostics } from './operation-diagnostics.ts'\n",
    "import { provideTokensCoworkDesktopRuntime } from './tokenscowork-desktop-runtime.ts'\n", 'import')
  return insertAfter(text, '  control.quitInspection = installDesktopQuitInspection(ctx)\n',
    '  // TokensCowork: desktopRuntime.openExternal, the TokensAPI sign-in plugin\'s door to the default browser.\n'
    + '  provideTokensCoworkDesktopRuntime(ctx, send)\n', 'quit inspection')
}

/** 主进程：认领 Host 的 open-external 消息，再次核对地址后交给 shell.openExternal。 */
export function mainOpenExternalChannel(source) {
  const text = insertAfter(source, "import { DesktopUpdateDialog, type UpdateDialogOptions } from './update-dialog.ts'\n",
    "import { createTokensCoworkOpenExternalChannel } from './tokenscowork-open-external.ts'\n", 'import')
  // Prefix anchor: market.desktop-restart-main adds its own channel after textures.channel the same way.
  return replaceOnce(text, '      channels: [textures.channel',
    '      channels: [textures.channel, createTokensCoworkOpenExternalChannel(url => shell.openExternal(url))',
    'host channels')
}

/** 压缩摘要输出闸门：ACK / 拒答式短文本与空文本一样抛错，保留历史（0.7.x runtime.compaction-summary 的同一缺口）。 */
export function summaryGate(source) {
  const text = insertAfter(source, "import type { Agent } from '@deepseek-ai/dsh-agent'\n",
    "import { assertUsableSummary } from './tokenscowork-summary-gate.ts'\n", 'import')
  return insertAfter(text, "    throw new Error('summarization produced no text summary content')\n  }\n",
    '  // TokensCowork: an acknowledgement or a refusal is no checkpoint either; keep the history (runtime.compaction-summary-gate).\n'
    + "  assertUsableSummary(summary.map(block => block.text).join(''))\n",
    'empty summary check')
}

export function packagedHostOutput({ main, host }) {
  const options = insertAfter(host, 'export interface DesktopHostProcessOptions {\n',
    '  /** Forward host stdout only when the launcher owns a persistent console. */\n'
    + '  readonly forwardStdout?: boolean\n', 'host options')
  const guarded = insertAfter(main, "import { installFileActions } from './file-actions.ts'\n",
    "import { guardDesktopOutput } from './tokenscowork-desktop-output.ts'\n", 'desktop output import')
  const entry = insertAfter(guarded, "import { DesktopBackgroundNotice } from './background-notice.ts'\n",
    '\nif (app.isPackaged) {\n  guardDesktopOutput(process.stdout)\n  guardDesktopOutput(process.stderr)\n}\n',
    'desktop startup')
  return {
    guard: readFileSync(resolve(assets, 'tokenscowork-desktop-output.ts'), 'utf8'),
    main: insertAfter(entry, '    const host = new DesktopHostProcess(resources.node, resources.dsh, activeProject, {\n',
      '      forwardStdout: !app.isPackaged,\n', 'desktop host launch'),
    host: replaceOnce(options, "      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],",
      "      stdio: ['ignore', this.options.forwardStdout === false ? 'ignore' : 'pipe', 'pipe', 'ipc'],",
      'host stdout'),
  }
}

export default [
  {
    id: 'runtime.preset-compaction-limit',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: Object.fromEntries(['standard', 'chat', 'minimal', 'ptc', 'cordis']
      .map(name => [name, `packages/bundle/web-app/presets/${name}.patch.yml`])),
    apply: inputs => Object.fromEntries(Object.entries(inputs).map(([name, source]) => {
      const anchor = "                name: '@deepseek-ai/dsh-compaction-basic'\n"
      return [name, replaceOnce(source, anchor, anchor + '                config:\n                  maxTokens: 32768\n', name)]
    })),
    why: '五种会话预设独立创建摘要压缩器，宿主的输出上限不会传入。每个预设都限制摘要最多输出 32,768 个 token。',
    retireWhen: '预设压缩器继承宿主上限后，复测五种摘要请求再移除。',
  },
  {
    id: 'runtime.packaged-host-output',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'workaround',
    files: {
      main: 'apps/desktop/src/main.ts',
      host: 'apps/desktop/src/host-process.ts',
      guard: { path: 'apps/desktop/src/tokenscowork-desktop-output.ts', optional: true },
    },
    apply: packagedHostOutput,
    why: '启动器退出后，主进程写日志可能触发 EPIPE 弹窗。打包版只忽略主进程标准输出和标准错误上的断管，停止转发宿主标准输出，保留宿主错误诊断、IPC 和其他异常。',
    retireWhen: '上游能处理主进程输出断管且不再转发宿主标准输出时移除。复查时分别断开 stdout 和 stderr，重复写入日志并检查更新，确认无弹窗且其他异常仍正常报告。',
  },
  {
    id: 'runtime.output-limit',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'workaround',
    files: { patch: PI_AI_PATCH, spec: { path: OUTPUT_LIMIT_SPEC, optional: true } },
    apply: ({ patch }) => ({
      patch: addOutputLimitHunk(patch),
      spec: readFileSync(resolve(assets, 'tokenscowork-output-limit.spec.ts'), 'utf8'),
    }),
    why: 'pi-ai 1.9 仍把 max_tokens 压到「窗口 − 估算 − max(4096, 估算×15%)」；DSH 回放历史没有用量，估算是全段字符粗估（含回放思考），长会话里输出被压到几百甚至 1，「继续」永远截断。没有上报用量时发送配置的输出上限（model-manager defaultMaxTokens 32768）：rc.3 默认压缩阈值比例为 0.8，另有 65,536 tokens 余量，按会话配置或模型信息预留输出空间；单步越界时上游按 context overflow 走压缩恢复。改 patch 后 pnpm 锁里的 patch 哈希随之变化，由 product-lock.patch 带上。',
    retireWhen: 'DSH 的 pi-ai 适配器把真实用量交给 pi-ai，或 pi-ai 不再以纯字符估算压低输出上限，且 tokenscowork-output-limit 用例在去掉本覆盖后仍得到配置上限时删除。',
  },
  {
    id: 'runtime.open-external',
    phase: 'prepare',
    upstream: ['harness', 'plugin:tokens-login'],
    kind: 'customization',
    files: {
      runtime: { path: 'apps/desktop-host/src/tokenscowork-desktop-runtime.ts', optional: true },
      channel: { path: 'apps/desktop/src/tokenscowork-open-external.ts', optional: true },
      spec: { path: 'apps/desktop/tests/tokenscowork-open-external.spec.ts', optional: true },
      index: 'apps/desktop-host/src/index.ts',
      main: 'apps/desktop/src/main.ts',
    },
    apply: ({ index, main }) => ({
      runtime: readFileSync(resolve(assets, 'tokenscowork-desktop-runtime.ts'), 'utf8'),
      channel: readFileSync(resolve(assets, 'tokenscowork-open-external.ts'), 'utf8'),
      spec: readFileSync(resolve(assets, 'tokenscowork-open-external.spec.ts'), 'utf8'),
      index: hostDesktopRuntime(index),
      main: mainOpenExternalChannel(main),
    }),
    why: '登录页可「账户登录」（默认浏览器，支持密码 / Google / 钱包 / 通行密钥）：内置登录插件只认 desktopRuntime.openExternal，官方 0.2.3 宿主没有这个服务，插件只能给出「当前版本不支持浏览器登录」（D2）。Host 只放行 HTTPS 与回环 HTTP，主进程再核对一次后交给 shell.openExternal。',
    retireWhen: '上游提供插件可用的外部打开服务，或登录改为服务端设备授权流程后删除。',
  },
  {
    id: 'runtime.compaction-summary-gate',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'workaround',
    files: {
      gate: { path: 'packages/compaction/compaction-basic/src/tokenscowork-summary-gate.ts', optional: true },
      spec: { path: 'packages/compaction/compaction-basic/tests/tokenscowork-summary-gate.spec.ts', optional: true },
      summarizer: 'packages/compaction/compaction-basic/src/summarizer.ts',
    },
    apply: ({ summarizer }) => ({
      gate: readFileSync(resolve(assets, 'tokenscowork-summary-gate.ts'), 'utf8'),
      spec: readFileSync(resolve(assets, 'tokenscowork-summary-gate.spec.ts'), 'utf8'),
      summarizer: summaryGate(summarizer),
    }),
    why: '真实压缩曾返回「好的」/「无法完成」之类 ACK、拒答短文本，被当成摘要替换掉整段历史（0.7.x runtime.compaction-summary）。0.2.3 只拒截断、出错、空文本；这里在同一处再拒 ACK / 拒答式短文本（≤400 字），保留历史、稍后再压，仍走复用 prompt cache 的原调用（E7）。',
    retireWhen: '上游 summarizeWithLlm 自己拒绝 ACK / 拒答式摘要后删除。',
  },
]
