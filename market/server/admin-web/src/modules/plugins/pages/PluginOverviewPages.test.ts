import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { h } from 'vue'
import { createMemoryHistory, RouterView } from 'vue-router'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { notify, toast } from '@/core/feedback'
import { createConsoleRouter } from '@/router'
import { state } from '@/core/session'
import { dialogOf, fakeMarket, isOpen, settle, type Reply } from '@/core/test-support'

// 插件 → 版本发布 / 授权 / 更新说明: three ways into data the plugin list and the directories also
// change, through the same dialogs.
const PLUGINS = [
  { id: 'media-gen', displayName: '媒体生成', package: '@example/media-gen', state: 'published', category: 'optional', visibility: 'restricted', version: '0.3.0', revision: 7,
    access: { organizations: [101], keys: ['f'.repeat(64)], users: [6001] } },
  { id: 'open-tool', displayName: '公开工具', package: '@example/open', state: 'published', category: 'optional', visibility: 'public', version: '1.0.0', revision: 2,
    access: { organizations: [], keys: [], users: [] } },
]
const SUMMARY = { days: 7, items: [
  { pluginId: 'media-gen', displayName: '媒体生成', package: '@example/media-gen', baseline: '0.3.0', enabledAt: 1, offered: 5, versions: [
    { version: '0.3.2', status: 'draft', percent: 0, note: '', early: { organizations: 1, users: 0 }, hold: { organizations: 0, users: 0 }, offered: 0, updatedAt: 2 },
    { version: '0.3.1', status: 'rolling', percent: 20, note: '先给研发', early: { organizations: 1, users: 2 }, hold: { organizations: 0, users: 1 }, offered: 3, updatedAt: 1 },
  ] },
  { pluginId: 'open-tool', displayName: '公开工具', package: '@example/open', baseline: '1.0.0', enabledAt: 1, offered: 0, versions: [] },
] }
const NOTES = { pluginId: 'media-gen', source: 'tokenscowork', package: '@example/media-gen', versionsAvailable: true, items: [
  { version: '0.3.1', publishedAt: '2026-11-02T00:00:00Z', auto: { zh: '- 新增导出', en: null }, admin: { zh: null, en: null }, extractedAt: 1, updatedAt: null },
  { version: '0.3.0', publishedAt: '2026-10-01T00:00:00Z', auto: { zh: null, en: null }, admin: { zh: '后台写的', en: 'Written here' }, extractedAt: 1, updatedAt: 1 },
] }

function market(override: (path: string, init: RequestInit) => Reply | undefined = () => undefined) {
  return fakeMarket((path, init) => {
    const answer = override(path, init)
    if (answer) return answer
    if (path === '/api/v1/plugin-releases') return { body: SUMMARY }
    if (path === '/api/v1/plugins') return { body: { items: PLUGINS } }
    if (path === '/api/v1/plugins?view=index') return { body: { items: PLUGINS } }
    if (path === '/api/v1/organizations') return { body: { items: [{ id: 101, name: '北辰研发', enabled: true }, { id: 102, name: '南山', enabled: true }], syncReady: true } }
    if (path === '/api/v1/users') return { body: { items: [{ id: 6001, name: '测试用户甲', plugins: ['media-gen'] }], searchReady: true } }
    if (path === '/api/v1/keys') return { body: { items: [{ fingerprint: 'f'.repeat(64), label: '客户 Key', apiKey: null, plugins: ['media-gen'] }], displayReady: true } }
    if (path === '/api/v1/plugins/media-gen/notes') return { body: NOTES }
    if (path === '/api/v1/organizations/102/grants') return { body: { plugins: [] } }
    return { body: { ok: true } }
  })
}

let wrapper: VueWrapper | undefined
async function open(address: string) {
  const router = createConsoleRouter(createMemoryHistory())
  await router.push(address)
  wrapper = mount({ render: () => [h(RouterView), h(ConfirmDialog)] }, { global: { plugins: [router] }, attachTo: document.body })
  await settle()
  return { page: wrapper, router }
}
const cells = (page: VueWrapper) => page.findAll('.el-table__body tbody tr').map((row) => row.findAll('td').map((cell) => cell.text()))

beforeEach(() => {
  notify()
  state.session = { authenticated: true, role: 'platform', organizationId: null, organizationName: null, userId: null, environment: {} }
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  state.session = null
  vi.unstubAllGlobals()
})

