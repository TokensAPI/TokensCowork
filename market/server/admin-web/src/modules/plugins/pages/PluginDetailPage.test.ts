import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { h } from 'vue'
import { createMemoryHistory, RouterView, type Router } from 'vue-router'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { notify, toast } from '@/core/feedback'
import { createConsoleRouter } from '@/router'
import { state } from '@/core/session'
import { dialogOf, fakeMarket, isOpen, settle, type Reply } from '@/core/test-support'

// One plugin from every angle: its tabs, each reading what the plugin list, the overviews and the
// directories read, and changing it through the same dialogs.
const PLUGIN = { id: 'media-gen', displayName: '媒体生成', package: '@example/media-gen', state: 'published', category: 'optional', visibility: 'restricted',
  version: '0.3.0', npm: true, registry: 'tokenscowork', revision: 7, summary: '生成图片和视频', repository: 'https://github.com/example/media-gen', icon: null,
  access: { organizations: [101, 103], keys: ['f'.repeat(64)], users: [6001] } }

function market(override: (path: string, init: RequestInit) => Reply | undefined = () => undefined) {
  return fakeMarket((path, init) => {
    const answer = override(path, init)
    if (answer) return answer
    if (path === '/api/v1/plugins/media-gen') return { body: PLUGIN }
    if (path === '/api/v1/organizations') return { body: { items: [{ id: 101, name: '北辰研发', enabled: true }, { id: 103, name: '停用组织', enabled: false }], syncReady: true } }
    if (path === '/api/v1/users') return { body: { items: [{ id: 6001, name: '测试用户甲', plugins: ['media-gen'] }], searchReady: true } }
    if (path === '/api/v1/keys') return { body: { items: [{ fingerprint: 'f'.repeat(64), label: '客户 Key', apiKey: null, plugins: ['media-gen'] }], displayReady: true } }
    if (path === '/api/v1/plugins/media-gen/notes') return { body: { pluginId: 'media-gen', source: 'tokenscowork', package: PLUGIN.package, versionsAvailable: true, items: [
      { version: '0.3.0', publishedAt: '2026-10-01T00:00:00Z', auto: { zh: '- 首个版本', en: null }, admin: { zh: null, en: null }, extractedAt: 1, updatedAt: null }] } }
    if (path === '/api/v1/plugins?view=index') return { body: { items: [PLUGIN] } }
    if (path === '/api/v1/plugins/media-gen/docs') return { body: { items: [{ id: 1, title: '快速开始', body: '# 快速开始', position: 0, updatedAt: 1 }] } }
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

describe('a plugin\'s detail', () => {
  it('opens on 概览 with its facts, and each tab has its own address', async () => {
    market()
    const page = await open('/plugins/media-gen')
    expect(page.find('.page-title').text()).toBe('媒体生成')
    expect(page.findAll('.el-tabs__item').map((tab) => tab.text())).toEqual(['概览', '授权', '版本发布', '更新说明', '文档'])
    expect(page.find('.plugin-facts').text()).toContain('生成图片和视频')
    await page.findAll('.el-tabs__item')[3]!.trigger('click')
    await settle()
    expect(router.currentRoute.value.fullPath).toBe('/plugins/media-gen/notes')
    expect(page.findAll('.el-table__body tbody tr').map((row) => row.find('td').text())).toEqual(['v0.3.0最新'])
    await page.findAll('.el-tabs__item')[4]!.trigger('click')
    await settle()
    expect(router.currentRoute.value.fullPath).toBe('/plugins/media-gen/docs')
    expect(page.find('.el-table__body tbody tr').text()).toContain('快速开始')
    // The docs tab is this plugin's: no picker of its own.
    expect(page.find('#docs-plugin').exists()).toBe(false)
  })

  it('授权 names who may use it, and changes it in the plugin list\'s 访问范围 dialog', async () => {
    const { calls } = market()
    const page = await open('/plugins/media-gen/grants')
    expect(page.findAll('.grant-names li').map((item) => item.text())).toEqual(['北辰研发 (#101)', '停用组织 (#103)已停用', '测试用户甲 (#6001)', '客户 Key'])
    await page.find('[aria-label="媒体生成 访问范围"]').trigger('click')
    await settle()
    expect(isOpen(dialogOf(page, 'plugin'))).toBe(true)
    await dialogOf(page, 'plugin').find('form').trigger('submit')
    await settle()
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([{ method: 'PUT', path: '/api/v1/plugins/media-gen/access',
      body: { visibility: 'restricted', organizations: [101, 103], keys: ['f'.repeat(64)], users: [6001], revision: 7 } }])
    expect(toast.message).toBe('媒体生成 的访问范围已保存。')
  })

  it('an unknown tab is 概览, and an old 版本发布 address opens the 版本发布 tab', async () => {
    market((path) => (path === '/api/v1/plugins/media-gen/releases'
      ? { body: { pluginId: 'media-gen', package: PLUGIN.package, eligible: true, enabled: false, baseline: null, enabledAt: null, latest: '0.3.0', versionsAvailable: true, items: [], offers: { days: 7, total: 0, versions: [] } } }
      : undefined))
    let page = await open('/plugins/media-gen/whatever')
    expect(page.find('.el-tabs__item.is-active').text()).toBe('概览')
    page.unmount()
    page = await open('/plugins/media-gen/releases')
    expect(page.find('.el-tabs__item.is-active').text()).toBe('版本发布')
    expect(page.find('section[aria-labelledby="rollout-switch-title"]').exists()).toBe(true)
  })
})
