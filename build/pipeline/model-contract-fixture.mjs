import { readFile, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { root } from './paths.mjs'

/** 拒绝把门禁夹具适配写入源码子模块或临时目录之外。 */
function assertInside(parent, target) {
  const path = relative(parent, target)
  if (!path || path === '..' || path.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(path)) {
    throw new Error(`model-contract-fixture: target must be inside ${parent}`)
  }
}

/**
 * 为门禁临时克隆补齐 rc.3 的真实 SessionData 服务。只改测试夹具，不改断言或插件。
 * stage 仅供读取宿主能力；返回是否修改了临时克隆，重复执行不重复加工。
 */
export async function prepareModelFixture(directory, stage) {
  const gateRoot = await realpath(join(root, '.build', 'plugin-gate'))
  const checkout = await realpath(directory)
  assertInside(gateRoot, checkout)
  const manifest = JSON.parse(await readFile(join(checkout, 'package.json'), 'utf8'))
  if (manifest.name !== '@tokens/dsh-model-manager') {
    throw new Error('model-contract-fixture: expected @tokens/dsh-model-manager')
  }

  const data = await import(pathToFileURL(resolve(stage, 'packages/core/session-data/lib/index.js')).href)
  // rc.3 将 State Map 移入 SessionDataService；数组数据在构造时绑定服务。
  if (data.ReadonlyArraySessionData.length < 2) return false
  if (data.ReadonlyArraySessionData.length !== 2 || typeof data.SessionDataService !== 'function') {
    throw new Error('model-contract-fixture: unknown SessionData constructor contract')
  }
  const file = await realpath(join(checkout, 'scripts', 'verify-adapter-pricing.mjs'))
  assertInside(checkout, file)
  const source = await readFile(file, 'utf8')
  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  let patched = source.replaceAll('\r\n', '\n')
  const edits = [
    ['async function sessionKit(load) {', 'async function sessionKit(load, ctx) {'],
    [
      "    if (typeof session.Session?.create === 'function') {\n        return {",
      "    if (typeof session.Session?.create === 'function') {\n        await ctx.plugin(session.default);\n        return {",
    ],
    [
      "    const { ArraySessionData } = await load('@deepseek-ai/dsh-session-data');\n    return {",
      [
        "    const { ArraySessionData } = await load('@deepseek-ai/dsh-session-data');",
        '    // TokensCowork gate fixture: keep session state and projections on the same real Context.',
        '    const { default: PersistedSessionDataService } =',
        "        await load('@deepseek-ai/dsh-session-data-persisted');",
        '    await ctx.plugin(PersistedSessionDataService);',
        '    await ctx.plugin(store.default);',
        '    return {',
      ].join('\n'),
    ],
    ['new ArraySessionData(log)', 'new ArraySessionData(log, ctx.sessionData)'],
    [
      '    const { createSession, canonicalHeader } = await sessionKit(load);',
      '    const ctx = new Context();\n    const { createSession, canonicalHeader } = await sessionKit(load, ctx);',
    ],
    [
      '    const { SessionStore, createSession } = await sessionKit(load);',
      '    const ctx = new Context();\n    const { createSession } = await sessionKit(load, ctx);',
    ],
    [
      "    const { default: TokenMeter } = await load('@deepseek-ai/dsh-token-meter');\n    const ctx = new Context();\n    new Registry(ctx);",
      "    const { default: TokenMeter } = await load('@deepseek-ai/dsh-token-meter');\n    new Registry(ctx);",
    ],
    [
      "    const { BasicCompactionEngine } = await load('@deepseek-ai/dsh-compaction-basic');\n    const ctx = new Context();\n    new Registry(ctx);\n    new SessionStore(ctx);",
      "    const { BasicCompactionEngine } = await load('@deepseek-ai/dsh-compaction-basic');\n    new Registry(ctx);",
    ],
  ]
  // 所有锚点先校验，再一次写回；夹具漂移时失败，避免部分适配伪装成通过。
  for (const [before, after] of edits) {
    const count = patched.split(before).length - 1
    if (count === 0 && patched.split(after).length === 2) continue
    if (count !== 1) throw new Error(`model-contract-fixture: fixture anchor changed: ${before.split('\n')[0]}`)
    patched = patched.replace(before, after)
  }
  patched = patched.replaceAll('\n', newline)
  if (patched === source) return false
  await writeFile(file, patched)
  return true
}
