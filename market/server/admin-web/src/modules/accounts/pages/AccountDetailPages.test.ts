import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { h } from 'vue'
import { createMemoryHistory, RouterView, type Router } from 'vue-router'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { notify } from '@/core/feedback'
import { createConsoleRouter } from '@/router'
import { restore, state, type Session } from '@/core/session'
import { fakeMarket, settle, type Reply } from '@/core/test-support'

// 「按人看」: an organization's and a user's detail, each reading what the directories, the
// rollouts and the activity log say about it.
const PLATFORM: Session = { authenticated: true, role: 'platform', organizationId: null, organizationName: null, userId: null }
const ROLLOUTS = (kind: 'organization' | 'user') => ({
  subject: { kind, id: kind === 'user' ? 6001 : 101, name: kind === 'user' ? '测试用户甲' : '北辰研发', organization: kind === 'user' ? { id: 101, name: '北辰研发' } : null },
  notice: kind === 'user' ? 'TokensAPI 暂时不可用，查不到所属组织，只按该用户自己的名单计算。' : null,
  app: { lists: [{ version: '0.8.0', status: 'rolling', percent: 20, kind: 'early', via: 'organization' }], version: { certain: '0.8.0', possible: '0.8.0' } },
  plugins: [
    { pluginId: 'media-gen', displayName: '媒体生成', baseline: '0.3.0', latest: '0.3.2', lists: [], version: { certain: '0.3.0', possible: '0.3.1' } },
    { pluginId: 'connect', displayName: '连接中心', baseline: '2.6.1', latest: '2.7.0', lists: [{ version: '2.7.0', status: 'draft', percent: 0, kind: 'hold', via: 'user' }], version: { certain: '2.6.1', possible: '2.6.1' } },
  ],
})
const AUDIT = [
  { action: 'grants.updated', target: 'org:101', actor: { kind: 'root', id: 'token' }, details: { pluginCount: 1, added: 1, removed: 0 }, createdAt: 3 },
  { action: 'organization.updated', target: '102', actor: { kind: 'root', id: 'token' }, details: { enabled: true }, createdAt: 2 },
  { action: 'grants.updated', target: 'user:6001', actor: { kind: 'root', id: 'token' }, details: { pluginCount: 2, added: 2, removed: 0 }, createdAt: 1 },
]

function market(override: (path: string, init: RequestInit) => Reply | undefined = () => undefined) {
  return fakeMarket((path, init) => {
    const answer = override(path, init)
    if (answer) return answer
    if (path === '/api/v1/organizations/101/rollouts') return { body: ROLLOUTS('organization') }
    if (path === '/api/v1/users/6001/rollouts') return { body: ROLLOUTS('user') }
    if (path === '/api/v1/organizations/101') return { body: { id: 101, name: '北辰研发', enabled: true } }
    if (path === '/api/v1/organizations/101/plugins')
      return { body: { items: [{ id: 'media-gen', displayName: '媒体生成', package: '@example/media-gen', source: 'organization', switchable: true, enabled: true, visible: true, members: [] }] } }
    if (path === '/api/v1/users/6001/plugins')
      return { body: { id: 6001, name: '测试用户甲', registered: true, organization: { id: 101, name: '北辰研发', registered: true, enabled: true }, items: [{ id: 'media-gen', sources: [{ kind: 'organization', id: 101, name: '北辰研发' }] }] } }
    if (path === '/api/v1/audit') return { body: { items: AUDIT } }
    if (path === '/api/v1/organizations') return { body: { items: [{ id: 101, name: '北辰研发', enabled: true }, { id: 102, name: '南山', enabled: true }], syncReady: true } }
    if (path === '/api/v1/users') return { body: { items: [{ id: 6001, name: '测试用户甲', plugins: [] }], searchReady: true } }
    if (path === '/api/v1/keys') return { body: { items: [], displayReady: true } }
    if (path === '/api/v1/plugins?view=index') return { body: { items: [{ id: 'media-gen', displayName: '媒体生成', package: '@example/media-gen', state: 'published', visibility: 'restricted', category: 'optional' }] } }
    return { body: { ok: true } }
  })
}

