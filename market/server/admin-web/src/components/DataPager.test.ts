import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import DataPager from '@/components/DataPager.vue'
import { ElPagination } from '@/core/ui'

describe('the pager', () => {
  it('reads the range on the left, and pages to the one asked for', async () => {
    const pager = mount(DataPager, { props: { page: 6, pageSize: 20, total: 400, label: '列表分页' } })
    expect(pager.find('.pager-info').text()).toBe('第 101-120 个 · 共 400 个')
    expect(pager.find('nav').attributes('aria-label')).toBe('列表分页')
    expect(pager.find('.el-pager .is-active').text()).toBe('6')
    const numbers = pager.findAll('.el-pager li.number').map((item) => item.text())
    expect(numbers[0]).toBe('1')
    expect(numbers.at(-1)).toBe('20')
    await pager.findAll('.el-pager li.number').find((item) => item.text() === '8')!.trigger('click')
    await pager.find('button.btn-next').trigger('click')
    pager.findComponent(ElPagination).vm.$emit('size-change', 50)
    expect(pager.emitted('go')).toEqual([[8], [7]])
    expect(pager.emitted('size')).toEqual([[50]])
  })

  it('steps aside when everything fits on one page at any offered size', () => {
    expect(mount(DataPager, { props: { page: 1, pageSize: 20, total: 0, label: '列表分页' } }).find('.data-pager').exists()).toBe(false)
    expect(mount(DataPager, { props: { page: 1, pageSize: 50, total: 20, label: '列表分页' } }).find('.data-pager').exists()).toBe(false)
    // 30 rows fit one page of 50, but not the smallest size: the sizes stay reachable.
    expect(mount(DataPager, { props: { page: 1, pageSize: 50, total: 30, label: '列表分页' } }).find('.data-pager').exists()).toBe(true)
  })

  it('offers first / last and jump-to for long runs, outside a card footer when bare', async () => {
    const pager = mount(DataPager, { props: { page: 2, pageSize: 200, total: 1200, sizes: [200, 500, 1000], unit: '条', label: '事件分页', jumper: true, edges: true, bare: true } })
    expect(pager.find('.card-footer').exists()).toBe(false)
    expect(pager.find('.el-pagination__jump').exists()).toBe(true)
    await pager.find('.pager-last').trigger('click')
    await pager.find('.pager-first').trigger('click')
    expect(pager.emitted('go')).toEqual([[6], [1]])
  })
})
