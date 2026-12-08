import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import UsersPage from '@/modules/accounts/pages/UsersPage.vue'
import OrganizationsPage from '@/modules/accounts/pages/OrganizationsPage.vue'
import ActivityPage from '@/modules/system/pages/ActivityPage.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { notify, toast } from '@/core/feedback'
import { state, type Session } from '@/core/session'
import { shell } from '@/core/shell'
import { answer, deferred, dialogOf, fakeMarket, pickerOptions, searchPicker, settle, type Reply } from '@/core/test-support'

const PLATFORM: Session = { authenticated: true, role: 'platform', organizationId: null, organizationName: null, userId: null }
const TENANT: Session = { authenticated: true, role: 'organization', organizationId: 101, organizationName: '测试组织', userId: '5001' }
const PLUGINS = [{ id: 'media-gen', displayName: '媒体生成', package: '@example/media-gen', state: 'published', visibility: 'restricted', category: 'optional' }]
const ORG_PLUGINS = [
  { id: 'media-gen', displayName: '媒体生成', package: '@example/media-gen', source: 'organization', switchable: true, enabled: true, visible: true, members: [{ id: 6002, name: '乙' }] },
  { id: 'open', displayName: '公开工具', package: '@example/open', source: 'public', switchable: false, enabled: true, visible: true, members: [] },
]

let wrapper: VueWrapper | undefined
// The pages link to details; a router that knows the addresses draws those links.
const linkRouter = () => createRouter({ history: createMemoryHistory(), routes: [{ path: '/:any(.*)', component: { render: () => null } }] })
function mountPage(page: object) {
  wrapper = mount({ render: () => [h(page), h(ConfirmDialog)] }, { attachTo: document.body, global: { plugins: [linkRouter()] } })
  return wrapper
}
function market(override: (path: string, init: RequestInit) => Reply | undefined = () => undefined) {
  return fakeMarket((path, init) => {
    const answer = override(path, init)
    if (answer) return answer
    if (path === '/api/v1/users') return { body: { items: [{ id: 6002, name: '测试用户乙', plugins: ['media-gen'] }], searchReady: true } }
    if (path === '/api/v1/users/6002/plugins')
      return { body: { id: 6002, name: '测试用户乙', registered: true, organization: null, items: [{ id: 'media-gen', sources: [{ kind: 'user' }, { kind: 'organization', id: 101, name: '测试组织' }] }] } }
    if (path === '/api/v1/plugins?view=index') return { body: { items: PLUGINS } }
    if (path === '/api/v1/organizations') return { body: { items: [{ id: 101, name: '测试组织', enabled: true, granted: 1, hidden: 0 }], syncReady: false } }
    if (path === '/api/v1/organizations/101') return { body: { id: 101, name: '测试组织', enabled: true } }
    if (path === '/api/v1/organizations/101/plugins') return { body: { items: ORG_PLUGINS } }
    if (path.startsWith('/api/v1/organizations/101/members?')) return { body: { items: [{ id: 6002, name: '乙', username: 'user-b' }, { id: 6003, name: '丙', username: 'user-c' }], more: true } }
    if (path === '/api/v1/keys') return { body: { items: [{ fingerprint: 'f'.repeat(64), label: '客户 Key', apiKey: null, plugins: [] }], displayReady: true } }
    if (path === '/api/v1/audit')
      return { body: { items: [
        { action: 'grants.updated', target: `key:${'f'.repeat(64)}`, actor: { kind: 'root', id: 'token' }, details: { pluginCount: 1, added: 1, removed: 0 }, createdAt: 1 },
        { action: 'tenant.plugin.updated', target: '101:media-gen', actor: { kind: 'tenant', id: '5001', organizationId: 101 }, details: { memberCount: 0 }, createdAt: 2 },
      ] } }
    return { body: { ok: true } }
  })
}

beforeEach(() => notify())
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  state.session = null
  vi.unstubAllGlobals()
})

