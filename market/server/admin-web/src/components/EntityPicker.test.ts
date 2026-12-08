import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import EntityPicker from '@/components/EntityPicker.vue'
import { fakeMarket, pickerOptions, searchPicker, settle } from '@/core/test-support'
import { keyItem, localSearch, organizationItem, searchKeys, searchKnownUsers, searchOrganizations, userItem, type PickerItem, type PickerSelection, type PickerTab } from '@/shared/picker'

// 65 fictional organizations, read 20 a page like /organizations/lookup answers.
const ORGS = Array.from({ length: 65 }, (_, i) => ({ id: 100 + i, name: `演示组织 ${String(i).padStart(2, '0')}`, enabled: i % 9 !== 0 }))
function market() {
  return fakeMarket((path) => {
    const url = new URL(path, 'https://market.test')
    const keyword = url.searchParams.get('keyword') ?? '', page = Number(url.searchParams.get('page')), size = Number(url.searchParams.get('pageSize'))
    if (url.pathname === '/api/v1/organizations/lookup') {
      const matched = ORGS.filter((org) => org.name.includes(keyword) || String(org.id) === keyword)
      return { body: { items: matched.slice((page - 1) * size, page * size), total: matched.length, page, pageSize: size } }
    }
    if (url.pathname === '/api/v1/keys/lookup')
      return { body: { items: [{ fingerprint: 'a'.repeat(64), label: '客户测试', masked: 'sk-abcd…uvwxyz', stored: true }, { fingerprint: 'b'.repeat(64), label: '', masked: null, stored: false }], total: 2, page, pageSize: size } }
    return { status: 404, body: { error: '没有这个接口' } }
  })
}

let wrapper: VueWrapper | undefined
/** The picker under a parent that keeps `selected`, as a dialog does. */
function mountPicker(tabs: PickerTab[], initial: PickerSelection = {}) {
  const selected = ref<PickerSelection>(initial)
  wrapper = mount(defineComponent({ setup: () => () => h(EntityPicker, { tabs, selected: selected.value, collapseAt: 3, 'onUpdate:selected': (next: PickerSelection) => (selected.value = next) }) }),
    { attachTo: document.body })
  return { page: wrapper, selected }
}
const ids = (items: PickerItem[] | undefined) => (items ?? []).map((item) => item.id)
const chips = (page: VueWrapper) => page.findAll('.picker-chip-text').map((chip) => chip.text())

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.unstubAllGlobals()
})

