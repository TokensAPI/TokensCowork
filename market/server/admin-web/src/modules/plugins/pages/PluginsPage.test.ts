import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, RouterLinkStub, type VueWrapper } from '@vue/test-utils'
import { h } from 'vue'
import PluginsPage from '@/modules/plugins/pages/PluginsPage.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { notify, toast } from '@/core/feedback'
import { state } from '@/core/session'
import { ElOption, ElSelect } from '@/core/ui'
import { answer, dialogOf, fakeMarket, isOpen, pickerOptions, settle, type Reply } from '@/core/test-support'

const COUNTS = { all: 3, builtin: 1, market: 2, published: 1, draft: 1, archived: 0, deleted: 0 }
const PLUGINS = [
  { id: 'core', displayName: '内置组件', package: '@example/core', state: 'builtin', category: 'builtin', visibility: 'public', version: '0.1.0', productVersion: '0.7.19', revision: 1 },
  { id: 'media-gen', displayName: '媒体生成', package: '@example/media-gen', state: 'published', category: 'optional', visibility: 'restricted', version: '0.3.0', npm: true, npmLatestVersion: '0.3.1', revision: 7, access: { organizations: [101, 103], keys: ['f'.repeat(64)], users: [] } },
  { id: 'draft-tool', displayName: '草稿工具', package: '@example/draft', state: 'draft', category: 'optional', visibility: 'public', version: '1.0.0', npm: false, revision: 2, access: { organizations: [], keys: [], users: [] } },
]
const ORGS = [{ id: 101, name: '测试组织', enabled: true }, { id: 103, name: '停用组织', enabled: false }]

let wrapper: VueWrapper | undefined
function market(override: (path: string, init: RequestInit) => Reply | undefined = () => undefined) {
  return fakeMarket((path, init) => {
    const answer = override(path, init)
    if (answer) return answer
    if (path.startsWith('/api/v1/plugins?')) return { body: { items: PLUGINS, total: 3, counts: COUNTS, page: 1, pageSize: 20 } }
    if (path === '/api/v1/organizations') return { body: { items: ORGS, syncReady: true } }
    if (path === '/api/v1/keys') return { body: { items: [{ fingerprint: 'f'.repeat(64), label: '客户 Key', apiKey: null, plugins: [] }], displayReady: true } }
    if (path === '/api/v1/users') return { body: { items: [], searchReady: true } }
    if (path.startsWith('/api/v1/organizations/lookup?')) return { body: { items: ORGS, total: 2, page: 1, pageSize: 20 } }
    return { body: { ok: true } }
  })
}
async function mountPage() {
  wrapper = mount({ render: () => [h(PluginsPage), h(ConfirmDialog)] }, { attachTo: document.body, global: { stubs: { RouterLink: RouterLinkStub } } })
  await settle()
  return wrapper
}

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

