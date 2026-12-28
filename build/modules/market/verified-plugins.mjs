import { readFileSync } from 'node:fs'
import { insertAfter, replaceOnce } from '../../pipeline/anchors.mjs'

const policy = JSON.parse(readFileSync(new URL('../../pipeline/plugin-gate.json', import.meta.url), 'utf8'))

// Apply at the shared app-boot boundary. Never write grants into a user's profile.
// A new base must be tested against the pinned plugins before shipping its policy.
export function verifiedPlugins(source, product, config = policy) {
  const { verifiedHost, market } = config
  if (verifiedHost.commit !== product.harness.commit || verifiedHost.version !== product.harness.runtimeVersion) {
    throw new Error('DSH pin changed. Revalidate plugin-gate.json verifiedHost with contracts and cases.')
  }
  const records = {}
  for (const entry of market.filter(item => item.verified)) {
    const { version, requirements } = entry.verified
    if (!version || !Object.keys(requirements).length || !/^[a-f0-9]{40}$/u.test(entry.commit)) {
      throw new Error('Invalid verified plugin: ' + entry.id)
    }
    records[entry.package + '@' + version] = requirements
  }
  return insertAfter(source, '  const key = `${name}@${version}`\n',
`  // TokensCowork: only accept the exact unmet declaration exercised by the desktop gate.
  const verified: Record<string, Record<string, string>> = ${JSON.stringify(records)}
  const expected = Object.hasOwn(verified, key) ? verified[key] : undefined
  if (runtimeVersion === ${JSON.stringify(verifiedHost.version)} && expected
    && Object.keys(expected).length === Object.keys(requirements).length
    && Object.entries(requirements).every(([field, range]) => expected[field] === range)) return undefined
`, 'verified market plugins')
}

// DSH 0.3 exposed both names for the same decorated Session read. Preserve the
// old request and response types, resource resolver and cancellation. Grant no
// additional actions to remote viewers.
export const verifiedMarket = {
  id: 'market.verified-plugins',
  phase: 'prepare',
  kind: 'compatibility',
  upstream: ['harness', 'product'],
  // Other runtimes retain the upstream rules and their own Session endpoints.
  when: ({ product }) => product.harness.runtimeVersion === policy.verifiedHost.version,
  files: {
    compatibility: 'packages/boot/app-boot/src/plugin-compatibility.ts',
    controller: 'packages/api/session-controller/src/index.ts',
    classification: 'packages/experimental/liveshare/src/endpoint-classification.ts',
    access: 'packages/api/session-controller/tests/remote-access.host.spec.ts',
  },
  apply({ compatibility, controller, classification, access }, { product }) {
    const events = `  @Remote
  events(request: SessionPageRequest, signal: AbortSignal): Promise<SessionEventsPage> {
    return this.historyController.events(request, signal)
  }
`
    return {
      compatibility: verifiedPlugins(compatibility, product),
      controller: insertAfter(controller, events, `
  /** Legacy TokensCowork connector history read, with the same Session resource and cursor. */
  @Remote('page')
  page(request: SessionPageRequest, signal: AbortSignal): Promise<SessionEventsPage> {
    return this.historyController.events(request, signal)
  }
`, 'session/page compatibility'),
      classification: replaceOnce(classification, "  'session/events':", "  'session/page': 'owner-only', // legacy desktop connector only\n  'session/events':"),
      access: replaceOnce(replaceOnce(replaceOnce(access,
        "it.each(['events', 'follow'])", "it.each(['events', 'page', 'follow'])"),
      "actions: ['session/events', 'session/follow']", "actions: ['session/events', 'session/page', 'session/follow']"),
      "if (method === 'events') return", "if (method === 'events' || method === 'page') return"),
    }
  },
  why: '市场和启动共用按宿主、包版本与原声明核验的兼容记录。连接中心仍调用旧分页名，转到官方历史读取逻辑，保留会话权限校验。',
  retireWhen: '随插件原生支持新版逐条撤下记录。连接中心改用 session/events 后移除旧分页入口和对应测试。',
}