describe('the picker', () => {
  it('reads a page at a time, searches by name or number, and pages on with 加载更多', async () => {
    const { calls } = market()
    const { page } = mountPicker([{ key: 'organizations', title: '组织', placeholder: '搜索组织', search: searchOrganizations }])
    await settle()
    expect(calls.map((call) => call.path)).toEqual(['/api/v1/organizations/lookup?keyword=&page=1&pageSize=20'])
    expect(page.findAll('.picker-option')).toHaveLength(20)
    expect(page.find('.picker-count').text()).toBe('共 65 个，已列出 20 个')
    await page.find('.picker-more').trigger('click')
    await settle()
    expect(calls.at(-1)?.path).toBe('/api/v1/organizations/lookup?keyword=&page=2&pageSize=20')
    expect(page.findAll('.picker-option')).toHaveLength(40)
    // A search starts again from page 1; the number matches exactly.
    await searchPicker(page, '107')
    expect(calls.at(-1)?.path).toBe('/api/v1/organizations/lookup?keyword=107&page=1&pageSize=20')
    expect(pickerOptions(page)).toEqual(['演示组织 07 #107 添加'])
    expect(page.find('.picker-more').exists()).toBe(false)
    await searchPicker(page, '没有的')
    expect(page.find('.picker-empty').text()).toBe('没有匹配项，已选的仍保留。')
  })

  it('adds and takes off from the results and the chips, and folds a long selection', async () => {
    market()
    const { page, selected } = mountPicker([{ key: 'organizations', title: '组织', placeholder: '搜索组织', search: searchOrganizations }],
      { organizations: [organizationItem(ORGS[1]!)] })
    await settle()
    const options = page.findAll('.picker-option')
    expect(pickerOptions(page).slice(0, 2)).toEqual(['演示组织 00 #100 已停用 添加', '✓ 演示组织 01 #101 已选'])
    for (const index of [0, 2, 3, 4]) await options[index]!.trigger('click')
    expect(ids(selected.value.organizations)).toEqual([101, 100, 102, 103, 104])
    expect(page.find('.picker-chosen-count').text()).toBe('5 个')
    // Past three chips the rest fold away.
    expect(chips(page)).toEqual(['演示组织 01 #101', '演示组织 00 #100', '演示组织 02 #102'])
    await page.find('.picker-expand').trigger('click')
    expect(chips(page)).toHaveLength(5)
    expect(page.find('.picker-expand').text()).toBe('收起')
    // A click on a chosen result, or a chip's ×, takes it off.
    await options[1]!.trigger('click')
    await page.find('[aria-label="移除 演示组织 02 #102"]').trigger('click')
    expect(ids(selected.value.organizations)).toEqual([100, 103, 104])
  })

  it('titles each tab with its own count, and masks Keys', async () => {
    market()
    const { page, selected } = mountPicker([
      { key: 'organizations', title: '组织', placeholder: '搜索组织', search: searchOrganizations },
      { key: 'keys', title: 'Key', placeholder: '搜索 Key', search: searchKeys },
    ], { organizations: [organizationItem(ORGS[0]!), organizationItem(ORGS[1]!)], keys: [] })
    await settle()
    const tabs = () => page.findAll('.picker-tabs .el-tabs__item').map((tab) => tab.text())
    expect(tabs()).toEqual(['组织2', 'Key0'])
    await page.findAll('.picker-tabs .el-tabs__item')[1]!.trigger('click')
    await settle()
    expect(pickerOptions(page)).toEqual(['客户测试 sk-abcd…uvwxyz 添加', '未命名 Key 原文未保存 添加'])
    await page.find('.picker-option').trigger('click')
    expect(tabs()).toEqual(['组织2', 'Key1'])
    expect(chips(page)).toEqual(['客户测试 · sk-abcd…uvwxyz'])
    expect(ids(selected.value.keys)).toEqual(['a'.repeat(64)])
    expect(page.text()).not.toContain('sk-abcdefghijklmnop')
  })

  it('waits for a keyword where one is needed, adds a typed number, and refuses what is blocked', async () => {
    const search = vi.fn(async (keyword: string) => ({ items: [userItem({ id: 5002, name: '林晚', username: 'linwan' }), userItem({ id: 5003, name: '林一', username: 'linyi' })].filter((user) => user.label.includes(keyword)), total: 2 }))
    const { page, selected } = mountPicker([{ key: 'users', title: '用户', placeholder: '搜索用户', search, needsKeyword: true, byId: (id) => userItem({ id, name: null }),
      blocked: (item) => (item.id === 5003 ? '已在先发名单' : '') }])
    await settle()
    expect(search).not.toHaveBeenCalled()
    expect(page.find('.picker-empty').text()).toBe('输入关键词搜索。')
    await searchPicker(page, '林')
    expect(pickerOptions(page)).toEqual(['林晚 #5002 linwan 添加', '林一 #5003 linyi 已在先发名单'])
    expect((page.findAll('.picker-option')[1]!.element as HTMLButtonElement).disabled).toBe(true)
    await searchPicker(page, '777')
    expect(pickerOptions(page)).toEqual(['按 ID 添加：用户 #777 添加'])
    await page.find('.picker-option').trigger('click')
    expect(selected.value.users).toEqual([{ id: 777, label: '用户 #777', detail: '', name: null }])
  })

  it('says when a page cannot be read, and reads it again on 重试', async () => {
    let fail = true
    fakeMarket(() => (fail ? { status: 503, body: { error: '市场暂时不可用' } } : { body: { items: [{ id: 1, name: '恢复了', enabled: true }], total: 1 } }))
    const { page } = mountPicker([{ key: 'organizations', title: '组织', placeholder: '搜索组织', search: searchOrganizations }])
    await settle()
    expect(page.find('.picker-error').text()).toContain('市场暂时不可用')
    fail = false
    await page.find('.picker-error button').trigger('click')
    await settle()
    expect(pickerOptions(page)).toEqual(['恢复了 #1 添加'])
  })
})