describe('the plugin page', () => {
  it('shows the tabs with their counts and each plugin\'s version, state and scope', async () => {
    market()
    const page = await mountPage()
    expect(page.findAll('.el-tabs__item').map((tab) => tab.text())).toEqual(['全部3', '已上架1', '草稿1', '已下架0', '回收站0'])
    const rows = page.findAll('tbody tr').map((row) => row.findAll('td').slice(1, 4).map((cell) => cell.text()))
    expect(rows).toEqual([
      ['v0.1.0产品 0.7.19 内置', '内置', '所有人随应用安装，不可卸载'],
      ['v0.3.1自动跟随 npm latest', '已上架', '受限2 个组织 · 1 个 Key · 0 个用户1 个组织已停用'],
      ['v1.0.0固定版本', '草稿', '公开上架后所有人可见'],
    ])
    expect(page.findAll('tbody tr')[0]!.text()).toContain('由产品清单管理')
    // A market plugin's name opens its own page; a built-in component has none.
    expect(page.findAllComponents(RouterLinkStub).map((link) => [link.text(), link.props('to')])).toEqual([['媒体生成', '/plugins/media-gen'], ['草稿工具', '/plugins/draft-tool']])
  })

  it('a tab asks the server for that stage, from page 1', async () => {
    const { calls } = market()
    const page = await mountPage()
    await page.findAll('.el-tabs__item')[2]!.trigger('click')
    await settle()
    expect(calls.at(-1)?.path).toBe('/api/v1/plugins?stage=draft&page=1&pageSize=20')
  })

  it('saves the access scope against the plugin\'s revision, and asks before dropping unsaved changes', async () => {
    const { calls } = market()
    const page = await mountPage()
    await page.find('[aria-label="媒体生成 访问范围"]').trigger('click')
    await settle()
    const dialog = dialogOf(page, 'plugin')
    expect(isOpen(dialog)).toBe(true)
    expect(dialog.find('.access-summary').text()).toBe('受限 · 2 个组织 · 1 个 Key · 0 个用户')
    // The tabs count what is chosen; the chosen organizations are chips, and marked in the results.
    expect(dialog.findAll('.picker-tabs .el-tabs__item').map((tab) => tab.text())).toEqual(['组织2', 'Key1', '用户0'])
    expect(dialog.findAll('.picker-chip').map((chip) => chip.text())).toEqual(['测试组织 #101×', '停用组织 #103×'])
    expect(pickerOptions(dialog)).toEqual(['✓ 测试组织 #101 已选', '✓ 停用组织 #103 已停用 已选'])
    await dialog.find('[aria-label="移除 测试组织 #101"]').trigger('click')
    expect(dialog.find('.access-summary').text()).toBe('受限 · 1 个组织 · 1 个 Key · 0 个用户')
    // Closing with a change asks first; keeping on editing leaves the dialog open.
    await dialog.find('.btn-close').trigger('click')
    await settle()
    expect(dialogOf(page, 'confirm').find('.confirm-title').text()).toBe('放弃未保存的修改？')
    await answer(page, false)
    expect(isOpen(dialog)).toBe(true)
    await dialog.find('form').trigger('submit')
    await settle()
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([
      { method: 'PUT', path: '/api/v1/plugins/media-gen/access', body: { visibility: 'restricted', organizations: [103], keys: ['f'.repeat(64)], users: [], revision: 7 } },
    ])
    expect(toast.message).toBe('媒体生成 的访问范围已保存。')
  })

  it('purging needs the plugin\'s id typed out, and publishing a public plugin needs its box ticked', async () => {
    const { calls } = market()
    const page = await mountPage()
    await page.find('[aria-label="草稿工具 上架"]').trigger('click')
    await settle()
    const dialog = dialogOf(page, 'lifecycle')
    expect(dialog.find('.modal-title').text()).toBe('上架插件 · 草稿工具')
    expect(dialog.find('.lifecycle-text').text()).toBe('此插件将对所有人公开。若仅给指定组织使用，请先取消并配置访问范围。')
    // Not until the box is ticked.
    expect(dialog.find('.dialog-submit').attributes('disabled')).toBeDefined()
    await dialog.find('input[type="checkbox"]').setValue(true)
    expect(dialog.find('.dialog-submit').attributes('disabled')).toBeUndefined()
    await dialog.find('form').trigger('submit')
    await settle()
    expect(calls.filter((call) => call.method === 'POST')).toEqual([{ method: 'POST', path: '/api/v1/plugins/draft-tool/publish', body: { revision: 2, confirmPublic: true } }])
    expect(toast.message).toBe('上架插件成功。')
  })

  it('reads an npm package into a new plugin and keeps the id it suggested', async () => {
    const { calls } = market((path) =>
      path.startsWith('/api/v1/npm-package?')
        ? { body: { package: '@example/new', suggestedId: 'example-new', version: '1.2.0', displayName: '新插件', summary: '简介', repository: 'https://github.com/example/new', license: 'MIT', readmeSummary: 'README 里的简介' } }
        : undefined)
    const page = await mountPage()
    await page.find('.page-header .page-primary').trigger('click')
    await settle()
    const dialog = dialogOf(page, 'catalog')
    await dialog.find('#catalog-package').setValue('https://www.npmjs.com/package/@example/new')
    await dialog.find('.catalog-read-button').trigger('click')
    await settle()
    expect((dialog.find('#catalog-id').element as HTMLInputElement).value).toBe('example-new')
    expect((dialog.find('#catalog-name').element as HTMLInputElement).value).toBe('新插件')
    expect(dialog.find('output[role="alert"]').text()).toBe('已读取，可核对资料后保存草稿。npm 许可证：MIT。上架前仍须完成完整生产依赖许可证检查。下方提供 README 简介建议，可点击采用。')
    await dialog.find('.catalog-adopt').trigger('click')
    expect((dialog.find('#catalog-summary').element as HTMLTextAreaElement).value).toBe('README 里的简介')
    // An id typed by hand is kept on the next read; nothing is saved until 保存插件.
    await dialog.find('#catalog-id').setValue('my-own-id')
    await dialog.find('.catalog-read-button').trigger('click')
    await settle()
    expect((dialog.find('#catalog-id').element as HTMLInputElement).value).toBe('my-own-id')
    expect(calls.some((call) => call.method === 'POST' || call.method === 'PATCH')).toBe(false)
  })

  it("shows each version's notes from its package beside the console's own, and saves one version", async () => {
    const note = (version: string, auto: { zh: string | null; en: string | null }, extractedAt: number | null, admin = { zh: null as string | null, en: null as string | null }) =>
      ({ version, publishedAt: '2026-11-20T08:00:00.000Z', auto, admin, extractedAt, updatedAt: null })
    const latest = note('0.3.1', { zh: '- 支持批量导出', en: '- Bulk export' }, 1)
    const older = note('0.3.0', { zh: null, en: null }, null)
    const { calls } = market((path, init) => {
      if (path === '/api/v1/plugins/media-gen/notes') return { body: { pluginId: 'media-gen', source: 'npm', package: '@example/media-gen', versionsAvailable: true, items: [latest, older] } }
      if (path === '/api/v1/plugins/media-gen/notes/0.3.0' && init.method === 'GET') return { body: { ...older, extractedAt: 2, auto: { zh: null, en: '- First release' } } }
      if (path === '/api/v1/plugins/media-gen/notes/0.3.0') {
        const sent = JSON.parse(String(init.body))
        return { body: { ...older, extractedAt: 2, auto: { zh: null, en: '- First release' }, admin: sent, updatedAt: 3 } }
      }
      return undefined
    })
    const page = await mountPage()
    await page.find('[aria-label="媒体生成 更新说明"]').trigger('click')
    await settle()
    const dialog = dialogOf(page, 'notes')
    expect(isOpen(dialog)).toBe(true)
    const picker = () => page.findAllComponents(ElSelect).find((select) => select.props('id') === 'notes-version')!
    const versions = () => picker().findAllComponents(ElOption).map((option) => option.props('label'))
    expect(versions()).toEqual(['v0.3.1 · 2026-11-20 · 最新 · 来自更新记录', 'v0.3.0 · 2026-11-20 · 未读取'])
    expect(dialog.findAll('.notes-auto').map((box) => box.text())).toEqual(['- 支持批量导出', '- Bulk export'])
    expect(dialog.findAll('.notes-pane .badge').map((badge) => badge.text())).toEqual(['应用显示：自动内容', '应用显示：自动内容'])
    // Nothing typed yet: nothing to save.
    expect(dialog.find('button[type="submit"]').attributes('disabled')).toBeDefined()

    // An older version is read from its package when it is opened.
    picker().vm.$emit('update:modelValue', '0.3.0')
    await settle()
    expect(calls.filter((call) => call.path === '/api/v1/plugins/media-gen/notes/0.3.0').map((call) => call.method)).toEqual(['GET'])
    expect(dialog.findAll('.notes-auto').map((box) => box.text())).toEqual(['安装包里没有这一版的更新记录。', '- First release'])
    await dialog.find('#notes-zh').setValue('  首个版本  ')
    expect(dialog.findAll('.notes-pane .badge').map((badge) => badge.text())).toEqual(['应用显示：后台填写', '应用显示：自动内容'])
    await dialog.find('form').trigger('submit')
    await settle()
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([{ method: 'PUT', path: '/api/v1/plugins/media-gen/notes/0.3.0', body: { zh: '首个版本', en: null } }])
    expect(toast.message).toBe('媒体生成 v0.3.0 的更新说明已保存。')
    // The dialog stays open on the saved version, which is now listed as filled in.
    expect(isOpen(dialog)).toBe(true)
    expect(versions()[1]).toBe('v0.3.0 · 2026-11-20 · 后台已填写')
    expect(dialog.find('button[type="submit"]').attributes('disabled')).toBeDefined()
  })
})
