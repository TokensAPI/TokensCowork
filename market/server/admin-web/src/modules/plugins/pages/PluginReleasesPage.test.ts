import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { h } from 'vue'
import { RouterView, type Router } from 'vue-router'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import ToastMessage from '@/components/ToastMessage.vue'
import { notify, toast } from '@/core/feedback'
import { legacyHashHistory } from '@/core/history'
import { createConsoleRouter } from '@/router'
import { state } from '@/core/session'
import { answer as reply, dialogOf as findDialog, fakeMarket, isOpen, settle } from '@/core/test-support'
import type { PluginRelease, PluginReleaseList } from '@/modules/plugins/pluginReleases'

const ORGS = [{ id: 101, name: '北辰研发', enabled: true }]
const release = (fields: Partial<PluginRelease>): PluginRelease => ({
  version: '1.3.0', status: 'draft', percent: 0, note: '', early: [], hold: [], earlyUsers: [], holdUsers: [], offered: 0,
  publishedAt: '2026-11-28T00:00:00Z', createdAt: null, updatedAt: null, ...fields,
})
const listOf = (fields: Partial<PluginReleaseList>): PluginReleaseList => ({
  pluginId: 'report', package: '@example/report', eligible: true, enabled: true, baseline: '1.2.0', enabledAt: 1, latest: '1.3.0', versionsAvailable: true,
  items: [], offers: { days: 7, total: 20, versions: [{ version: '1.3.0', count: 4 }, { version: '1.2.0', count: 16 }] }, ...fields,
})
const NOTE = { version: '1.3.0', publishedAt: null, auto: { zh: '- 支持批量导出', en: '- Bulk export' }, admin: { zh: '- 新增批量导出', en: null } }

function market(list: PluginReleaseList) {
  return fakeMarket((path, init) => {
    const method = init.method ?? 'GET'
    if (path === '/api/v1/plugins/report' && method === 'GET') return { body: { id: 'report', displayName: '报告', package: '@example/report', npm: true } }
    if (path === '/api/v1/plugins/report/releases' && method === 'GET') return { body: list }
    if (path === '/api/v1/plugins/report/notes/1.3.0') return { body: NOTE }
    if (path === '/api/v1/organizations') return { body: { items: ORGS, syncReady: true } }
    if (path === '/api/v1/users') return { body: { items: [], searchReady: true } }
    return { body: { ok: true, enabled: true, baseline: '1.2.0' } }
  })
}

let wrapper: VueWrapper | undefined
let router: Router
async function start(hash: string) {
  history.replaceState(null, '', `/admin/${hash}`)
  router = createConsoleRouter(legacyHashHistory())
  wrapper = mount({ render: () => [h(RouterView), h(ConfirmDialog), h(ToastMessage)] }, { global: { plugins: [router] }, attachTo: document.body })
  await router.isReady()
  await settle()
  return wrapper
}
const byText = (page: VueWrapper, selector: string, text: string) => page.findAll(selector).find((node) => node.text() === text)!
const dialogOf = (page: VueWrapper, id: string): DOMWrapper<Element> => findDialog(page, id)
const confirmDialog = (page: VueWrapper) => dialogOf(page, 'confirm')
const answer = (page: VueWrapper, value: 'ok' | '') => reply(page, value === 'ok')
const writes = (calls: { method: string; path: string; body: unknown }[]) => calls.filter((call) => call.method !== 'GET')

beforeEach(() => {
  notify()
  state.session = { role: 'platform', csrfToken: 't' } as never
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  state.session = null
  vi.unstubAllGlobals()
})

