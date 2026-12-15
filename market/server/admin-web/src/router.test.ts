import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

import type { Router } from 'vue-router'
import { hashFromRoute, legacyHashHistory, routeFromHash } from '@/core/history'
import { createConsoleRouter } from '@/router'
import { restore, state } from '@/core/session'
import { allowedViews } from '@/modules'
import AppSidebar from '@/components/AppSidebar.vue'
import { fakeMarket, settle } from '@/core/test-support'

// Which page an address opens is the router's business; the pages themselves are tested on their
// own, so here each is a blank stand-in (loading the real ones would only spend time).
const blank = { default: { render: () => null } }
vi.mock('@/modules/plugins/pages/PluginsPage.vue', () => blank)
vi.mock('@/modules/plugins/pages/PluginReleasesOverviewPage.vue', () => blank)
vi.mock('@/modules/plugins/pages/PluginGrantsPage.vue', () => blank)
vi.mock('@/modules/plugins/pages/PluginNotesPage.vue', () => blank)
vi.mock('@/modules/plugins/pages/PluginDetailPage.vue', () => blank)
vi.mock('@/modules/plugins/pages/DocsPage.vue', () => blank)
vi.mock('@/modules/app/pages/AppReleasesPage.vue', () => blank)
vi.mock('@/modules/app/pages/SessionLogsPage.vue', () => blank)
vi.mock('@/modules/accounts/pages/OrganizationsPage.vue', () => blank)
vi.mock('@/modules/accounts/pages/UsersPage.vue', () => blank)
vi.mock('@/modules/accounts/pages/OrganizationDetailPage.vue', () => blank)
vi.mock('@/modules/accounts/pages/UserDetailPage.vue', () => blank)
vi.mock('@/modules/accounts/pages/KeysPage.vue', () => blank)
vi.mock('@/modules/models/pages/ModelPolicyPage.vue', () => blank)
vi.mock('@/modules/system/pages/ActivityPage.vue', () => blank)

const PLATFORM = { authenticated: true, role: 'platform', organizationId: null, organizationName: null, userId: null, environment: { name: 'production' } }
const ORGANIZATION = { authenticated: true, role: 'organization', organizationId: 101, organizationName: '测试组织', userId: '5001' }

let router: Router | undefined
function start(hash: string) {
  history.replaceState(null, '', `/admin/${hash}`)
  router = createConsoleRouter(legacyHashHistory())
  // What installing it in the app does: the first navigation, to the address the page opened at.
  void router.push(router.options.history.location)
  return router
}
async function signIn(session: object) {
  fakeMarket((path) => (path === '/api/v1/session' ? { body: session } : { body: { items: [], displayReady: true } }))
  await restore()
  await settle()
}

beforeEach(() => {
  state.session = null
  state.pending = true
})
afterEach(() => {
  router?.options.history.destroy()
  router = undefined
  vi.unstubAllGlobals()
})

describe('addresses', () => {
  it('are written as at /admin/: #keys, not #/keys', () => {
    expect([routeFromHash('#keys'), routeFromHash('#/keys'), routeFromHash(''), routeFromHash('#session-logs/abc/4')]).toEqual(['/keys', '/keys', '/', '/session-logs/abc/4'])
    history.replaceState(null, '', '/admin/')
    expect([hashFromRoute('/keys'), hashFromRoute('/')]).toEqual(['#keys', '/admin/'])
  })

  it('an old-console address opens the same page, and a push writes the old form', async () => {
    const router = start('#keys')
    await signIn(PLATFORM)
    await router.isReady()
    expect(router.currentRoute.value.name).toBe('keys')
    expect(router.resolve({ name: 'users' }).href).toBe('#users')
    await router.push({ name: 'plugins' })
    expect(location.hash).toBe('#plugins')
  })
})

describe('who sees which page', () => {
  it('the platform administrator sees every page and lands on the first one drawn here', async () => {
    const router = start('')
    await signIn(PLATFORM)
    expect(allowedViews.value).toEqual(['plugins', 'plugin-releases', 'plugin-grants', 'plugin-notes', 'docs', 'app-releases', 'session-logs', 'organizations', 'users', 'keys', 'model-policy', 'activity'])
    await router.isReady()
    expect(router.currentRoute.value.name).toBe('plugins')
    expect(location.hash).toBe('#plugins')
  })

  it('an organization administrator sees only its own organization (and the API reference), even when asking for another page', async () => {
    const router = start('#keys')
    await signIn(ORGANIZATION)
    await router.isReady()
    await settle()
    expect(allowedViews.value).toEqual(['organizations'])
    expect(router.currentRoute.value.name).toBe('organizations')
    const sidebar = mount(AppSidebar, { global: { plugins: [router] } })
    await settle()
    // Its one page, named for it, with no count; and the API reference, a link out of the console.
    expect(sidebar.findAll('#sidebar-menu .nav-link').map((link) => [link.text(), link.attributes('href')])).toEqual([['我的组织', '#organizations'], ['API 文档', '/admin/api-docs.html']])
    expect(sidebar.findAll('.nav-group-title').map((title) => title.text())).toEqual(['组织与用户', '系统'])
    sidebar.unmount()
  })

  it('the sidebar groups every page by module, at its old address, the directories with their counts', async () => {
    const router = start('#keys')
    await signIn(PLATFORM)
    await router.isReady()
    const sidebar = mount(AppSidebar, { global: { plugins: [router] } })
    await settle()
    expect(sidebar.findAll('.nav-group-title').map((title) => title.text())).toEqual(['插件', '应用', '组织与用户', '模型', '系统'])
    const links = sidebar.findAll('#sidebar-menu .nav-link').map((link) => [link.text(), link.attributes('href'), link.classes('active')])
    expect(links).toEqual([
      ['插件列表—', '#plugins', false],
      ['版本发布', '#plugin-releases', false],
      ['授权', '#plugin-grants', false],
      ['更新说明', '#plugin-notes', false],
      ['使用文档', '#docs', false],
      ['版本发布', '#app-releases', false],
      ['会话日志', '#session-logs', false],
      ['组织—', '#organizations', false],
      ['用户—', '#users', false],
      ['Key—', '#keys', true],
      ['模型管理', '#model-policy', false],
      ['操作记录', '#activity', false],
      ['API 文档', '/admin/api-docs.html', false],
    ])
    sidebar.unmount()
  })
})