describe('插件 → 版本发布', () => {
  it('lists every set-up version under its plugin, and a plugin with none says so', async () => {
    market()
    const { page } = await open('/plugin-releases')
    expect(cells(page).map((row) => row.slice(0, 6))).toEqual([
      ['媒体生成基线 0.3.0 及更早算全量', '0.3.2', '草稿', '还没有人能收到', '0%', '0'],
      ['', '0.3.1', '发布中', '先发：1 个组织、2 个用户 · 其余 20% · 暂缓：1 个用户备注：先给研发', '20%', '3'],
      ['公开工具基线 1.0.0 及更早算全量', '—', '', '基线之后还没有设置过的版本；新版本发布后先是草稿，在插件的版本发布里设置。', '', ''],
    ])
  })

  it('a row opens that version where it is set up', async () => {
    market()
    const { page, router } = await open('/plugin-releases')
    const push = vi.spyOn(router, 'push')
    await page.findAll('.el-table__body tbody tr')[1]!.trigger('click')
    expect(push).toHaveBeenCalledWith('/plugins/media-gen/releases/0.3.1')
  })
})

describe('插件 → 授权', () => {
  it('reads the same grants per plugin and per organization, user and Key', async () => {
    market()
    const { page } = await open('/plugin-grants')
    expect(page.findAll('.el-tabs__item').map((tab) => tab.text())).toEqual(['按插件 (1)', '按组织 (2)', '按用户 (1)', '按 Key (1)'])
    const visibleRows = () => page.findAll('section').filter((section) => section.isVisible()).flatMap((section) =>
      section.findAll('.el-table__body tbody tr').map((row) => row.findAll('td').slice(0, 4).map((cell) => cell.text())))
    expect(visibleRows()).toEqual([['媒体生成已上架', '北辰研发 (#101)', '测试用户甲 (#6001)', '客户 Key']])
    await page.findAll('.el-tabs__item')[1]!.trigger('click')
    await settle()
    expect(visibleRows().map((row) => row.slice(0, 2))).toEqual([['北辰研发 #101', '媒体生成'], ['南山 #102', '—']])
  })

  it('changes go through the plugin\'s 访问范围 and the subject\'s 授权插件 dialogs', async () => {
    const { calls } = market()
    const { page } = await open('/plugin-grants')
    await page.find('[aria-label="媒体生成 访问范围"]').trigger('click')
    await settle()
    expect(isOpen(dialogOf(page, 'plugin'))).toBe(true)
    await dialogOf(page, 'plugin').find('form').trigger('submit')
    await settle()
    expect(calls.filter((call) => call.method === 'PUT').map((call) => call.path)).toEqual(['/api/v1/plugins/media-gen/access'])
    await page.findAll('.el-tabs__item')[1]!.trigger('click')
    await page.find('[aria-label="南山 授权插件"]').trigger('click')
    await settle()
    expect(dialogOf(page, 'grants').find('.modal-title').text()).toBe('南山 (#102)')
    await dialogOf(page, 'grants').find('form').trigger('submit')
    await settle()
    expect(calls.filter((call) => call.method === 'PUT').at(-1)).toEqual({ method: 'PUT', path: '/api/v1/organizations/102/grants', body: { plugins: [] } })
    expect(toast.message).toBe('南山 (#102) 的插件授权已保存。')
  })
})

describe('插件 → 更新说明', () => {
  it('lists the chosen plugin\'s versions with where each language comes from, and edits one version', async () => {
    const { calls } = market((path, init) => (path === '/api/v1/plugins/media-gen/notes/0.3.0' && init.method === 'PUT'
      ? { body: { ...NOTES.items[1], admin: { zh: '改过', en: 'Written here' } } } : undefined))
    const { page } = await open('/plugin-notes?plugin=media-gen')
    expect(cells(page).map((row) => row.slice(0, 5))).toEqual([
      ['v0.3.1最新', '2026-11-02', '自动内容', '无说明', '新增导出'],
      ['v0.3.0', '2026-10-01', '后台填写', '后台填写', '后台写的'],
    ])
    await page.find('[aria-label="v0.3.0 编辑更新说明"]').trigger('click')
    await settle()
    const dialog = dialogOf(page, 'notes')
    expect(isOpen(dialog)).toBe(true)
    await dialog.find('#notes-zh').setValue('改过')
    const reads = () => calls.filter((call) => call.path === '/api/v1/plugins/media-gen/notes').length
    const before = reads()
    await dialog.find('form').trigger('submit')
    await settle()
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([{ method: 'PUT', path: '/api/v1/plugins/media-gen/notes/0.3.0', body: { zh: '改过', en: 'Written here' } }])
    // The list is read again after the save.
    expect(reads()).toBe(before + 1)
  })
})