describe('a plugin\'s 版本发布', () => {
  it('turns the switch on only after a confirmation that says what changes', async () => {
    const { calls } = market(listOf({ enabled: false, baseline: null, enabledAt: null, items: [] }))
    const page = await start('#plugins/report/releases')
    expect(page.find('.page-title').text()).toBe('报告')
    expect(page.find('section[aria-labelledby="rollout-switch-title"]').text()).toContain('已关闭')
    await byText(page, 'button', '打开灰度发布').trigger('click')
    await settle()
    expect(confirmDialog(page).find('.confirm-title').text()).toBe('为「报告」打开灰度发布？')
    expect(confirmDialog(page).text()).toContain('最新版 1.3.0及更早的版本都算全量')
    await answer(page, '')
    expect(writes(calls)).toEqual([])
    await byText(page, 'button', '打开灰度发布').trigger('click')
    await settle()
    await answer(page, 'ok')
    expect(writes(calls)).toEqual([{ method: 'PUT', path: '/api/v1/plugins/report/releases', body: { enabled: true } }])
  })

  it('cannot be turned on for a plugin outside the private Registry', async () => {
    market(listOf({ enabled: false, eligible: false, baseline: null, items: [] }))
    const page = await start('#plugins/report/releases')
    expect((byText(page, 'button', '打开灰度发布').element as HTMLButtonElement).disabled).toBe(true)
    expect(page.text()).toContain('不能灰度发布')
  })

  it('lists the versions above the baseline, then the baseline as full, with 已提供 and no 已升级', async () => {
    market(listOf({ items: [release({})] }))
    const page = await start('#plugins/report/releases')
    const rows = page.findAll('tbody tr').map((row) => row.findAll('td').slice(0, 3).map((cell) => cell.text().replace(/\s+/gu, ' ')))
    expect(rows).toEqual([['1.3.02026-11-28', '草稿还没有人能收到', '0'], ['1.2.0 及更早', '全量打开灰度发布时已发布，所有人可得', '16']])
    expect(page.text()).toContain('不显示「已升级」')
    await page.find('tr.release-row').trigger('click')
    await settle()
    expect(router.currentRoute.value.path).toBe('/plugins/report/releases/1.3.0')
  })

  it('warns before turning the switch off when versions are not yet everyone\'s', async () => {
    const { calls } = market(listOf({ items: [release({ status: 'rolling', percent: 10 })] }))
    const page = await start('#plugins/report/releases')
    await byText(page, 'button', '关闭灰度发布').trigger('click')
    await settle()
    expect(confirmDialog(page).text()).toContain('1 个版本会立刻对所有人可见')
    await answer(page, 'ok')
    expect(writes(calls)).toEqual([{ method: 'PUT', path: '/api/v1/plugins/report/releases', body: { enabled: false } }])
  })
})

describe('one plugin version', () => {
  it('reuses the rollout cards and shows the plugin\'s notes in both languages', async () => {
    market(listOf({ items: [release({ early: [101] })] }))
    const page = await start('#plugins/report/releases/1.3.0')
    expect(page.find('#release-state-title').text()).toBe('现在：草稿')
    expect(page.findAll('.scope-title').slice(0, 3).map((node) => node.text())).toEqual(['先发', '其余的人：按比例', '暂缓'])
    expect(page.find('.scope-rest').text()).toContain('按最近 7 天的 20 个账号估算')
    expect(page.find('section[aria-labelledby="release-progress-title"]').text()).toContain('已提供')
    expect(page.find('section[aria-labelledby="release-progress-title"]').text()).not.toContain('已升级 ')
    const info = page.find('section[aria-labelledby="release-info-title"]')
    expect(info.text()).toContain('新增批量导出')
    expect(info.text()).toContain('Bulk export')
    expect(page.text()).toContain('还没有设置过。')
  })

  it('confirms starting to offer a version, listing who receives it', async () => {
    const { calls } = market(listOf({ items: [release({ early: [101] })] }))
    const page = await start('#plugins/report/releases/1.3.0')
    await byText(page, 'button', '开始发布').trigger('click')
    await settle()
    expect(confirmDialog(page).find('.confirm-title').text()).toBe('开始发布 1.3.0？')
    expect(confirmDialog(page).findAll('li').map((item) => item.text())).toEqual(['先发：北辰研发 (#101)', '其余的人：0%', '暂缓：无'])
    await answer(page, 'ok')
    expect(writes(calls)).toEqual([{ method: 'PATCH', path: '/api/v1/plugins/report/releases/1.3.0', body: { status: 'rolling' } }])
    expect(toast.message).toBe('1.3.0 已开始发布。')
  })

  it('goes back to the list with Esc, and on the list (a tab of the plugin) Esc stays', async () => {
    market(listOf({ items: [release({})] }))
    await start('#plugins/report/releases/1.3.0')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settle()
    expect(router.currentRoute.value.path).toBe('/plugins/report/releases')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settle()
    expect(router.currentRoute.value.path).toBe('/plugins/report/releases')
  })
})

describe('the activity log wording for plugin rollouts', () => {
  it('names the switch with its baseline, and a version change by plugin and version', async () => {
    const { ACTIONS, factsText, targetText } = await import('@/modules/system/activity')
    const names = { organization: String, key: String, user: String, plugin: (id: string) => (id === 'report' ? '报告' : id) }
    expect(ACTIONS['plugin-release.enabled']).toBe('打开插件灰度发布')
    expect(factsText({ action: 'plugin-release.enabled', target: 'report', details: { baseline: '1.2.0' }, createdAt: 1 })).toBe('基线 1.2.0：它及更早的版本算全量')
    const updated = { action: 'plugin-release.updated', target: 'report:1.3.0', details: { status: 'rolling', percent: 5, earlyCount: 1, holdCount: 0 }, createdAt: 1 }
    expect(targetText(updated, names)).toBe('报告 · v1.3.0')
    expect(factsText(updated)).toBe('发布中 · 比例 5% · 先发 1 个组织 · 暂缓 0 个组织')
  })
})
