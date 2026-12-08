import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import EntityPicker from '@/components/EntityPicker.vue'
import { fakeMarket, pickerOptions, searchPicker, settle } from '@/core/test-support'
import { keyItem, localSearch, organizationItem, searchKeys, searchOrganizations, userItem, type PickerItem, type PickerSelection, type PickerTab } from '@/shared/picker'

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
