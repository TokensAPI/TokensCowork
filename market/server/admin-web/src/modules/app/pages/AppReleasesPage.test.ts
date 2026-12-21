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
import { pickerOptions, searchPicker, answer as reply, dialogOf as findDialog, fakeMarket, isOpen, settle, type Reply } from '@/core/test-support'
import { scopeText, type AppRelease } from '@/modules/app/appReleases'

const ORGS = [
  { id: 101, name: '北辰研发', enabled: true },
  { id: 102, name: '澄海设计', enabled: true },
]
const release = (fields: Partial<AppRelease>): AppRelease => ({
  version: '0.8.0', base: 'legacy', status: 'draft', percent: 0, note: '', early: [], hold: [], earlyUsers: [], holdUsers: [], offered: 0, upgraded: 0, createdAt: 1, updatedAt: 1, ...fields,
})
const INSTALLS = { days: 7, total: 50, versions: [{ version: '0.8.0', count: 10 }, { version: '0.7.19', count: 30 }], testBuilds: 10 }
const BRIEFS = [
  { version: '0.8.0', base: 'legacy' as const, prerelease: true, publishedAt: '2026-11-25T00:00:00Z', summary: '更新提醒不再每次弹窗。' },
  { version: '0.7.19', base: 'legacy' as const, prerelease: false, publishedAt: '2026-11-21T00:00:00Z', summary: '修复长对话被截断。' },
]
const INFO = {
  ...BRIEFS[0], name: 'TokensCowork v0.8.0', url: 'https://github.com/TokensAPI/TokensCowork/releases/tag/v0.8.0',
  highlights: [{ title: '新功能', items: ['一', '二', '三', '四'] }, { title: '问题修复', items: ['五', '六', '七'] }],
  components: [{ name: 'Desktop', version: '2.1.0' }],
  installers: [{ name: 'TokensCowork-0.8.0-windows-amd64-installer.exe', size: 271_000_000, url: 'https://github.com/TokensAPI/TokensCowork/releases/download/v0.8.0/a.exe' }],
  feeds: [] as string[],
}

// The market's own users, listed in the 用户 tab before anything is typed.
const KNOWN = [{ id: 5001, name: '沈一' }, { id: 5003, name: '周舟' }]
function market(items: AppRelease[], override: (path: string, init: RequestInit) => Reply | undefined = () => undefined) {
  return fakeMarket((path, init) => {
    const answer = override(path, init)
    if (answer) return answer
    const method = init.method ?? 'GET'
    if (path === '/api/v1/app-releases' && method === 'GET') return { body: { items, installations: INSTALLS } }
    if (path === '/api/v1/organizations') return { body: { items: ORGS, syncReady: true } }
    if (path === '/api/v1/users') return { body: { items: [], searchReady: true } }
    if (path === '/api/v1/app-releases/info') return { body: { items: BRIEFS } }
    if (path === '/api/v1/app-releases/0.8.0/info') return { body: INFO }
    if (path.endsWith('/info')) return { status: 404, body: { error: 'GitHub 发布列表里没有这个版本' } }
    if (path.startsWith('/api/v1/users/lookup?')) {
      const keyword = new URL(path, 'https://market.test').searchParams.get('keyword') ?? ''
      const items = KNOWN.filter((user) => user.name.includes(keyword) || String(user.id) === keyword)
      return { body: { items, total: items.length, page: 1, pageSize: 20 } }
    }
    if (path.startsWith('/api/v1/users/search')) return { body: { items: [{ id: 5002, name: '林晚', username: 'linwan' }], total: 1 } }
    if (path.startsWith('/api/v1/organizations/lookup?')) return { body: { items: ORGS, total: ORGS.length, page: 1, pageSize: 20 } }
    if (path === '/api/v1/app-releases/available') return { body: { items: BRIEFS.map(({ summary: _summary, ...rest }) => rest) } }
    return { body: { ok: true } }
  })
}

