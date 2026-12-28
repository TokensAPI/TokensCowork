/* ====================================================================
 * session：永久删除会话与切换时的侧栏引用生命周期
 * - 功能代码在产品 bundle（@tokenscowork/desktop-product 的 lib/）：宿主私有路由
 *   POST /tokens/session/delete + 会话右键菜单「删除」与确认框，不改上游源码；
 * - 官方 WorkspaceRegistry.deleteSession 负责删除。产品在停止事件中释放保留的 AgentHandle。
 * ==================================================================== */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { insertAfter, insertBefore, replaceOnce, requireOnce } from '../../pipeline/anchors.mjs'
import { PRODUCT_PACKAGES } from '../../pipeline/paths.mjs'

const assets = resolve(import.meta.dirname, 'assets')
const agentRegistry = 'packages/core/agent/src/index.ts'
export const SESSION_DELETE_SPEC = 'packages/session/session-persistence-jsonl/tests/tokenscowork-session-delete.spec.ts'
export const BUNDLE_LIB = ['index.js', 'session-delete.js', 'client.js']

const bundleDir = product => `${PRODUCT_PACKAGES}/${product.officialBase.productBundle.directory}`

const MARKER = '// TokensCowork (session.agent-handles)'

/**
 * AgentRegistry 记下 create / resume / createFromData 返回的 handle，并加 tokensReleaseAgent(id)：
 * 用 handle.dispose() 按上游自己的顺序拆掉（停循环、等退出、注销、移出会话库、拆作用域，写句柄随之关闭）。
 * @param source - packages/core/agent/src/index.ts。
 * @returns 加工后的源码。
 */
export function retainAgentHandles(source) {
  requireOnce(source, 'export interface AgentHandle {', 'AgentHandle')
  let text = insertAfter(source, '  private store = new Map<SessionId, AgentEntry>()\n',
    `  ${MARKER}: handles create / resume / createFromData returned, so a deleted Session can be released.\n`
    + '  private readonly tokensHandles = new Map<SessionId, AgentHandle>()\n',
    'AgentRegistry store')
  // 0.4 funnels all three entry points through AgentFactory.start. Preserve synchronous throws.
  text = replaceOnce(text, '    return Reflect.apply(target.start, receiver, [ownerCtx, request])\n',
    '    return Reflect.apply(target.start, receiver, [ownerCtx, request]).then(handle => this.tokensTrack(handle))\n',
    'AgentFactory.start')
  return insertBefore(text, '  /**\n   * Look up a live agent.\n',
    `  ${MARKER}: keep the newest handle per Session; drop handles whose Agent already left.\n`
    + '  private tokensTrack(handle: AgentHandle): AgentHandle {\n'
    + '    for (const [id, held] of this.tokensHandles) {\n'
    + '      if (this.store.get(id)?.agent !== held.agent) this.tokensHandles.delete(id)\n'
    + '    }\n'
    + '    this.tokensHandles.set(handle.agent.id, handle)\n'
    + '    return handle\n'
    + '  }\n\n'
    + '  /**\n'
    + `   * ${MARKER.slice(3)}: dispose one live Agent through the handle its owner received — stop the loop, await its\n`
    + '   * exit, unregister, remove the Session from the store and unwind its scope (closing its write handle).\n'
    + '   * @param id - the Session whose Agent is released.\n'
    + '   * @returns `released`; `absent` when no Agent is live; `unowned` when the live Agent has no retained handle.\n'
    + '   */\n'
    + "  async tokensReleaseAgent(id: SessionId): Promise<'released' | 'absent' | 'unowned'> {\n"
    + '    const live = this.store.get(id)?.agent\n'
    + '    const held = this.tokensHandles.get(id)\n'
    + '    this.tokensHandles.delete(id)\n'
    + "    if (held === undefined || held.agent !== live) return live === undefined ? 'absent' : 'unowned'\n"
    + '    await held.dispose()\n'
    + "    return 'released'\n"
    + '  }\n\n',
    'AgentRegistry get')
}

/** 产品 bundle 清单：带宿主入口与浏览器入口（与内置 TokensAPI 插件相同的 lazy-CJS 客户端协议）。 */
export function bundleWithSessionDelete(manifest) {
  return {
    ...manifest,
    description: 'TokensCowork product layer on the official DeepSeek Harness desktop: disables DeepSeek services by patch and adds permanent Session deletion.',
    type: 'module',
    exports: { '.': './lib/index.js', './client': './lib/client.js', './package.json': './package.json' },
    files: [...new Set([...manifest.files ?? [], 'lib'])],
    dsh: { ...manifest.dsh, client: { inject: [], platform: 'web' } },
  }
}