describe('the picker when a search fails or tabs overlap', () => {
  it('a new keyword whose first page fails leaves no old results, and 重试 reads page 1 of that keyword', async () => {
    let fail = false
    const { calls } = fakeMarket((path) => {
      const url = new URL(path, 'https://market.test')
      if (fail) return { status: 503, body: { error: '市场暂时不可用' } }
      const keyword = url.searchParams.get('keyword') ?? '', page = Number(url.searchParams.get('page')), size = Number(url.searchParams.get('pageSize'))
      const matched = ORGS.filter((org) => org.name.includes(keyword))
      return { body: { items: matched.slice((page - 1) * size, page * size), total: matched.length, page, pageSize: size } }
    })
    const { page } = mountPicker([{ key: 'organizations', title: '组织', placeholder: '搜索组织', search: searchOrganizations }])
    await settle()
    expect(page.findAll('.picker-option')).toHaveLength(20)
    fail = true
    await searchPicker(page, '演示组织 6')
    expect(page.find('.picker-error').text()).toContain('市场暂时不可用')
    expect(page.findAll('.picker-option')).toHaveLength(0)
    expect(page.find('.picker-count').text()).toBe('')
    fail = false
    await page.find('.picker-error button').trigger('click')
    await settle()
    expect(calls.at(-1)?.path).toBe(`/api/v1/organizations/lookup?keyword=${encodeURIComponent('演示组织 6')}&page=1&pageSize=20`)
    expect(pickerOptions(page)).toEqual(['演示组织 60 #160 添加', '演示组织 61 #161 添加', '演示组织 62 #162 添加', '演示组织 63 #163 已停用 添加', '演示组织 64 #164 添加'])
  })

  it('typing in one tab and then quickly in another runs both searches', async () => {
    const first = vi.fn(async () => ({ items: [], total: 0 }))
    const second = vi.fn(async () => ({ items: [], total: 0 }))
    const { page } = mountPicker([
      { key: 'a', title: '甲', placeholder: '搜索甲', search: first, needsKeyword: true },
      { key: 'b', title: '乙', placeholder: '搜索乙', search: second, needsKeyword: true },
    ])
    await settle()
    await page.find('.picker-search input').setValue('甲一')
    await page.findAll('.picker-tabs .el-tabs__item')[1]!.trigger('click')
    await page.find('.picker-search input').setValue('乙一')
    await new Promise((done) => setTimeout(done, 300))
    await settle()
    expect(first).toHaveBeenCalledWith('甲一', 1)
    expect(second).toHaveBeenCalledWith('乙一', 1)
  })
})

// 25 fictional users the market knows, and TokensAPI's site-wide search over them plus 30 more.
const KNOWN = Array.from({ length: 25 }, (_, i) => ({ id: 6000 + i, name: `成员 ${String(i).padStart(2, '0')}` }))
const SITE = [...KNOWN.map((user) => ({ ...user, username: `m${user.id}` })), ...Array.from({ length: 30 }, (_, i) => ({ id: 7000 + i, name: `成员 外部${i}`, username: `x${i}` }))]
function userMarket(tokensApi: 'ok' | 'down' = 'ok') {
  return fakeMarket((path) => {
    const url = new URL(path, 'https://market.test')
    const keyword = url.searchParams.get('keyword') ?? '', page = Number(url.searchParams.get('page'))
    if (url.pathname === '/api/v1/users/lookup') {
      const size = Number(url.searchParams.get('pageSize'))
      const matched = KNOWN.filter((user) => user.name.includes(keyword) || String(user.id) === keyword)
      return { body: { items: matched.slice((page - 1) * size, page * size), total: matched.length, page, pageSize: size } }
    }
    if (url.pathname === '/api/v1/users/search') {
      if (tokensApi === 'down') return { status: 503, body: { error: 'TokensAPI 用户搜索暂不可用' } }
      const matched = SITE.filter((user) => `${user.name} ${user.username} ${user.id}`.includes(keyword))
      return { body: { items: matched.slice((page - 1) * 20, page * 20), total: matched.length } }
    }
    return { status: 404, body: { error: '没有这个接口' } }
  })
}
const userTab = (tokensApi = true): PickerTab => ({ key: 'users', title: '用户', placeholder: '搜索用户', search: searchKnownUsers(tokensApi), byId: (id) => userItem({ id, name: null }) })
const labels = (page: VueWrapper) => page.findAll('.picker-option').map((node) => node.find('.d-block').text())