describe('the users page', () => {
  beforeEach(() => (state.session = PLATFORM))
  it('lists users with what they really hold and where it comes from', async () => {
    market()
    const page = mountPage(UsersPage)
    await settle()
    const cells = page.findAll('tbody tr td').slice(0, 3).map((cell) => cell.text())
    expect(cells).toEqual(['测试用户乙', '6002', '媒体生成单独授权组织：测试组织'])
    expect(page.find('.card-footer').text()).toBe('共 1 个用户。添加时可从 TokensAPI 搜索。')
  })
  it('removes a user only after saying what goes with it', async () => {
    const { calls } = market()
    const page = mountPage(UsersPage)
    await settle()
    await page.find('[aria-label="测试用户乙 (#6002) 移除"]').trigger('click')
    await settle()
    expect(dialogOf(page, 'confirm').find('.confirm-text').text()).toBe('它的 1 项插件授权一并撤掉，对该用户名下所有 Key 生效。TokensAPI 里的账号、组织授权和单独登记的 Key 不受影响。')
    await answer(page, true)
    expect(calls.filter((call) => call.method === 'DELETE').map((call) => call.path)).toEqual(['/api/v1/users/6002'])
    expect(toast.message).toBe('用户已移除。')
  })

  // 25 fictional users; each one's effective plugins answer only when the test says so. Twenty table
  // rows redrawn per answer are slow under jsdom, hence the longer timeouts.
  const MANY = Array.from({ length: 25 }, (_, i) => ({ id: 8000 + i, name: `用户 ${String(i).padStart(2, '0')}`, plugins: [] }))
  function slowMarket() {
    // Requests are held open for as long as the test needs; on a busy machine that can outlast the
    // console's 25-second request timeout, which is not under test here.
    const later = globalThis.setTimeout
    vi.stubGlobal('setTimeout', ((run: () => void, ms?: number) => (ms !== undefined && ms >= 25000 ? 0 : later(run, ms))) as typeof setTimeout)
    let pending: { id: number; asked: ReturnType<typeof deferred<Reply>> }[] = []
    const route = fakeMarket((path) => {
      if (path === '/api/v1/users') return { body: { items: MANY, searchReady: true } }
      if (path === '/api/v1/plugins?view=index') return { body: { items: PLUGINS } }
      const asked = deferred<Reply>()
      pending.push({ id: Number(path.split('/')[4]), asked })
      return asked.promise
    })
    const accessCalls = () => route.calls.filter((call) => /^\/api\/v1\/users\/\d+\/plugins$/u.test(call.path)).map((call) => Number(call.path.split('/')[4]))
    const holding = (id: number) => ({ body: { id, name: `用户 ${id}`, registered: true, organization: null, items: [{ id: 'media-gen', sources: [{ kind: 'user' }] }] } })
    /** Answers the open requests (the first `count` of them, in the order they were asked, when given). */
    async function reply(make: (id: number) => Reply = holding, count = pending.length) {
      const now = pending.slice(0, count)
      pending = pending.slice(count)
      now.forEach(({ id, asked }) => asked.resolve(make(id)))
      await settle()
    }
    return { accessCalls, reply, open: () => pending.length }
  }
  const accessCells = (page: VueWrapper) => page.findAll('tbody tr').map((row) => row.findAll('td')[2]!.text())

  it('reads what users hold only for the page on screen, a few at a time, and again when the page turns', { timeout: 180_000 }, async () => {
    const market = slowMarket()
    const page = mountPage(UsersPage)
    await settle()
    expect(market.open()).toBe(4)
    // Each answer frees a slot for the next row on the page, until the page's 20 are read.
    for (let round = 0; round < 5; round++) await market.reply()
    expect(market.accessCalls()).toEqual(MANY.slice(0, 20).map((user) => user.id))
    expect(accessCells(page).every((text) => text === '媒体生成单独授权')).toBe(true)
    await page.find('.btn-next').trigger('click')
    await settle()
    await market.reply()
    await market.reply()
    expect(market.accessCalls().slice(20)).toEqual(MANY.slice(20).map((user) => user.id))
    // Back to page 1: already read in this load, nothing is asked again.
    await page.find('.btn-prev').trigger('click')
    await settle()
    expect(market.accessCalls()).toHaveLength(25)
  })

  it('ignores answers from a load that a refresh replaced', { timeout: 180_000 }, async () => {
    const market = slowMarket()
    const page = mountPage(UsersPage)
    await settle()
    const first = market.accessCalls()
    void shell.refresh!()
    await settle()
    expect(market.accessCalls().slice(4)).toEqual(first)
    // The refreshed load's answers count; the earlier load's, arriving after them, do not.
    const stale = (id: number) => ({ body: { id, name: '旧', registered: true, organization: null, items: [] } })
    await market.reply(stale, 4)
    expect(accessCells(page).slice(0, 4)).toEqual(['正在读取…', '正在读取…', '正在读取…', '正在读取…'])
    await market.reply()
    expect(accessCells(page).slice(0, 4).every((text) => text === '媒体生成单独授权')).toBe(true)
  })

  it('says when one row could not be read, and reads only that row again on 重试', { timeout: 180_000 }, async () => {
    const market = slowMarket()
    const page = mountPage(UsersPage)
    await settle()
    await market.reply((id) => (id === 8001 ? { status: 503, body: { error: 'TokensAPI 用户搜索暂不可用' } } : { body: { id, name: '', registered: true, organization: null, items: [] } }))
    expect(accessCells(page)[1]).toContain('实际授权读取失败：TokensAPI 用户搜索暂不可用')
    await page.findAll('tbody tr')[1]!.find('.access-retry').trigger('click')
    await settle()
    expect(accessCells(page)[1]).toBe('正在读取…')
    // It is next in line once a slot frees up, ahead of the rows not yet read, and is not asked twice.
    const before = market.accessCalls().length
    await market.reply()
    expect(market.accessCalls()[before]).toBe(8001)
    expect(market.accessCalls().filter((id) => id === 8001)).toHaveLength(2)
    await market.reply()
    expect(accessCells(page)[1]).toBe('媒体生成单独授权')
  })
})

