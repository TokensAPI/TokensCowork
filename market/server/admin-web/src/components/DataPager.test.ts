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

  it('an empty list is one page with nothing to step to', () => {
    const pager = mount(DataPager, { props: { page: 1, pageSize: 20, total: 0, label: '列表分页' } })
    expect(pager.find('.pager-info').text()).toBe('第 0-0 个 · 共 0 个')
    expect(pager.find('button.btn-prev').attributes('disabled')).toBeDefined()
    expect(pager.find('button.btn-next').attributes('disabled')).toBeDefined()
  })
})