describe('the user picker over the market and TokensAPI', () => {
  it('lists the market\'s users before anything is typed, a page at a time', async () => {
    const { calls } = userMarket()
    const { page } = mountPicker([userTab()], { users: [userItem(KNOWN[1]!)] })
    await settle()
    expect(calls.map((call) => call.path)).toEqual(['/api/v1/users/lookup?keyword=&page=1&pageSize=20'])
    expect(page.findAll('.picker-option')).toHaveLength(20)
    expect(pickerOptions(page)[1]).toBe('✓ 成员 01 #6001 已选')
    expect(page.find('.picker-count').text()).toBe('共 25 个，已列出 20 个')
    await page.find('.picker-more').trigger('click')
    await settle()
    expect(page.findAll('.picker-option')).toHaveLength(25)
    expect(page.find('.picker-more').exists()).toBe(false)
  })

  it('with a keyword lists the market\'s matches first, then TokensAPI\'s, each user once, across 加载更多', async () => {
    const { calls } = userMarket()
    const { page } = mountPicker([userTab()])
    await settle()
    await searchPicker(page, '成员')
    // Page 1 of the market's 25 matches; TokensAPI is not asked until they run out.
    expect(calls.at(-1)?.path).toBe('/api/v1/users/lookup?keyword=%E6%88%90%E5%91%98&page=1&pageSize=20')
    expect(labels(page)).toEqual(KNOWN.slice(0, 20).map((user) => `${user.name} #${user.id}`))
    expect(page.find('.picker-count').text()).toBe('已列出 20 个')
    await page.find('.picker-more').trigger('click')
    await settle()
    // The market's last 5, then TokensAPI's first page without the market users it repeats.
    expect(calls.at(-1)?.path).toBe('/api/v1/users/search?keyword=%E6%88%90%E5%91%98&page=1')
    expect(labels(page).slice(20)).toEqual(KNOWN.slice(20).map((user) => `${user.name} #${user.id}`))
    await page.find('.picker-more').trigger('click')
    await settle()
    await page.find('.picker-more').trigger('click')
    await settle()
    const shown = page.findAll('.picker-option').map((node) => node.find('.d-block').text())
    expect(shown).toHaveLength(55)
    expect(new Set(shown).size).toBe(55)
    expect(shown.slice(25)).toEqual(SITE.slice(25).map((user) => `${user.name} #${user.id}`))
    expect(page.find('.picker-more').exists()).toBe(false)
  })

  it('finds someone only TokensAPI knows, adds a typed number, and keeps the market\'s matches when TokensAPI fails', async () => {
    userMarket()
    const { page, selected } = mountPicker([userTab()])
    await settle()
    await searchPicker(page, 'x3')
    expect(pickerOptions(page)).toEqual(['成员 外部3 #7003 x3 添加'])
    await searchPicker(page, '9001')
    expect(pickerOptions(page)).toEqual(['按 ID 添加：用户 #9001 添加'])
    await page.find('.picker-option').trigger('click')
    expect(ids(selected.value.users)).toEqual([9001])

    wrapper?.unmount()
    userMarket('down')
    const down = mountPicker([userTab()]).page
    await settle()
    await searchPicker(down, '成员 2')
    expect(labels(down)).toEqual(KNOWN.slice(20).map((user) => `${user.name} #${user.id}`))
    expect(down.find('.picker-warning').text()).toBe('TokensAPI 搜索暂不可用（TokensAPI 用户搜索暂不可用），只列出已登记的用户。')
    await searchPicker(down, '外部')
    expect(down.find('.picker-error').text()).toContain('TokensAPI 用户搜索暂不可用')
  })

  it('without TokensAPI search lists and searches only the market\'s users', async () => {
    const { calls } = userMarket()
    const { page } = mountPicker([userTab(false)])
    await settle()
    await searchPicker(page, '成员 2')
    expect(calls.some((call) => call.path.startsWith('/api/v1/users/search'))).toBe(false)
    expect(page.find('.picker-count').text()).toBe('共 5 个匹配，已列出 5 个')
  })
})

describe('the picker\'s items', () => {
  it('name a Key by its note and masked value, never in full', () => {
    expect(keyItem({ fingerprint: 'f', label: '客户', apiKey: 'sk-abcdefghijklmnopqrstuvwxyz' })).toEqual({ id: 'f', label: '客户', detail: 'sk-abcd…uvwxyz', chip: '客户 · sk-abcd…uvwxyz' })
    expect(keyItem({ fingerprint: 'f', label: '', apiKey: null })).toEqual({ id: 'f', label: '未命名 Key', detail: '原文未保存', chip: '未命名 Key' })
  })
  it('search a list the page holds a page at a time', async () => {
    const items = Array.from({ length: 45 }, (_, i) => ({ id: `p${i}`, label: `插件 ${i}` }))
    const search = localSearch(() => items)
    expect(await search('', 3)).toEqual({ items: items.slice(40), total: 45 })
    expect((await search('插件 4', 1)).total).toBe(6)
  })
})
