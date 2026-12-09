/* ====================================================================
 * runtime：模型请求运行时
 * output-limit：pi-ai 1.8 的 clampMaxTokensToContext 按「上次上报用量 + 之后消息」估算输入；
 * DSH 交给 pi-ai 的回放历史用量恒为空（llm-pi-ai replay.ts emptyPiUsage），估算退化成
 * 全段对话按 3.5 字符/token 粗估（含回放的思考，TokensAPI 不计入输入），再留 15% 余量，
 * 长会话里输出上限被压到几百甚至 1。没有上报用量时改为发送配置的输出上限（0.7.x
 * runtime.output-limit 同样的修法），在上游 pi-ai patch 上叠加一个 hunk。
 * ==================================================================== */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { requireOnce } from '../../pipeline/anchors.mjs'

const assets = resolve(import.meta.dirname, 'assets')

export const PI_AI_PATCH = 'patches/@earendil-works__pi-ai@1.8.0.patch'
/** 在 staging 里随 check 运行的用例（长上下文请求体里的 max tokens）。 */
export const OUTPUT_LIMIT_SPEC = 'packages/llm/llm-pi-ai/tests/tokenscowork-output-limit.spec.ts'

const MARKER = '// TokensCowork: no reported usage keeps the configured output limit (runtime.output-limit).'

/**
 * 追加到上游 pi-ai 1.8.0 patch 的 hunk（基于 1.8.0 原样的 dist/api/simple-options.js）。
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
 * @param patch - staging 中的 patches/@earendil-works__pi-ai@1.8.0.patch。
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

export default [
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
    why: 'pi-ai 1.8 仍把 max_tokens 压到「窗口 − 估算 − max(4096, 估算×15%)」；DSH 回放历史没有用量，估算是全段字符粗估（含回放思考），长会话里输出被压到几百甚至 1，「继续」永远截断（0.7.x T0095 同一问题）。没有上报用量时发送配置的输出上限（model-manager defaultMaxTokens 32768）：0.2.3 压缩阈值 = min(窗口×0.8, 窗口 − 逐模型声明的 maxTokens（路由级 defaultMaxTokens 不算，未声明为 0）− headroom 65536)，真实输入始终比窗口低至少 65536，容得下发送的 32768；单步越界时上游按 context overflow 走压缩恢复。改 patch 后 pnpm 锁里的 patch 哈希随之变化，由 product-lock.patch 带上。',
    retireWhen: 'DSH 的 pi-ai 适配器把真实用量交给 pi-ai，或 pi-ai 不再以纯字符估算压低输出上限，且 tokenscowork-output-limit 用例在去掉本覆盖后仍得到配置上限时删除。',
  },
]