let wrapper: VueWrapper | undefined
let router: Router
async function start(hash = '#app-releases') {
  history.replaceState(null, '', `/admin/${hash}`)
  router = createConsoleRouter(legacyHashHistory())
  wrapper = mount({ render: () => [h(RouterView), h(ConfirmDialog), h(ToastMessage)] }, { global: { plugins: [router] }, attachTo: document.body })
  await router.isReady()
  await settle()
  return wrapper
}
const rows = (page: VueWrapper) => page.findAll('tbody tr.release-row').map((row) => row.findAll('td').slice(0, 3).map((cell) => cell.text().replace(/\s+/gu, ' ')))
const byText = (page: VueWrapper, selector: string, text: string) => page.findAll(selector).find((node) => node.text() === text)!
const dialogOf = (page: VueWrapper, id: string): DOMWrapper<Element> => findDialog(page, id)
const confirmDialog = (page: VueWrapper) => dialogOf(page, 'confirm')
const answer = (page: VueWrapper, value: 'ok' | '') => reply(page, value === 'ok')
const patches = (calls: { method: string; path: string; body: unknown }[]) => calls.filter((call) => call.method === 'PATCH')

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

describe('who a rollout reaches, in plain words', () => {
  it('names the lists and the percentage, and says when nobody or everybody receives it', () => {
    const users = [{ id: 1, name: 'a' }, { id: 2, name: 'b' }]
    expect(scopeText(release({}))).toBe('还没有人能收到')
    expect(scopeText(release({ status: 'paused', percent: 30 }))).toBe('已暂停，不再提供给任何人')
    expect(scopeText(release({ status: 'rolling', percent: 20 }))).toBe('其余 20%')
    expect(scopeText(release({ status: 'rolling', percent: 20, early: [101], earlyUsers: users, hold: [102] }))).toBe('先发：1 个组织、2 个用户 · 其余 20% · 暂缓：1 个组织')
    expect(scopeText(release({ status: 'full', percent: 100, holdUsers: users }))).toBe('所有人 · 暂缓：2 个用户')
    expect(scopeText(release({ status: 'full', percent: 100 }))).toBe('所有人')
  })
})

describe('the 版本发布 list', () => {
  it('shows which release each version is, who receives it, and the counts', async () => {
    market([
      release({ version: '0.9.0', note: '下一版' }),
      release({ status: 'rolling', percent: 10, early: [101], hold: [102], holdUsers: [{ id: 7, name: '周' }], offered: 5, upgraded: 1 }),
    ])
    const page = await start()
    expect(rows(page)).toEqual([
      ['0.9.0备注：下一版', '草稿还没有人能收到', '0 / 0'],
      ['0.8.0预发布2026-11-25更新提醒不再每次弹窗。', '发布中先发：1 个组织 · 其余 10% · 暂缓：1 个组织、1 个用户', '5 / 1'],
    ])
    expect(page.findAll('.install-row').map((row) => row.text())).toEqual(['0.8.010 台 · 20%', '0.7.1930 台 · 60%', '测试构建10 台 · 20%'])
  })

  it('still lists the versions when GitHub cannot be read', async () => {
    market([release({ status: 'full', percent: 100 })], (path) => (path === '/api/v1/app-releases/info' ? { status: 503, body: { error: '读不到' } } : undefined))
    const page = await start()
    expect(rows(page)).toEqual([['0.8.0', '全量所有人', '0 / 0']])
  })

  it('creates a draft from the GitHub release list and opens it', async () => {
    const { calls } = market([release({ version: '0.8.0' })])
    const page = await start()
    await page.find('.page-header .page-primary').trigger('click')
    await settle()
    const dialog = dialogOf(page, 'release-create')
    expect(dialog.findAll('.release-choice .el-select-dropdown__item').map((o) => o.text())).toEqual(['0.7.19 · 正式版 · 2026-11-21', '手动填写…'])
    await dialog.find('form').trigger('submit')
    await settle()
    expect(calls.filter((call) => call.method === 'POST')).toEqual([{ method: 'POST', path: '/api/v1/app-releases', body: { version: '0.7.19', note: '' } }])
    expect(toast.message).toContain('已新建草稿 0.7.19')
    expect(router.currentRoute.value.path).toBe('/app-releases/0.7.19')
  })

  it('takes a typed version when the release list cannot be read', async () => {
    const { calls } = market([], (path) => (path === '/api/v1/app-releases/available' ? { status: 503, body: { error: 'GitHub 发布列表暂时读不到，请直接填写版本号' } } : undefined))
    const page = await start()
    expect(page.find('.empty-title').text()).toBe('还没有要发布的版本')
    await page.find('.page-header .page-primary').trigger('click')
    await settle()
    const dialog = dialogOf(page, 'release-create')
    expect(dialog.find('.release-choice').exists()).toBe(false)
    await dialog.find('#release-version').setValue('0.8')
    await dialog.find('form').trigger('submit')
    // The mistake shows under the field, and nothing is sent.
    expect(dialog.find('.field-error').text()).toBe('版本号须为稳定版格式 x.y.z')
    expect(calls.filter((call) => call.method === 'POST')).toEqual([])
    await dialog.find('#release-version').setValue('v0.8.1')
    await dialog.find('form').trigger('submit')
    await settle()
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.body)).toEqual([{ version: '0.8.1', note: '' }])
  })
})