export const SESSION_DELETE_ROW = `
# Permanent Session deletion: Host route /tokens/session/delete and the Session
# menu's Delete row (lib/index.js, lib/client.js).
- insert:
    - id: tokenscowork-session-delete
      name: '@tokenscowork/desktop-product'
      config: {}
`

export function patchWithSessionDelete(patch) {
  if (patch.includes('id: tokenscowork-session-delete')) throw new Error('产品 bundle patch 已含 tokenscowork-session-delete 行')
  return `${patch.trimEnd()}\n${SESSION_DELETE_ROW}`
}

export function handleSidebarRelease(source) {
  return replaceOnce(source,
    "    void this.reference.ready.catch((error: unknown) => { console.error('Sidebar Session opening failed:', error) })",
    `    void this.reference.ready.catch((error: unknown) => {
      // release() rejects pending readiness when this view retires before opening.
      if (this.disposed && error instanceof Error && error.message === \`Session reference "\${this.sessionId}" is released\`) return
      console.error('Sidebar Session opening failed:', error)
    })`, 'SidebarSessionView.ready')
}

export default [
  {
    id: 'session.sidebar-reference',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'workaround',
    files: {
      view: 'packages/client/ui-sidebar-right/src/client/session-view.ts',
      spec: { path: 'packages/client/ui-sidebar-right/tests/tokenscowork-sidebar.client.spec.ts', optional: true },
    },
    apply: ({ view }) => ({
      view: handleSidebarRelease(view),
      spec: readFileSync(resolve(assets, 'tokenscowork-sidebar.client.spec.ts'), 'utf8'),
    }),
    why: '快速切换或删除会话会释放仍在打开的侧栏引用，只忽略当前视图主动释放引起的取消。',
    retireWhen: '上游区分主动释放和打开失败后移除。',
  },
  {
    id: 'session.agent-handles',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'workaround',
    files: { registry: agentRegistry },
    apply: ({ registry }) => ({ registry: retainAgentHandles(registry) }),
    why: '官方停止事件取消运行中的回答，已打开会话仍需通过 AgentHandle.dispose 释放写锁。',
    retireWhen: '上游自行释放打开过的会话句柄后移除。',
  },
  {
    id: 'session.delete-bundle',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: ({ product }) => ({
      manifest: { path: `${bundleDir(product)}/package.json`, json: true },
      navigation: 'packages/client/ui-workspace/src/client/navigation.ts',
      patch: `${bundleDir(product)}/cordis.patch.yml`,
      ...Object.fromEntries(BUNDLE_LIB.map(file => [file, { path: `${bundleDir(product)}/lib/${file}`, optional: true }])),
      searchSpec: { path: 'packages/session-search/session-search-sqlite/tests/tokenscowork-partial.spec.ts', optional: true },
      spec: { path: SESSION_DELETE_SPEC, optional: true },
    }),
    apply: ({ manifest, patch, navigation }) => ({
      navigation: insertBefore(navigation, '  private clearMain(): void {', [
        '  /** Clear only the selection actually deleted, after the Host confirms success. */',
        '  tokensClearDeleted(ids: readonly SessionId[]): void {',
        '    const current = this.mainReference?.sessionId',
        '    if (current !== undefined && ids.includes(current)) this.clearMain()',
        '  }', '', '',
      ].join('\n'), 'UiWorkspaceService.clearMain'),
      manifest: bundleWithSessionDelete(manifest),
      patch: patchWithSessionDelete(patch),
      ...Object.fromEntries(BUNDLE_LIB.map(file => [file, readFileSync(resolve(assets, 'lib', file), 'utf8')])),
      searchSpec: readFileSync(resolve(assets, 'tokenscowork-partial.spec.ts'), 'utf8'),
      spec: readFileSync(resolve(assets, 'tokenscowork-session-delete.spec.ts'), 'utf8'),
    }),
    why: '保留本机所有者的右键确认入口，通过官方工作区删除会话树。成功后再清空已删除的选中会话。',
    retireWhen: '上游提供完整的本机删除界面后移除。',
  },
]
