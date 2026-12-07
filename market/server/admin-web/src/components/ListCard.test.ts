import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { h, nextTick, ref } from 'vue'
import ListCard from '@/components/ListCard.vue'
import { ElPagination, ElTableColumn } from '@/core/ui'
import { settle } from '@/core/test-support'

// Every list pages through ListCard and its one DataPager: on the client by default, or as the
// server pages it.
const ROWS = Array.from({ length: 45 }, (_, index) => ({ id: index + 1, name: `第 ${index + 1} 行` }))
const column = () => h(ElTableColumn, { label: '名称' }, { default: ({ row }: { row: { name: string } }) => h('span', { class: 'cell-name' }, row.name) })
const names = (wrapper: ReturnType<typeof mount>) => wrapper.findAll('.cell-name').map((cell) => cell.text())

describe('ListCard paging', () => {
  it('shows one page of the whole list on the client, 20 by default, and pages through it', async () => {
    const wrapper = mount(ListCard, { props: { rows: ROWS, rowKey: 'id', emptyTitle: '空' }, slots: { default: column } })
    await settle()
    expect(names(wrapper)).toHaveLength(20)
    expect(wrapper.find('.pager-info').text()).toBe('第 1-20 条 · 共 45 条')
    await wrapper.findAll('.el-pager li.number').find((item) => item.text() === '3')!.trigger('click')
    await settle()
    expect(names(wrapper)).toEqual(['第 41 行', '第 42 行', '第 43 行', '第 44 行', '第 45 行'])
    // A larger page keeps the first row on screen in view.
    wrapper.findComponent(ElPagination).vm.$emit('size-change', 50)
    await settle()
    expect(names(wrapper)).toHaveLength(45)
    expect(wrapper.find('.pager-info').text()).toBe('第 1-45 条 · 共 45 条')
  })

  it('has no pager when everything fits on one page', async () => {
    const wrapper = mount(ListCard, { props: { rows: ROWS.slice(0, 12), rowKey: 'id', emptyTitle: '空' }, slots: { default: column } })
    await settle()
    expect(names(wrapper)).toHaveLength(12)
    expect(wrapper.find('.data-pager').exists()).toBe(false)
  })

  it('goes back to page 1 when the search changes, and steps back when the list shrinks', async () => {
    const query = ref('')
    const rows = ref(ROWS)
    const wrapper = mount({ render: () => h(ListCard, { rows: rows.value, rowKey: 'id', emptyTitle: '空', resetKey: query.value }, { default: column }) })
    await settle()
    await wrapper.findAll('.el-pager li.number').find((item) => item.text() === '2')!.trigger('click')
    await settle()
    expect(names(wrapper)[0]).toBe('第 21 行')
    query.value = '行'
    await nextTick()
    await settle()
    expect(names(wrapper)[0]).toBe('第 1 行')
    await wrapper.findAll('.el-pager li.number').find((item) => item.text() === '3')!.trigger('click')
    await settle()
    rows.value = ROWS.slice(0, 30)
    await settle()
    expect(wrapper.find('.pager-info').text()).toBe('第 21-30 条 · 共 30 条')
  })

  it('in server mode shows the rows as given and asks for other pages', async () => {
    const wrapper = mount(ListCard, {
      props: { rows: ROWS.slice(0, 10), rowKey: 'id', emptyTitle: '空', server: { page: 2, pageSize: 10, total: 95 }, pageSizes: [10, 20] },
      slots: { default: column },
    })
    await settle()
    expect(names(wrapper)).toHaveLength(10)
    expect(wrapper.find('.pager-info').text()).toBe('第 11-20 条 · 共 95 条')
    await wrapper.findAll('.el-pager li.number').find((item) => item.text() === '3')!.trigger('click')
    wrapper.findComponent(ElPagination).vm.$emit('size-change', 20)
    expect(wrapper.emitted('go')).toEqual([[3]])
    expect(wrapper.emitted('size')).toEqual([[20]])
  })
})