describe('one version', () => {
  const rolling = () => release({ status: 'rolling', percent: 20, early: [101], hold: [102], earlyUsers: [{ id: 5001, name: '沈一', organization: { id: 102, name: '澄海设计' } }], offered: 5, upgraded: 1 })

  it('opens from the list on its own address and comes back with Esc', async () => {
    market([rolling()])
    const page = await start()
    await page.find('tr.release-row').trigger('click')
    await settle()
    expect(router.currentRoute.value.path).toBe('/app-releases/0.8.0')
    expect(page.find('.page-title').text()).toBe('0.8.0')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settle()
    expect(router.currentRoute.value.path).toBe('/app-releases')
    expect(page.find('tr.release-row').exists()).toBe(true)
  })

  it('lays the scope out as 先发, 其余按比例 and 暂缓, with organizations and users', async () => {
    market([rolling()])
    const page = await start('#app-releases/0.8.0')
    expect(page.findAll('.scope-title').slice(0, 3).map((node) => node.text())).toEqual(['先发', '其余的人：按比例', '暂缓'])
    expect(page.find('.scope-early').findAll('.scope-item').map((item) => item.text().replace(/\s+/gu, ' '))).toEqual(['组织北辰研发 (#101)移除', '用户沈一 (#5001) · 澄海设计移除'])
    expect(page.find('.scope-hold').findAll('.scope-item').map((item) => item.text().replace(/\s+/gu, ' '))).toEqual(['组织澄海设计 (#102)移除'])
    expect((page.find('#release-percent').element as HTMLInputElement).value).toBe('20')
    expect(page.find('.scope-rest').text()).toContain('按最近 7 天的 40 台安装估算，约 8 台')
    expect(page.find('#release-state-title').text()).toBe('现在：发布中')
  })

  it('shows what GitHub says about the version, and says so when it cannot be read', async () => {
    market([rolling(), release({ version: '0.7.5', status: 'paused' })])
    const page = await start('#app-releases/0.8.0')
    const info = page.find('section[aria-labelledby="release-info-title"]')
    expect(info.text()).toContain('更新提醒不再每次弹窗。')
    expect(info.findAll('li').map((item) => item.text())).toEqual(['一', '二', '三', '四', '五', '六'])
    await byText(page, 'button', '展开全部 7 条').trigger('click')
    expect(info.findAll('li')).toHaveLength(7)
    expect(info.text()).toContain('TokensCowork-0.8.0-windows-amd64-installer.exe')
    expect(info.text()).toContain('258 MB')
    await router.push('/app-releases/0.7.5')
    await settle()
    expect(page.find('section[aria-labelledby="release-info-title"]').text()).toContain('读不到这个版本的信息。')
    expect(page.find('.scope-early').exists()).toBe(true)
  })

  it('marks the official-base versions and says which targets their update feed reaches', async () => {
    market([release({ version: '0.8.1', base: 'official', status: 'rolling', percent: 5 }), release({ version: '0.7.24', status: 'full', percent: 100 })], (path) =>
      path === '/api/v1/app-releases/0.8.1/info' ? { body: { ...INFO, version: '0.8.1', base: 'official', feeds: ['win-x64', 'mac-arm64'] } } : undefined)
    const page = await start()
    expect(rows(page).map((row) => row[0])).toEqual(['0.8.1新底座', '0.7.24'])
    await router.push('/app-releases/0.8.1')
    await settle()
    expect(page.find('.page-header').text()).toContain('新底座')
    expect(page.find('[data-test="release-feeds"]').text()).toBe('更新源：缺 macOS x64 的更新清单，这些平台的应用收不到这个版本')
    expect(page.find('[data-test="release-channel"]').text()).toBe('更新通道：预发布：只有更新通道选了 develop 的应用收得到（仍按上面的发布范围）；转为正式版后 stable 通道才收得到')
    await router.push('/app-releases/0.7.24')
    await settle()
    expect(page.find('[data-test="release-feeds"]').exists()).toBe(false)
    expect(page.find('[data-test="release-channel"]').exists()).toBe(false)
  })

  it('adds an organization and a user to a list and saves a draft without asking', async () => {
    const { calls } = market([release({ early: [101], earlyUsers: [{ id: 5001, name: '沈一' }] })])
    const page = await start('#app-releases/0.8.0')
    await page.find('.scope-hold button').trigger('click')
    await settle()
    const adder = dialogOf(page, 'release-adder')
    expect(isOpen(adder)).toBe(true)
    expect(adder.find('.modal-title').text()).toBe('添加到暂缓名单')
    expect(adder.findAll('.picker-tabs .el-tabs__item').map((tab) => tab.text())).toEqual(['组织0', '用户0'])
    const orgButtons = adder.findAll('.picker-option')
    expect(pickerOptions(adder)).toEqual(['北辰研发 #101 已在先发名单', '澄海设计 #102 添加'])
    expect((orgButtons[0]!.element as HTMLButtonElement).disabled).toBe(true)
    await orgButtons[1]!.trigger('click')
    expect(adder.findAll('.picker-tabs .el-tabs__item').map((tab) => tab.text())).toEqual(['组织1', '用户0'])
    await adder.findAll('.picker-tabs .el-tabs__item')[1]!.trigger('click')
    await settle()
    // The market's users are there before anything is typed; one already on the other list is marked.
    expect(calls.filter((call) => call.path.startsWith('/api/v1/users/')).map((call) => call.path)).toEqual(['/api/v1/users/lookup?keyword=&page=1&pageSize=20'])
    expect(pickerOptions(adder)).toEqual(['沈一 #5001 已在先发名单', '周舟 #5003 添加'])
    // A keyword also searches TokensAPI, after the market's own matches.
    await searchPicker(adder, '林')
    expect(pickerOptions(adder)).toEqual(['林晚 #5002 linwan 添加'])
    await adder.findAll('.picker-option').find((node) => node.text().includes('林晚'))!.trigger('click')
    expect(adder.find('.adder-summary').text()).toBe('暂缓名单：1 个组织 · 1 个用户')
    await adder.find('form').trigger('submit')
    await page.find('#release-percent').setValue('15')
    expect(page.find('.card-footer').text()).toContain('有未保存的修改')
    await byText(page, 'button', '保存范围').trigger('click')
    await settle()
    expect(isOpen(confirmDialog(page))).toBe(false)
    expect(patches(calls)).toEqual([{ method: 'PATCH', path: '/api/v1/app-releases/0.8.0',
      body: { percent: 15, note: '', early: [101], hold: [102], earlyUsers: [5001], holdUsers: [5002] } }])
  })

  it('asks before saving the scope of a version that is being offered', async () => {
    const { calls } = market([rolling()])
    const page = await start('#app-releases/0.8.0')
    await page.find('.scope-early button[aria-label="从先发移除 北辰研发 (#101)"]').trigger('click')
    await byText(page, 'button', '保存范围').trigger('click')
    await settle()
    expect(confirmDialog(page).find('.confirm-title').text()).toBe('保存 0.8.0 的范围？')
    expect(confirmDialog(page).findAll('li').map((item) => item.text())).toEqual(['先发：沈一 (#5001)', '其余的人：20%', '暂缓：澄海设计 (#102)'])
    await answer(page, '')
    expect(patches(calls)).toEqual([])
    await byText(page, 'button', '保存范围').trigger('click')
    await settle()
    await answer(page, 'ok')
    expect(patches(calls).map((call) => call.body)).toEqual([{ percent: 20, note: '', early: [], hold: [102], earlyUsers: [5001], holdUsers: [] }])
  })

  it('confirms every action that starts offering a version, listing who receives it', async () => {
    const { calls } = market([release({ percent: 5, early: [101] })])
    const page = await start('#app-releases/0.8.0')
    await byText(page, 'button', '开始发布').trigger('click')
    await settle()
    expect(confirmDialog(page).find('.confirm-title').text()).toBe('开始发布 0.8.0？')
    expect(confirmDialog(page).findAll('li').map((item) => item.text())).toEqual(['先发：北辰研发 (#101)', '其余的人：5%', '暂缓：无'])
    await answer(page, '')
    expect(patches(calls)).toEqual([])
    await byText(page, 'button', '开始发布').trigger('click')
    await settle()
    await answer(page, 'ok')
    expect(patches(calls)).toEqual([{ method: 'PATCH', path: '/api/v1/app-releases/0.8.0', body: { status: 'rolling' } }])
    expect(toast.message).toBe('0.8.0 已开始发布。')
  })

  it('offers the actions each status allows and refuses them while the scope is unsaved', async () => {
    const { calls } = market([rolling()])
    const page = await start('#app-releases/0.8.0')
    const actions = () => page.find('section[aria-labelledby="release-state-title"]').findAll('button').map((node) => node.text())
    expect(actions()).toEqual(['改为全量', '暂停'])
    await page.find('#release-percent').setValue('50')
    await byText(page, 'button', '改为全量').trigger('click')
    await settle()
    expect(toast.message).toBe('范围有未保存的修改，请先保存或撤销。')
    expect(patches(calls)).toEqual([])
    await byText(page, 'button', '撤销修改').trigger('click')
    await byText(page, 'button', '暂停').trigger('click')
    await settle()
    expect(confirmDialog(page).find('.confirm-title').text()).toBe('暂停 0.8.0？')
    await answer(page, 'ok')
    expect(patches(calls).map((call) => call.body)).toEqual([{ status: 'paused' }])
  })

  it('asks before leaving with unsaved changes', async () => {
    market([rolling()])
    const page = await start('#app-releases/0.8.0')
    await page.find('#release-note').setValue('改一下')
    await byText(page, 'button', '← 版本发布').trigger('click')
    await settle()
    expect(confirmDialog(page).find('.confirm-title').text()).toBe('放弃未保存的修改？')
    await answer(page, '')
    expect(router.currentRoute.value.path).toBe('/app-releases/0.8.0')
    await byText(page, 'button', '← 版本发布').trigger('click')
    await settle()
    await answer(page, 'ok')
    expect(router.currentRoute.value.path).toBe('/app-releases')
  })

  it('deletes a draft only after the confirmation and returns to the list', async () => {
    const { calls } = market([release({})])
    const page = await start('#app-releases/0.8.0')
    await byText(page, 'button', '删除草稿').trigger('click')
    await settle()
    expect(confirmDialog(page).find('.confirm-title').text()).toBe('删除草稿 0.8.0？')
    await answer(page, 'ok')
    expect(calls.filter((call) => call.method === 'DELETE')).toEqual([{ method: 'DELETE', path: '/api/v1/app-releases/0.8.0', body: undefined }])
    expect(router.currentRoute.value.path).toBe('/app-releases')
  })

  it('says when the address names no rollout', async () => {
    market([])
    const page = await start('#app-releases/0.9.9')
    expect(page.find('.empty-title').text()).toBe('没有 0.9.9 这个发布')
  })
})

describe('the activity log wording for rollouts', () => {
  it('names the change, the version and its facts, users included once a version has any', async () => {
    const { ACTIONS, factsText, targetText } = await import('@/modules/system/activity')
    const event = { action: 'app-release.updated', target: '0.8.0', details: { status: 'rolling', percent: 10, earlyCount: 1, holdCount: 0 }, createdAt: 1 }
    const names = { organization: String, key: String, user: String, plugin: String } as never
    expect([ACTIONS[event.action], targetText(event, names), factsText(event)]).toEqual(['修改灰度版本', '版本 0.8.0', '发布中 · 比例 10% · 先发 1 个组织 · 暂缓 0 个组织'])
    expect(factsText({ ...event, details: { ...event.details, earlyUserCount: 2, holdUserCount: 1 } })).toBe('发布中 · 比例 10% · 先发 1 个组织 · 暂缓 0 个组织 · 先发 2 个用户 · 暂缓 1 个用户')
    expect([ACTIONS['app-release.created'], ACTIONS['app-release.deleted']]).toEqual(['新建灰度版本', '删除灰度草稿'])
  })
})