describe('the organizations page', () => {
  it('an organization administrator sees its own organization only, with no directory and no way back to one', async () => {
    state.session = TENANT
    const { calls } = market()
    const page = mountPage(OrganizationsPage)
    await settle()
    expect(page.find('.page-title').text()).toBe('我的组织')
    expect(page.find('.card-title').text()).toBe('测试组织 (#101)')
    expect(page.text()).not.toContain('返回组织名录')
    expect(page.find('.page-header .el-button').exists()).toBe(false)
    expect(calls.map((call) => call.path)).not.toContain('/api/v1/organizations')
    expect(page.findAll('tbody tr').map((row) => row.findAll('td')[2]!.text())).toEqual(['仅 1 位成员可见', '全员可见'])
  })
  it('clearing a plugin\'s members asks first, then saves an empty list', async () => {
    state.session = TENANT
    const { calls } = market()
    const page = mountPage(OrganizationsPage)
    await settle()
    await page.find('[aria-label="媒体生成 指定成员"]').trigger('click')
    await settle()
    const dialog = dialogOf(page, 'members')
    expect(dialog.find('.members-summary').text()).toBe('只有这 1 位成员可见')
    // Nothing is searched until a keyword is typed; then the chosen member is marked, and a cut-short search says so.
    expect(dialog.find('.picker-empty').text()).toBe('输入关键词搜索。')
    await searchPicker(dialog, '用户')
    expect(calls.at(-1)?.path).toBe('/api/v1/organizations/101/members?keyword=%E7%94%A8%E6%88%B7')
    expect(pickerOptions(dialog)).toEqual(['✓ 乙 #6002 user-b 已选', '丙 #6003 user-c 添加'])
    expect(dialog.find('.picker-count').text()).toBe('匹配较多，只列出前 2 个，请换更具体的关键词')
    await dialog.find('[aria-label="移除 乙 #6002"]').trigger('click')
    expect(dialog.find('.members-summary').text()).toBe('本组织全员可见')
    await dialog.find('form').trigger('submit')
    await settle()
    expect(dialogOf(page, 'confirm').find('.confirm-title').text()).toBe('清空「媒体生成」的可见成员？')
    await answer(page, true)
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([{ method: 'PUT', path: '/api/v1/organizations/101/plugins/media-gen', body: { members: [] } }])
    expect(toast.message).toBe('媒体生成 已恢复本组织全员可见。')
  })
  it('switching an organization off asks first', async () => {
    state.session = PLATFORM
    const { calls } = market()
    const page = mountPage(OrganizationsPage)
    await settle()
    await page.find('[aria-label="测试组织 编辑"]').trigger('click')
    await settle()
    const dialog = dialogOf(page, 'org-dialog')
    await dialog.find('input[type="checkbox"]').setValue(false)
    await dialog.find('form').trigger('submit')
    await settle()
    expect(dialogOf(page, 'confirm').find('.confirm-title').text()).toBe('停用组织「测试组织」？')
    await answer(page, false)
    expect(calls.some((call) => call.method === 'PUT')).toBe(false)
    await dialog.find('form').trigger('submit')
    await settle()
    await answer(page, true)
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([{ method: 'PUT', path: '/api/v1/organizations/101', body: { name: '测试组织', enabled: false } }])
  })
  it('the platform directory links each organization to its detail', async () => {
    state.session = PLATFORM
    market()
    const page = mountPage(OrganizationsPage)
    await settle()
    expect(page.find('tbody tr td').text()).toBe('测试组织')
    expect(page.find('tbody tr td a').attributes('href')).toBe('/organizations/101')
    expect(page.find('[aria-label="测试组织 查看"]').exists()).toBe(true)
    expect(page.find('.card-footer').text()).toBe('共 1 个组织。未配置 TokensAPI 组织名录，只能手动登记。')
  })
})

describe('the activity page', () => {
  it('names each change, what it was made to, its facts and who made it', async () => {
    state.session = PLATFORM
    market()
    const page = mountPage(ActivityPage)
    await settle()
    expect(page.findAll('tbody tr').map((row) => row.findAll('td').slice(0, 3).map((cell) => cell.text()))).toEqual([
      ['配置插件授权客户 Key', '共 1 个插件（新增 1，撤销 0）', '平台管理员 · 口令'],
      ['组织插件设置测试组织 (#101) · 媒体生成', '全员可见', '组织管理员 · 用户 5001 · 组织 #101'],
    ])
  })
})