let wrapper: VueWrapper | undefined
let router: Router
async function open(address: string) {
  router = createConsoleRouter(createMemoryHistory())
  await router.push(address)
  wrapper = mount({ render: () => [h(RouterView), h(ConfirmDialog)] }, { global: { plugins: [router] }, attachTo: document.body })
  await settle()
  return wrapper
}
// The rows of the table in one section of the page.
const rowsOf = (page: VueWrapper, label: string) =>
  page.find(`section[aria-label="${label}"]`).findAll('.el-table__body tbody tr').map((row) => row.findAll('td').map((cell) => cell.text()))

beforeEach(() => {
  notify()
  state.session = PLATFORM
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  state.session = null
  vi.unstubAllGlobals()
})

describe('an organization detail', () => {
  it('shows what its members can use, the rollout lists it is on with what each gives it, and the changes made to it', async () => {
    market()
    const page = await open('/organizations/101')
    expect(page.find('.page-title').text()).toBe('北辰研发 (#101)')
    expect(rowsOf(page, '能用的插件').map((row) => row.slice(0, 3))).toEqual([['媒体生成@example/media-gen', '组织授权', '全员可见']])
    expect(rowsOf(page, '灰度发布')).toEqual([
      ['桌面应用应用按每台安装分桶，所以是范围', '0.8.0发布中先发（经所属组织）', '0.8.0'],
      ['媒体生成基线 0.3.0', '不在任何名单里（按比例或全量）', '0.3.0；按比例最多 0.3.1'],
      ['连接中心基线 2.6.1', '2.7.0草稿暂缓（点名本人）', '2.6.1'],
    ])
    // A version links to where it is set up.
    expect(page.find('section[aria-label="灰度发布"] .rollout-entry a').attributes('href')).toBe('/app-releases/0.8.0')
    expect(rowsOf(page, '最近的操作记录').map((row) => row[0])).toEqual(['配置插件授权北辰研发 (#101)'])
  })

  it('is the platform administrator only: an organization administrator asking for it lands on its own organization', async () => {
    market((path) => (path === '/api/v1/session' ? { body: { authenticated: true, role: 'organization', organizationId: 101, organizationName: '北辰研发', userId: '5001' } } : undefined))
    state.session = null
    await restore()
    const page = await open('/organizations/101')
    await settle()
    expect(router.currentRoute.value.fullPath).toBe('/organizations')
    expect(page.find('.page-title').text()).toBe('我的组织')
  })
})

describe('when the plugin list cannot be read', () => {
  for (const address of ['/organizations/101', '/users/6001']) {
    it(`${address} says so and keeps 授权插件 off until 重试 reads it`, async () => {
      let fail = true
      market((path) => (path === '/api/v1/plugins?view=index' && fail ? { status: 503, body: { error: '市场暂时不可用' } } : undefined))
      const page = await open(address)
      expect(page.find('.plugin-index-error').text()).toContain('插件列表读取失败：市场暂时不可用')
      expect(page.find('.page-primary').attributes('disabled')).toBeDefined()
      fail = false
      await page.find('.plugin-index-error button').trigger('click')
      await settle()
      expect(page.find('.plugin-index-error').exists()).toBe(false)
      expect(page.find('.page-primary').attributes('disabled')).toBeUndefined()
    })
  }
})

describe('a user detail', () => {
  it('shows what they hold and where from, their rollout lists, the notice, and the changes made to them', async () => {
    market()
    const page = await open('/users/6001')
    expect(page.find('.page-title').text()).toBe('测试用户甲 (#6001)')
    expect(page.find('.page-header a[href="/organizations/101"]').text()).toBe('北辰研发 (#101)')
    expect(page.find('section[aria-labelledby="user-holdings-title"]').text()).toContain('媒体生成组织：北辰研发')
    expect(page.find('section[aria-label="灰度发布"] .alert-warning').text()).toBe('TokensAPI 暂时不可用，查不到所属组织，只按该用户自己的名单计算。')
    expect(rowsOf(page, '灰度发布').map((row) => row[2])).toEqual(['0.8.0', '0.3.0；按比例最多 0.3.1', '2.6.1'])
    expect(rowsOf(page, '最近的操作记录').map((row) => row[0])).toEqual(['配置插件授权测试用户甲 (#6001)'])
    expect(page.find('.page-primary').text()).toBe('授权插件')
  })
})
